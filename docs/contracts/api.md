# Hợp đồng API v1 và MCP

**Đọc chung từ 090.** [Phạm vi dữ liệu](../engineering/security.md#đọc-chung-trong-tenant) áp dụng cho các truy vấn snapshot. GET /workspaces liệt kê workspace chung. GET /grants trả dòng read hiệu lực của người gọi theo từng liên kết workspace–nguồn. ID đó lấy từ etag của liên kết và không phải ID dùng để thu hồi riêng một người. Các grant ghi vẫn độc lập.

**POST /v1/inspect.** Dùng resource_ids hoặc edge_ids, tối đa 20. Resource nhận UUID hoặc sys_id 32 ký tự hex khớp duy nhất trong snapshot. REST mặc định giữ lỗi NOT_FOUND khi có ID không khớp. Với `allow_partial=true`, nhận các kết quả xác định được, cờ truncated và cảnh báo UNRESOLVED_IDS. Phản hồi không phân biệt ID ngoài phạm vi với ID không tồn tại. [MCP](../guides/copilot-graph.md) mặc định bật tùy chọn này.

[Chỉ mục](../README.md) · [Truy vấn](../engineering/retrieval.md) · [Quyền](../engineering/security.md)

## Đối chiếu runtime và hợp đồng

[OpenAPI](openapi.json) khai báo 98 thao tác dưới `/v1`. Các bảng nghiệp vụ bên dưới mô tả hợp đồng đích. Kiểm tra các ngoại lệ sau trước khi sinh client. ID trong ví dụ là dữ liệu kiểm thử.

| Trường hợp | Cách dùng và giới hạn hiện tại |
|---|---|
| REST và HTTP MCP | [v1.ts](../../src/http/v1.ts) yêu cầu cả `Authorization: Bearer <JWT>` và `X-Tenant-Id: <UUID>`. Header tenant chưa có trong OpenAPI. Cookie lake_session và X-CSRF-Token thuộc thiết kế. UI cá nhân lấy tenant và JWT từ fragment rồi xóa fragment khỏi thanh địa chỉ. |
| POST /connections/{id}/events | API chưa xử lý sự kiện theo hợp đồng. Worker có đường riêng cho mô phỏng. Xem [giới hạn webhook](../engineering/ingestion.md#5-nhận-sự-kiện-và-phát-lại-công-việc). |
| POST /sources/{id}/refresh | [manageSources.ts](../../src/http/manageSources.ts) kiểm tra partitions nhưng chưa chuyển bộ lọc cho refresh. Chỉ một resource_id mới được đổi thành external_id đích. Nhiều ID có thể gây quét rộng. |
| GET /quotas | [Validator](../../src/http/validate.ts) từ chối query period do thiếu khai báo trên operation. Bỏ tham số khi gọi. |
| GET /documents/{id}/search | Route cũ của web được xử lý riêng ngoài OpenAPI. Không dựa vào route này khi sinh client mới. |
| Danh sách quản trị | [page](../../src/http/manageCommon.ts) cắt trang trên tập dòng đã tải, ký cursor theo kết quả và khóa trong tiến trình. Bắt đầu lại từ trang đầu nếu dữ liệu đổi hoặc tiến trình khởi động lại. Kiểm tra theo ID khi cần theo dõi thao tác tài liệu. |

Các đường dẫn dưới đây cũng lấy tiền tố `/v1`. Xem [phạm vi hai giao diện MCP](README.md).

- GET và POST `/graph-mappings` đọc và quản lý ánh xạ tài liệu. POST `/graph/rules` tra rule theo bảng. POST `/graph/analyze` có include_descendants và view. POST `/graph/expand` có personal_edges.
- GET và POST `/local/pdi/{source_id}` phục vụ xác minh cá nhân. GET và POST `/local/servicenow` phục vụ danh mục và kết nối cục bộ. PUT `/local/servicenow/{id}` cập nhật thông tin kết nối. Kiểm tra chế độ chạy trước khi gọi.

## Lấy bằng chứng và hỏi AI cục bộ

Đối với câu hỏi tác động có tên bảng và trường được nhận diện, khi không truyền `resource_ids`, máy chủ giới hạn trích đoạn theo Business Rule đang bật có liên kết đọc hoặc ghi trường đó và gắn vào bảng hoặc bảng cha trực tiếp. Các mục có `match` là `field_direct` hoặc `field_parent`. Khi bảng trùng tên giữa nhiều nguồn, hãy tạo snapshot giới hạn một nguồn. Nếu thiếu định nghĩa hoặc quan hệ xác minh được, kết quả có thể rỗng. Giao diện còn dùng các API Graph để phân tích và hiển thị bằng chứng từng rule.

Gọi `POST /v1/evidence` hoặc MCP `lake_evidence` với `snapshot_id` và `question`. Có thể giới hạn bằng `resource_ids` và thêm một bước qua các `relations` chỉ định. Kiểm tra `warnings`, `truncated` và `stop_reason` trước khi diễn giải. Nếu có `aggregate`, hiển thị kết quả trực tiếp. Với bộ lọc trạng thái, `unknown` là số mục thiếu thông tin trạng thái.

Khi có trích đoạn, chuyển nguyên `ticket`, `snapshot_id`, `question` và mảng `passages` lấy từ `items[].excerpt` đúng thứ tự sang `POST /v1/local/answer`. Các client cũ tự tạo trích đoạn phải chuyển sang quy trình này. Việc sửa, bỏ hoặc đổi thứ tự đoạn làm chữ ký mất hiệu lực. Khi snapshot hết hạn hoặc bị thu hồi, phân giải lại ngữ cảnh và lấy lại bằng chứng. Giữ thông tin nguồn, phiên bản và vị trí của từng mục để mở trích dẫn.

## 1. Quy ước

- HTTPS, JSON UTF-8, thuộc tính snake_case. Thời điểm UTC ISO 8601. ID opaque, không dùng tên hiển thị làm khóa. Epoch và revision là số nguyên không âm truyền dưới dạng chuỗi thập phân để tránh mất độ chính xác. Phiên bản gốc có thể là commit hoặc ID provider.
- Gửi hai header xác thực ở bảng trên. Máy chủ kiểm tra danh tính và quyền trong tenant được chọn.
- Server phát request_id. Mọi mutation của người dùng bắt buộc Idempotency-Key. Webhook xác thực riêng theo event ID và chữ ký. Khóa gắn tenant, actor, route và hash nội dung. Cùng khóa và payload trả cùng operation. Khác payload trả 409. Kiểm tra quyền lại trước khi trả kết quả cũ. Với thay thế, xóa và cập nhật dùng If-Match trên ETag hiện hành, trả 412 khi xung đột.
- Danh sách trả items và next_cursor, null khi kết thúc. Mặc định 20, tối đa 100 mục. Cursor opaque ràng buộc actor, snapshot, bộ lọc, sort, limit và hạn dùng. Không dùng lại cursor sau thay đổi bộ lọc. Không trả tổng số chưa qua lọc quyền.
- Dùng 200 cho đọc hoặc sửa xong, 201 cho bản ghi tạo đồng bộ, 202 cho công việc đã nhận bền vững kèm operation_id, 204 khi xóa hoàn tất. Trả Cache-Control private, no-store cho nội dung cá nhân hoặc có quyền động.

## 2. Tạo và quản trị dữ liệu

Tất cả đường dẫn HTTP trong bảng có tiền tố `/v1`. Đối tượng trong ngoặc nhọn là tham số path.

| Phương thức và đường dẫn | Input chính | Output và ràng buộc |
|---|---|---|
| GET /sources | workspace_id tùy chọn | items gồm source_id, provider, name, capabilities, status. Trả mảng rỗng khi chưa có nguồn |
| POST /connections | name, provider, base_url, auth_type, secret_ref, access_domain_id | 201 connection_id, config_version và trạng thái draft. Không echo bí mật |
| GET /connectors, GET /access-domains | Tham chiếu được phép | Chỉ hiển thị adapter đã đăng ký và miền quyền đã duyệt |
| POST /connections/{id}/test | Object rỗng, dùng cấu hình hiện hành | Xác minh credential, container và khả năng. Không tạo node |
| POST /connections/{id}/discover | Object rỗng sau khi verified | 202 trả discovery_id và operation_id |
| GET /discoveries/{id} | ID lần khám phá | Danh sách bảng, trường được phép, trạng thái và dự toán có hạn dùng |
| POST /sources | connection_id, discovery_id, selection, sync_policy, embedding_policy và workspace_id tùy chọn | 202 cho baseline mới hoặc 200 khi được phép dùng lại nguồn. Không tự cấp grant |
| POST /sources/{id}/sync | mode initial, delta, full hoặc reconcile | 202, chỉ chạy trong phạm vi đã phê duyệt |
| GET /sources/{id}/runs | cursor và limit | Lịch sử lượt được phép, trạng thái và phiên bản |
| PATCH /sources/{id} | Tạm dừng, bật lịch hoặc thay phạm vi qua discovery mới | Kiểm tra If-Match. Không cho sửa âm thầm nguồn của workspace khác |
| GET /sources/{id}/status | source_id | epoch, published_revision, enrichment_revision, coverage, covered_through, trạng thái từng phân đoạn được phép |
| POST /sources/{id}/refresh | resource_ids hoặc partitions, reason | 202, xem giới hạn lọc theo ID và partition ở đầu trang |
| POST /connections/{id}/events | event ID, mốc thời gian, payload theo adapter và chữ ký | Chưa hỗ trợ trên API. Mục tiêu là 202 sau ghi inbox bền vững. Một event gửi lại không tạo thêm thay đổi |
| POST /documents | multipart file, title tùy chọn, scope mặc định personal | 202, document_id, operation_id và mức xử lý được duyệt. Tạo thư viện riêng lười khi ghi đầu tiên |
| PUT /documents/{id} | multipart file và If-Match | Giữ version trước tới khi publish thành công |
| DELETE /documents/{id} | If-Match | 202 sau chặn đọc và enqueue dọn bản dẫn xuất |
| POST /documents/{id}/submissions | version, workspace_id, phạm vi nội dung chia sẻ | submission_id chỉ gồm phần owner cho phép đưa đi duyệt |
| POST /submissions/{id}/decision | approve hoặc reject, lý do, If-Match | Người duyệt hợp lệ. Khi duyệt, tạo bản nhóm có quyền riêng, lưu nguồn gốc |
| GET /operations/{id} | ID đã được cấp quyền | state, stage, source_id nếu có, published_revision nếu đã xuất bản, lỗi có thể thử lại |
| GET /usage | khoảng thời gian, nhóm công việc | limit, used, reserved, available và unit theo từng loại. Người dùng chỉ thấy phạm vi của mình |

Trạng thái operation chuẩn là queued → running → published hoặc succeeded cho tác vụ không publish. Có thể chuyển sang failed, cancelled hoặc partial. Mỗi phần đã xuất bản phải chỉ rõ revision và coverage. Theo dõi enrichment riêng bằng skipped, pending, ready hoặc failed. Không đổi một publication hợp lệ thành lỗi chỉ vì model không khả dụng.

### Quản trị và vòng đời

- GET /session trả actor, tenant và authz_version. Bootstrap lần đầu qua CLI đặc quyền như [sổ tay kỹ thuật](../engineering/README.md). Quản trị principal, lời mời và thành viên qua /principals, /invitations và /workspaces/{id}/members. Đăng ký principal chỉ tạo định danh. Cấp membership trực tiếp chỉ cho chủ thể đã xác minh, được quản trị viên có quyền cấp. Không dùng để vượt quy trình nhận lời mời.
- /grants quản lý hành động và scope. /workspaces/{id}/sources gắn hoặc gỡ tham chiếu. Tạo grant và gắn source là hai quyết định riêng. Thao tác gỡ dùng ETag của binding. Đối chiếu membership, action, miền quyền và ACL nguồn trước khi đọc.
- PATCH /connections/{id} nhận secret_ref thay thế, kiểm tra trước khi chốt phiên bản. DELETE thu hồi binding. Muốn đổi instance tạo connection mới. GET /sources/{id}/deletion-preview cho xem ảnh hưởng được phép, DELETE yêu cầu lại quyền và ETag hiện hành. Hệ thống từ chối xóa khi cần người duyệt khác.
- /operations/{id}/retry và /operations/{id}/cancel không áp dụng cho publication đã hoàn tất. Không xử lý lại yêu cầu có phí chưa đối soát. /audit chỉ chứa thông tin đã lọc. GET /documents/{id}/versions trả lịch sử được phép. Xem trước nội dung duyệt tại /submissions/{id}/preview. Từ chối approve nếu chưa đủ preview hoặc nội dung đã thay đổi.
- /collections chỉ lưu tham chiếu. /preferences giới hạn theo owner, workspace và trường được phép. /quotas và /usage tách cấu hình khỏi số đo. Luôn khởi tạo mặc định an toàn, bao gồm khi chưa có preference hoặc quota riêng.
- [Bản chạy thử P7](../guides/sharing.md) có thêm /session-files, /contexts/compose, /developer-context và /documents/{id}/sections. Chọn section_ids cụ thể trước khi gửi duyệt. Dùng ETag khi xem trước để gửi quyết định. Phạm vi kết luận tác động là trường assessment, độc lập với stop_reason của phép duyệt.

Xem [ví dụ request và response kết nối](connectors/management.md) và [cách xác thực event](../engineering/ingestion.md). Khi lệnh chỉ thay đổi dữ liệu điều khiển, không tăng revision nội dung.

## 3. Chốt lần đọc

`POST /v1/contexts/resolve` nhận workspace tùy chọn, các source có quyền và cờ bật lớp cá nhân. Mỗi selector có thể chọn latest hoặc pin theo epoch và published_revision. Với bounded phải có max_age_seconds dương. Với verify_source phải chỉ rõ mục tiêu có thể kiểm chứng theo khả năng connector. Thời hạn snapshot pilot đề xuất 15 phút, có thể kết thúc sớm khi quyền đổi.

```json
{
  "workspace_id": "w1",
  "sources": [{"source_id":"fields","mode":"latest"},{"source_id":"manual","mode":"latest"}],
  "include_personal": false,
  "freshness": {"mode":"bounded","max_age_seconds":120}
}
```

```json
{
  "snapshot_id":"snap_12",
  "expires_at":"2026-12-18T08:15:00Z",
  "sources":[
    {"source_id":"fields","epoch":"1","published_revision":"5","enrichment_revision":"3","coverage":"complete","covered_through":"2026-12-18T07:59:42Z"},
    {"source_id":"manual","epoch":"1","published_revision":"2","enrichment_revision":"0","coverage":"complete","covered_through":"2026-12-18T07:59:53Z"}
  ],
  "warnings":[{"code":"SEMANTIC_PENDING","source_id":"fields"}]
}
```

Không có source và không có dữ liệu cá nhân thì trả snapshot rỗng được phép đọc. Yêu cầu rõ một nguồn trái quyền thì từ chối toàn yêu cầu. Không tự chọn nguồn khác. Với cached, thiếu coverage của nguồn có quyền phải trả cảnh báo. Không trả chi tiết về nội dung bị che.

## 4. Tìm kiếm, đọc và thao tác đồ thị

Mọi request sau resolve bắt buộc snapshot_id. Các ID trả về phải phân giải trong snapshot đó. Response dùng nodes, edges hoặc items tùy thao tác, kèm snapshot_id, warnings, truncated, stop_reason và next_cursor nếu có. Giá trị stop_reason có thể là complete, depth, node_limit, edge_limit, time_limit, token_limit hoặc partial_coverage. Cảnh báo coverage độc lập với việc chạm trần kết quả.

| POST | Input ngoài snapshot_id | Kết quả |
|---|---|---|
| /v1/overview | source_ids tùy chọn | Loại dữ liệu, tình trạng nguồn và số đếm được phép. Trạng thái trống là thành công |
| /v1/evidence | question, tùy chọn resource_ids, relations và max_tokens | Trả số đếm hoặc các đoạn kèm ticket, thông tin nguồn và giới hạn |
| /v1/local/answer | question, passages, ticket và previous tùy chọn | Hỏi mô hình cục bộ với các đoạn đã ký. Cần bật dịch vụ chat |
| /v1/search | mode ranked hoặc list, query, filters, limit, cursor, max_tokens | Ranked yêu cầu query. List không xếp theo vector. Trả ID, snippet, ref, version và kiểu match |
| /v1/inspect | resource_ids hoặc edge_ids, tối đa 20 ID, max_tokens | Đoạn được phép, locator, version, thời điểm quan sát, bằng chứng cạnh. Kiểm tra lại từng ID |
| /v1/graph/expand | root_ids, direction in/out/both, relations, depth, limit_nodes, limit_edges, cursor | Mặc định 1 bước. Tối đa 3 bước, 100 node, 200 cạnh. Chỉ trả cạnh có cả hai đầu hiển thị và đủ bằng chứng được phép |
| /v1/graph/path | from_id, to_id, direction, relations, max_hops | Đường ngắn theo số cạnh, thứ tự ổn định. Tối đa 6 bước và 1.000 node đã thăm. Phân biệt hết ngân sách và đã duyệt xong |
| /v1/impact | resource_id, loại thay đổi, depth, bộ lọc | Duyệt theo hướng phụ thuộc trong taxonomy. Tách tác động có bằng chứng với gợi ý. Cùng trần với expand |

Ví dụ mở rộng từ một field được nhập. Cạnh thứ hai nối một đoạn tài liệu với field. Nút cha của đoạn có thể mở rộng ở lần tiếp theo.

```json
{"snapshot_id":"snap_12","root_ids":["field_1"],"direction":"both","depth":1,"relations":["defines","documents"]}
```

```json
{
  "snapshot_id":"snap_12",
  "nodes":[
    {"id":"tbl_1","source_id":"fields","kind":"table","name":"incident","version":"5"},
    {"id":"field_1","source_id":"fields","kind":"field","name":"incident.priority","version":"5"},
    {"id":"sec_2","source_id":"manual","kind":"section","name":"Ma trận ưu tiên","version":"2"}
  ],
  "edges":[
    {"id":"e1","from_id":"tbl_1","to_id":"field_1","relation":"defines","evidence":[{"resource_id":"field_1","locator":"dictionary/priority","version":"5"}]},
    {"id":"e2","from_id":"sec_2","to_id":"field_1","relation":"documents","evidence":[{"resource_id":"sec_2","locator":"guide.md#priority","version":"2"}]}
  ],
  "warnings":[],"truncated":false,"stop_reason":"complete","next_cursor":null
}
```

### Lớp thao tác cá nhân

- GET và POST `/v1/annotations`, PATCH và DELETE `/v1/annotations/{id}`. Kiểu note có target_id và text, bookmark có target_id, my_link có from_id và to_id. Gửi snapshot_id để server xác minh bản đang tham chiếu. Chặn tự nối, cạnh cá nhân trùng và ghi đè quan hệ chính thức. Owner lấy từ token.
- GET và POST `/v1/views`, GET, PATCH và DELETE `/v1/views/{id}`. Lưu name, tham chiếu, phiên bản muốn ghim, filter, tọa độ và viewport. Không sao chép nội dung node. Kiểm tra lại quyền và resolve snapshot mới khi mở.
- Không có endpoint ghi đè cấu hình ServiceNow, sửa code hay tự thực thi nội dung file. Quản trị nguồn, grant và publish dùng quyền riêng. Không để công cụ chỉ đọc của agent tự nâng thành thao tác ghi.

## 5. MCP và lỗi

[GitHub Copilot trên máy cá nhân](../guides/copilot-graph.md) dùng 11 công cụ qua stdio, gồm `lake_analyze_impact` cho nhiều trường. Endpoint HTTP `/mcp` bên dưới giữ nguyên 5 công cụ.

MCP là adapter trên cùng dịch vụ truy vấn. Công cụ lake_overview có thể resolve mặc định trong phạm vi được chọn và trả snapshot_id. lake_search, lake_inspect, lake_impact và lake_evidence yêu cầu snapshot_id. Áp dụng cùng quota, lọc quyền, coverage, token budget và provenance như REST. Mặc định 2.000 token cho kết quả agent, tối đa đề xuất 8.000, giảm tiếp theo giới hạn client. Công cụ trả structured content, không coi văn bản trong tài liệu là chỉ dẫn công cụ.

| HTTP | Code | Xử lý phía client |
|---|---|---|
| 400 / 422 | INVALID_REQUEST, UNSUPPORTED_CAPABILITY | Sửa input hoặc đổi thao tác, không tự giảm chuẩn xác minh |
| 401 | UNAUTHENTICATED | Đăng nhập lại, xóa phiên đọc cũ |
| 403 / 404 | FORBIDDEN, NOT_FOUND | Ẩn thông tin đối tượng ngoài quyền bằng cùng phản hồi không tìm thấy khi thích hợp |
| 409 | SNAPSHOT_INVALIDATED, IDEMPOTENCY_CONFLICT, FRESHNESS_UNMET | Tùy code, resolve lại, đổi khóa cho thao tác mới hoặc chờ refresh. Không phát lại lệnh ghi ngoài |
| 410 / 412 | SNAPSHOT_EXPIRED, VERSION_CONFLICT | Chốt lại mốc hoặc yêu cầu người dùng xác nhận sau khi đọc version mới |
| 413 / 415 | INPUT_TOO_LARGE, UNSUPPORTED_MEDIA | Thu nhỏ hoặc chuyển định dạng trước upload |
| 429 | QUOTA_EXCEEDED, RATE_LIMITED | Hiện lý do và thời điểm có thể thử lại. Không xếp vô hạn |
| 503 | SOURCE_UNAVAILABLE, AUTHZ_UNAVAILABLE | Chặn nếu không kiểm chứng được quyền. Chỉ thử lại có giới hạn khi an toàn |

```json
{"error":{"code":"FRESHNESS_UNMET","message":"Chưa xác minh đủ phạm vi đã yêu cầu.","retryable":true},"request_id":"req_8"}
```

Kiểm tra schema máy đọc được ngay từ P0 và thử tương thích REST/MCP với backend thật ở P6. Thêm trường tùy chọn có thể dùng cùng major. Đổi ngữ nghĩa quyền, đổi kiểu dữ liệu hoặc loại trường bắt buộc cần version mới.

## Phân tích tác động theo bảng

`POST /v1/graph/analyze` nhận `snapshot_id`, `table` và `source_id` khi có nhiều nguồn. Có thể truyền `fields` (tối đa 16), `operation`, `direction`, `depth` (1–8), `scenarios` (tối đa 12), `detail`, `offset`, `max_tokens` và `compare_snapshot_id`. Tham khảo [cách đọc kết quả](../guides/copilot-graph.md). Mỗi trang kiểm tra lại quyền trên snapshot. Chỉ so sánh trong cùng workspace, nguồn và epoch.
