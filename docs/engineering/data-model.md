# Mô hình dữ liệu và tính nhất quán

Xem [migration 078–089](../guides/graph-ai.md) cho cấu trúc đang triển khai. `projection_changes` ghi nhận thay đổi theo nguồn. `local_edges` lưu cặp ứng viên theo phiên bản. `label_index` lưu dữ liệu nhãn để thu hẹp ứng viên. Khi trả kết quả vẫn phải kiểm tra trường được đọc.

[Chỉ mục](../README.md) · [Migration](../../db/migrations) · [Đồ thị](graph.md) · [Xử lý](processing.md) · [Tiếp nhận](ingestion.md) · [Truy vấn](retrieval.md)

PostgreSQL giữ danh tính, quyền, lịch sử, FTS, vector, hàng đợi và con trỏ xuất bản. Kho đối tượng riêng giữ tệp theo chính sách lưu trữ. Một lần đọc có thể dùng nhiều nguồn. Mỗi nguồn có lịch đồng bộ và thứ tự xuất bản riêng.

## Schema hiện hành

[090_shared_graph.sql](../../db/migrations/090_shared_graph.sql) thêm view read_scopes và thay định nghĩa context_sources, scoped_nodes. Sau 54 migration có 63 bảng, 6 view và 49 hàm. [Quy tắc đọc chung](security.md#đọc-chung-trong-tenant) chỉ có hiệu lực trong giao dịch được API bật. Truy vấn catalog dưới đây cũng áp dụng cho 090.

## Mốc đối chiếu đến 089

Đã chạy [trình migration](../../src/db/migrate.ts) hai lần trên PostgreSQL 17 trống ngày 25/12/2026. Với 53 tệp SQL, schema lake có **63 bảng**, **5 view** và **49 hàm** trong pg_proc. Cả 63 bảng đều bật và ép RLS. [Kiểm tra sẵn sàng](../../src/runtime/config.ts) chỉ đối chiếu 30 bảng. Đối chiếu catalog trên từng môi trường trước khi bàn giao.

| Nhóm | Bảng trong schema lake |
|---|---|
| Tài khoản và quyền | tenants, principals, invitations, workspaces, memberships, workspace_sources, source_grants, developer_access, developer_fields, developer_work, impact_disclosures |
| Nguồn và đồng bộ | connections, local_connections, source_connections, sources, source_epochs, discovery, probes, actions, streams, sync_parts, sync_events, refresh_limits, run_history, reservations |
| Nội dung và xuất bản | resources, resource_versions, resource_acl, revision_acl, field_objects, remote_objects, object_gc, heads, publications, outbox, aliases, declarations |
| Tài liệu và phiên | documents, uploads, submissions, session_files, personal, snapshots |
| Graph và tìm kiếm | graph_versions, graph_refs, graph_terms, graph_effects, graph_mappings, local_edges, projection_changes, label_index, lexemes, chunks, enrichment, embedding_jobs, vector_bindings |
| Hạn mức và kiểm toán | quotas, usage_holds, postings, usage_outbox, system_meter, receipts, audit |

Các view gồm `balances`, `candidate_inputs`, `current_vectors`, `embedding_inputs` và `graph_resolution`. Số hàm chỉ tính namespace lake. [Ghi nhận trên Native](../guides/native.md#khởi-động-trực-tiếp-trong-devbox) có thể khác với schema tạo mới. Kiểm tra phiên bản thực bằng truy vấn chỉ đọc sau.

```sql
SELECT count(*), max(version) FROM public.lake_migrations;
SELECT extversion FROM pg_extension WHERE extname = 'vector';
SELECT relkind, count(*), count(*) FILTER (WHERE relrowsecurity AND relforcerowsecurity) AS forced
FROM pg_class WHERE relnamespace = 'lake'::regnamespace AND relkind IN ('r','p','v')
GROUP BY relkind;
SELECT count(*) FROM pg_proc WHERE pronamespace = 'lake'::regnamespace;
```

Trình migration sắp tên file, so khớp tên và checksum với public.lake_migrations rồi áp phần còn thiếu trong giao dịch có khóa. Giữ nguyên thứ tự và số đã phát hành, kể cả khoảng trống 062. Xem [bản đồ 078–089](../guides/graph-ai.md) về project_slice, table_analysis, graph_effects, graph_window và chính sách quản lý mapping.

[Đồng bộ](../../src/sync/scan.ts) gom dữ liệu trong bộ nhớ và xuất bản theo partition. Đối chiếu coverage và checkpoint từng phần khi bị ngắt. [Publish](../../src/publish/commit.ts) có thể tăng revision dù nội dung giữ nguyên. Đường [S3](../../src/storage/s3.ts) cần kiểm tra rollback và object mồ côi. [Hiệu lực nội dung](../../src/documents/validity.ts) được tính theo phần tài liệu khi đọc.

## Mô hình khái niệm và tiêu chí thiết kế

Các mục 1–6 dưới đây dùng tên logic của thiết kế ban đầu. Ví dụ, grants được triển khai qua source_grants và membership, vector qua vector_bindings, trạng thái công việc phân tán theo loại. Không dùng tên logic làm tên bảng SQL. Các yêu cầu staging và ranh giới I/O là mục tiêu cần kiểm chứng.

## 1. Quan hệ chính

```mermaid
erDiagram
    TENANT ||--o{ PRINCIPAL : owns
    TENANT ||--o{ WORKSPACE : owns
    PRINCIPAL ||--o{ MEMBERSHIP : joins
    WORKSPACE ||--o{ MEMBERSHIP : includes
    WORKSPACE ||--o{ WORKSPACE_SOURCE : selects
    SOURCE ||--o{ WORKSPACE_SOURCE : serves
    CONNECTION ||--o{ SOURCE_CONNECTION : authenticates
    SOURCE ||--o{ SOURCE_CONNECTION : uses
    SOURCE ||--o{ SYNC_STATE : tracks
    SOURCE ||--o{ PUBLICATION : publishes
    SOURCE ||--o{ RESOURCE : contains
    RESOURCE ||--|{ RESOURCE_VERSION : evolves
    RESOURCE_VERSION ||--o{ MANIFEST_ITEM : orders
    CHUNK ||--o{ MANIFEST_ITEM : appears_in
    CHUNK ||--o{ VECTOR_BINDING : maps
    EMBEDDING ||--o{ VECTOR_BINDING : serves
    RESOURCE ||--o{ EDGE : origin
    RESOURCE ||--o{ EDGE : target
    EDGE ||--|{ EDGE_EVIDENCE : requires
    RESOURCE_VERSION ||--o{ EDGE_EVIDENCE : supports
    PUBLICATION ||--o{ OUTBOX : emits
    READ_SNAPSHOT ||--o{ SNAPSHOT_SOURCE : pins
    PUBLICATION ||--o{ SNAPSHOT_SOURCE : selected_by
    PRINCIPAL ||--o{ OVERLAY_ITEM : owns
```

Một snapshot ghim **0 đến nhiều nguồn**. Khi chưa có nội dung được phép, lưu snapshot với scope rỗng và không tạo snapshot_sources. Duyệt snapshot này luôn trả tập rỗng, kể cả khi có nguồn mới. Không diễn giải danh sách pin rỗng thành chọn tất cả. Không biến lỗi quyền trên đích chỉ định thành kết quả rỗng.

Sơ đồ lược bớt bảng phụ và khóa tenant. Mỗi tập nội bộ như thư viện cá nhân cũng có source. Người dùng chỉ có tài liệu riêng vẫn có thể tạo snapshot mà không cần kết nối ngoài.

## 2. Quy ước khóa và ràng buộc

Tên bảng dưới đây là tên logic. Dùng UUID cho ID nội bộ, `bigint` cho bộ đếm, `timestamptz` UTC cho thời gian, `bytea` cho hash. Giữ nguyên kiểu chữ và số 0 đầu trong ID ngoài theo quy tắc provider. Mọi PK, UNIQUE và FK dữ liệu khách hàng đều có `tenant_id`. Các bảng dưới viết gọn tiền tố này thành **T**. **S** là `(T, source_id, epoch)`, **R** là `(S, resource_id)`, **V** là `(R, version_id)`. FK tới R hoặc V mang đủ từng thành phần, kể cả khi hai đầu cạnh thuộc hai nguồn khác nhau.

### Danh tính, phạm vi và quyền

| Bảng | Khóa và dữ liệu | Bất biến |
|---|---|---|
| tenants, principals | PK tenant_id, PK (T, principal_id), UNIQUE (T, issuer, subject) | Phân biệt người, nhóm và tài khoản dịch vụ. Không ghép bằng email |
| workspaces, memberships | PK (T, workspace_id), PK (T, workspace_id, principal_id), role, expires_at | FK về cả hai phía. Thành viên hết hạn mất quyền ngay khi đọc |
| scopes, grants | PK (T, scope_id), PK (T, grant_id), principal_id, scope_id, action, validity | Scope có loại và FK đích tương ứng. CHECK đúng một đích. Tách đọc, tải lên, chia sẻ, đồng bộ và quản trị |
| authz_state, resource_acl | PK T với authz_version, PK (R, acl_version), trạng thái, phạm vi trường, hạn xác minh | Quyết định quyền hiện tại độc lập với lịch sử nội dung. Thiếu chứng cứ quyền thì chặn |
| connections, source_connections | PK (T, connection_id), PK (T, source_id, connection_id), provider, secret_ref, permission_domain, config_version | Chỉ tham chiếu bí mật. Kiểm tra provider và miền quyền khi gắn. Có thể xoay token mà giữ danh tính nguồn |
| sources | PK (T, source_id), UNIQUE (T, provider, external_container_id, selector_key, permission_domain), epoch, published_revision, enrichment_revision, status | Chuẩn hóa selector trước khi ghi, các thành phần UNIQUE đều bắt buộc. Nguồn nội bộ dùng ID thư viện. Một nhánh theo dõi là một selector |
| workspace_sources, collections, collection_items | PK (T, workspace_id, source_id), PK (T, collection_id), PK (T, collection_id, item_id), tham chiếu R hoặc source và selector | Không cấp quyền ngầm qua bộ sưu tập. Bỏ một tham chiếu không xóa dữ liệu chung |

Một connection có thể đọc nhiều source. Hai connection chỉ dùng chung kết quả nếu ánh xạ cùng dữ liệu và chứng minh được cùng miền quyền. Với quyền theo trường, tạo biểu diễn đã lọc theo miền hoặc tách phần hạn chế thành resource riêng trước FTS, vector và tóm tắt. Catalog phát hành chung được ánh xạ qua entitlement vào phạm vi tenant, không tạo cạnh FK bắc qua tenant.

### Dữ liệu có phiên bản

| Bảng | Khóa và dữ liệu | Bất biến |
|---|---|---|
| source_epochs, publications | PK S, PK (S, revision), parent_revision, native_ref, operation_id, published_at, manifest_digest | Revision dương tăng trong S. Trong mô hình logic, 0 là chưa có bản đọc. DDL dùng NULL cho trạng thái này. Con trỏ có giá trị phải trỏ đúng bản đã commit |
| sync_state | PK (S, partition_key, filter_version), committed_cursor, covered_through, verified_at, coverage, requested_seq, processed_seq, lease_token | processed_seq ≤ requested_seq. Cursor đang quét thuộc sync_run. Gắn kết quả kiểm tra với phạm vi và bản công bố tương ứng |
| resources, resource_versions | PK R, UNIQUE (S, kind, external_id), PK V, native_version, valid_from, valid_to, record_hash, state, observed_at, blob_id | Khoảng hiệu lực [valid_from, valid_to), cuối NULL là mở. Một phiên bản hữu hiệu tại mỗi revision. Tombstone vẫn là một phiên bản |
| aliases | PK (V, namespace, alias_key), display_value, normalizer_version | Một alias có thể khớp nhiều resource. Chỉ hiện alias của phiên bản hợp lệ |
| documents, document_uploads | PK (T, document_id), FK R duy nhất, owner_id, PK (T, upload_id), expected_version, object_generation, status | Hai lần upload cùng tên có thể tạo hai document. Thay thế cần ID ổn định và điều kiện phiên bản |
| blobs, chunks | PK (T, reuse_domain, blob_id), PK (T, reuse_domain, chunk_id), content_digest, text_clean, search_vector, tokenizer_version | Blob bất biến gắn object key ngẫu nhiên và generation. Chunk chỉ chứa nội dung có cùng quyền. Không đọc trực tiếp từ API |
| manifest_items | PK (V, ordinal), UNIQUE (V, occurrence_id), FK chunk đầy đủ, section_key, locator, token_count | Cho phép cùng nội dung xuất hiện nhiều chỗ. Trang, dòng và thứ tự thuộc lần xuất hiện |
| edges, edge_evidence | PK (T, edge_id), FK R hai đầu, owner_version V, kind, method, edge_hash, confidence, PK (T, edge_id, evidence_no), evidence_version V, locator, digest | Mỗi khẳng định cần ít nhất một bằng chứng. Kiểm tra khi commit. Confidence trong [0,1]. Bằng chứng độc lập tạo khẳng định riêng |
| edge_dependencies | PK (T, edge_id, role, dependency_id), FK R và fingerprint yêu cầu hoặc FK V chính xác | Ghi điều kiện hiệu lực của mỗi đầu và dữ liệu trích xuất. Thay đổi không liên quan có thể giữ cạnh nếu fingerprint còn khớp |
| embeddings, vector_bindings | PK (T, reuse_domain, embedding_id), UNIQUE (T, reuse_domain, model_id, model_version, dimensions, input_hash), liên kết chunk với embedding, profile và khoảng hiệu lực enrichment | Kiểm tra chiều và profile. Chỉ dùng khi manifest, miền, đầu vào và phiên bản xử lý đều khớp |
| overlay_items | PK (T, owner_id, item_id), owner_version V trong source cá nhân, loại note, bookmark hoặc manual_edge, đích R tùy loại, điều kiện workspace/source, expires_at | Chủ sở hữu lấy từ phiên xác thực. Ghi chú độc lập được phép thiếu đích. Bookmark và liên kết phải có đích. Không cập nhật bản gốc |

Với resource_versions, dùng CHECK cho `valid_from > 0` và `valid_to IS NULL OR valid_to > valid_from`, UNIQUE có điều kiện trên R khi cuối mở và ràng buộc loại trừ GiST trên R cùng `int8range(valid_from,valid_to,'[)')` giao nhau. Bật hỗ trợ toán tử bằng cho khóa vô hướng khi dùng GiST. Tách staging khỏi bảng có hiệu lực. Kiểm tra tính liên tục khi đóng phiên bản trước và chèn phiên bản sau trong cùng transaction. Ràng buộc không chồng khoảng cũng áp dụng cho các binding cùng occurrence, miền và profile.

### Điều phối, ảnh chụp và kiểm toán

| Bảng | Khóa và nhiệm vụ |
|---|---|
| inbox, sync_runs, staging_items | UNIQUE (S, event_namespace, event_id), PK (S, run_id), PK (S, run_id, partition_key, item_key). Lưu mốc gốc, lease, filter, tiến độ trang, lỗi và manifest tạm |
| operations, outbox, jobs | PK (T, operation_id), UNIQUE (T, actor_id, action, idempotency_key) kèm request_digest, PK (T, event_id) cho outbox, UNIQUE (T, job_kind, dedupe_key) cho job. Lưu attempts, available_at, lease_until và fencing token |
| enrichment_publications | PK (S, enrichment_revision), profile, input_manifest, published_at. Ràng buộc vector và cạnh suy luận mã hóa khoảng [e_from, e_to) theo mốc này |
| read_snapshots, snapshot_sources | PK (T, snapshot_id), actor_id, workspace_id, authz_version, scope_digest, expires_at, PK (T, snapshot_id, source_id), FK (S, revision), enrichment_revision, coverage, observed_at, verified_at. Lưu cả phiên bản policy và cấu hình xếp hạng |
| reservations, usage_ledger, audit | PK (T, reservation_id), UNIQUE (T, job_id, meter, entry_kind, settlement_no) cho bút toán, PK (T, audit_id). Ghi chủ thể, mục đích, kết quả, lý do và các ID liên quan. Không lưu nội dung riêng trong log |

## 3. Giao dịch xuất bản

1. Worker lấy lease có thời hạn và token tăng dần, chụp S, revision nền, cấu hình, quyền sync, cursor và requested_seq. Mọi I/O với nguồn, parser, kho đối tượng và model chạy ngoài transaction xuất bản.
2. Chuẩn bị dữ liệu, xác minh digest và generation của blob đã ghi xong. Với gói lớn, dựng manifest bất biến theo phân đoạn, FTS và cạnh trong vùng chờ riêng. Kiểm tra đủ phân đoạn, FK, bằng chứng và số lượng theo manifest. Bản chờ không lọt vào truy vấn trực tiếp theo ID.
3. Khóa hàng source rồi sync_state theo thứ tự khóa cố định. Đối chiếu epoch, revision nền, config, trạng thái quyền, lease còn hạn và token. Nếu sai thì rollback và đối soát lại. Hai worker cùng nền không được cùng thắng. Với upload còn kiểm tra expected_version và cờ xóa của document.
4. Trong một commit, đóng khoảng cũ, ghi phiên bản và tombstone, manifest, alias, FTS, cạnh xác định, bằng chứng, publication, cursor đã hoàn tất, trạng thái operation, outbox và con trỏ mới. Với gói lớn có thể dùng bảng ánh xạ từ publication tới manifest phân đoạn đã chuẩn bị, đổi toàn bộ ánh xạ trong một commit. Mọi đường đọc khi đó đều phải đi qua manifest được chọn. Không triển khai đồng thời hai cách xác định hiệu lực cho cùng tập.
5. Cập nhật processed_seq tới mốc đã chụp. Nếu requested_seq lớn hơn, ghi việc chạy tiếp ngay trong transaction. Nếu không có thay đổi dữ liệu, chỉ cập nhật mốc đã kiểm tra, cursor hợp lệ và trạng thái chạy. Không tăng revision giả tạo. Sự kiện quyền luôn xử lý ngay dù nội dung không đổi.
6. Sau commit, worker lấy outbox theo lô có khóa bỏ qua hàng đang bận. Tạo job idempotent và đánh dấu đã chuyển cùng transaction trong PostgreSQL. Nếu chết sau khi gọi dịch vụ ngoài, đối soát theo ID trước khi tính phí lại. Chỉ công bố kết quả còn khớp đầu vào sau khi kiểm tra lại S, quyền, profile và trạng thái xóa.

Ví dụ, nguồn metadata ở epoch 3 xuất bản revision 42 thay 41. Lần đọc mới theo latest lấy con trỏ từ primary và thấy 42 ngay. Khi vector về, chỉ enrichment_revision tăng từ 8 lên 9. Snapshot (3,42,8) giữ thứ tự cũ và không thấy vector mới. Snapshot (3,41,8) vẫn đọc được dữ liệu cũ nếu còn lưu và còn quyền. Nếu cùng lúc thư viện file ở revision 19, không có phép so sánh thứ tự giữa 42 và 19.

## 4. Ranh giới đọc và thu hồi

- Chốt tất cả con trỏ trong cùng một transaction đọc nhất quán trên primary. Replica chỉ phục vụ khi đã thấy đầy đủ các mốc cần thiết. Snapshot lưu bền có TTL để phân trang, không giữ transaction mở giữa hai request.
- Bật và buộc RLS cho bảng tenant. Vai trò API không sở hữu bảng và không được bỏ qua RLS. Đặt tenant và actor theo transaction từ danh tính đã xác thực, thiếu ngữ cảnh thì từ chối. Tách vai trò staging, xuất bản, đọc và dọn dữ liệu. Không cấp SELECT tùy ý trên kho chunk, vector, blob, staging hoặc audit.
- Mỗi request, kể cả đọc snapshot ghim, cache, export và inspect, xác nhận lại actor, membership, grant, phạm vi kết nối, quyền hiện tại ở nguồn và quyền với phiên bản lịch sử. Quyền mới trên nội dung đã che không tự mở nội dung cũ chưa che. Không chứng minh được thì ẩn. Kiểm tra lại trước khi chuyển dữ liệu ra ngoài nếu phiên bản quyền đã đổi trong khi xử lý.
- Một cạnh chỉ hợp lệ khi cả hai đầu, chủ cạnh và **tất cả** bằng chứng còn hiệu lực trong từng mốc tương ứng, nằm trong phạm vi chọn và được phép đọc hiện tại. Áp dụng cùng điều kiện cho đồ thị ngược, chỉ số đếm, gợi ý và cảnh báo. Một bằng chứng bị cấm làm mất toàn bộ khẳng định phụ thuộc nó.
- Thu hồi hoặc yêu cầu xóa riêng tư ghi chặn tức thì và tăng authz_version trong cùng transaction, rồi phát outbox dọn cache, job, binding và blob. Xóa nghiệp vụ ở nguồn tạo tombstone cho bản hiện tại. Việc xem lịch sử còn phụ thuộc quyền lịch sử và chính sách lưu giữ. Chặn riêng tư có ưu tiên cao hơn pin.
- Khi dựng lại baseline do thay đổi danh tính, tạo epoch mới, đối soát xong mới đổi con trỏ. Vô hiệu worker cũ ngay khi bắt đầu chuyển. Không gắn ID của epoch cũ sang epoch mới bằng tên. Chỉ giữ bản cũ nếu còn chứng minh được quyền và nguồn gốc.

## 5. Chỉ mục và kiểm tra vận hành

| Đường truy cập | Chỉ mục khởi điểm |
|---|---|
| Tìm ID, alias, lịch sử | B-tree UNIQUE (S, kind, external_id), (S, namespace, alias_key), (R, valid_from DESC), GiST khoảng hiệu lực |
| FTS và gợi ý | GIN trên search_vector, GIN trigram cho alias đã chuẩn hóa nếu cần. B-tree (T, reuse_domain, chunk_id) trên manifest để tìm ngược |
| Duyệt và vô hiệu hóa cạnh | B-tree (T, from_source, from_epoch, from_id, kind, edge_id) và chiều to tương ứng. Chỉ mục ngược trên evidence_version và (R, fingerprint) của dependency |
| Hàng đợi | B-tree có điều kiện (available_at, priority, job_id) cho hàng sẵn sàng, (lease_until) cho hàng đang chạy, UNIQUE khóa chống lặp |
| Quyền, ảnh chụp | (T, principal_id, scope_id, action), (T, actor_id, expires_at), (S, revision) của các pin để dọn an toàn |
| Vector | Bắt đầu bằng khoảng cách chính xác trong tập được phép. Chỉ thêm HNSW cho phân vùng cùng profile, chiều và miền phù hợp sau khi đo recall, độ trễ và chi phí ghi |

Đo kế hoạch truy vấn trên tenant nhỏ, tenant lớn và trường hợp ACL chỉ cho đọc rất ít hàng. Kiểm tra cả chiều ngược của FK khi xóa. Dọn staging bỏ dở bằng TTL và lease. Dọn blob theo hai bước đánh dấu rồi kiểm tra lại mọi tham chiếu, pin còn hạn và lệnh giữ dữ liệu trước khi xóa đúng generation. Tránh xóa nhầm bản vừa được dùng lại bằng khóa trên bản ghi blob và trạng thái đang dọn.

## 6. Truy vết một kết quả

Từ một trích dẫn, phải lần được snapshot → source và epoch → publication → resource version → occurrence và locator → digest nội dung → lần đọc nguồn hoặc upload. Ghi native_ref như commit hoặc version trang, thời điểm quan sát, phương pháp trích xuất và phiên bản parser. Với cạnh, bổ sung từng bằng chứng và điều kiện phụ thuộc. Với vector, ghi profile và hash đầu vào trong nhật ký nội bộ. Giao diện chỉ trả thông tin người đọc được phép xem, không công khai object key, khóa cache hoặc hash để dò trùng.

Xem [quy trình nhập](ingestion.md), [quy tắc đọc](retrieval.md), [phân quyền](security.md) và [kiểm thử](testing.md).


## 7. Cấu trúc PostgreSQL

Các [migration](../../db/migrations) xác định cấu trúc hiện hành. Dùng [trình chạy migration](../../src/db/migrate.ts) qua `pnpm db:init` trên database thử nghiệm biệt lập. Mỗi thay đổi sau triển khai cần một migration mới.

**Ranh giới quyền.** Trong transaction mới, backend xác thực rồi đặt hai tham số bằng set_config('lake.tenant_id', $1, true) và set_config('lake.actor_id', $2, true). Không nhận giá trị này từ tham số tùy ý của client. Kết thúc transaction trước khi trả connection về pool. Chính sách RLS kiểm tra tenant và yêu cầu có actor, không xác thực người gọi có quyền tự đặt hai biến. Không cho người dùng chạy SQL bằng vai trò dịch vụ. Vai trò runtime không là owner, superuser hay BYPASSRLS. Ràng buộc cả SELECT và WITH CHECK trên từng bảng bổ sung. Áp kiểm tra grant, membership, quyền nguồn, ACL trường và nội dung lịch sử tại đường đọc được kiểm soát.

Trước vận hành cần hoàn thiện bảng cấp quyền và policy, registry connector, upload, staging và inbox, collection, overlay, profile, ngân sách, audit, lưu giữ, vai trò và quyền SQL tối thiểu. DDL lưu tham chiếu lịch sử bằng FK, do đó cần thiết kế thu gọn chuỗi publication trước khi dọn. Kiểm thử trên PostgreSQL đích cả trường hợp hai publisher tranh cùng revision, thu hồi khi đang phân trang, lease hết hạn, FK chéo tenant, thiếu actor, pin rỗng, khoảng chồng và cạnh thiếu bằng chứng. Đo kế hoạch truy vấn và tải thực trước khi chọn chỉ mục bổ sung.

## Lưu trữ trước P2

resource_versions.attributes dùng dấu hiệu object cho field ngoài DB. field_objects gắn digest với phiên bản và field. Mốc ACL theo revision cho phép thay đổi quyền trong cùng phiên bản nội dung. Xem [phạm vi P1.5](../archive/phases/P1.5.md).
