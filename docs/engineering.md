# Sổ tay triển khai cho kỹ sư và agent

[Chỉ mục](README.md) · [Lộ trình](phases/README.md) · [Quyền](security.md) · [API](api.md)

## 1. Điểm bắt đầu và thẩm quyền quyết định

Dự án xây từ đầu. Ngoài đặc tả, hợp đồng và trình duyệt đồ thị ngoại tuyến, repo đã có [mã và kiểm thử P1](phases/P1-run.md) cùng phần nền DB cần thiết. P0 còn các đầu việc chưa triển khai. Không giả định hiện có API, DB, tài khoản quản trị, credential hay dữ liệu. Chỉ nạp fixture trong DB thử nghiệm biệt lập.

Thứ tự giải quyết mâu thuẫn khi triển khai:

1. Giới hạn truy cập, xóa, ngân sách và điều kiện an toàn trong [security](security.md) và [cost](cost.md) luôn áp dụng. Nếu không xác định được quyền thì chặn.
2. [Đặc tả](specification.md) quyết định hành vi. [OpenAPI](contracts/openapi.json), [MCP](contracts/mcp-tools.json) và [job](contracts/jobs.schema.json) quyết định định dạng truyền. SDK quyết định quyền và năng lực adapter. Sửa mâu thuẫn ở contract và test trước khi sinh client.
3. [Mô hình dữ liệu](data-model.md) và [DDL](contracts/schema.sql) là cơ sở viết migration theo từng phase. Không chạy nguyên schema rồi áp lại migration trùng. Lịch sử đã deploy chỉ sửa bằng migration mới.
4. Task là đơn vị bàn giao. Chỉ chuyển cổng khi đạt tiêu chí trong [kiểm thử](testing.md). Không lấy ngưỡng minh họa làm kết quả đo.

## 2. Baseline kỹ thuật được chọn

Đây là quyết định thiết kế cho P0. Các phiên bản major là phạm vi tương thích ban đầu, không phải tuyên bố về phiên bản mới nhất hay kết quả kiểm thử của một build đã khóa.

| Hạng mục | Lựa chọn ban đầu | Việc cần khóa trong P0 |
|---|---|---|
| Runtime | Node.js 24, pnpm 10, TypeScript strict, ESM | Ghi phiên bản patch đã kiểm tra vào packageManager, engines, file toolchain, lockfile và image digest. CI dùng frozen lockfile |
| Backend | Fastify 5, driver pg 8, SQL tham số hóa, migration SQL có checksum | Một pool cho mỗi role, không dùng tài khoản sở hữu bảng trong API hoặc worker |
| Contract | OpenAPI 3.1.1, JSON Schema 2020-12, Ajv 8 ở chế độ 2020, MCP qua Streamable HTTP | Không dùng validator draft cũ cho unevaluatedProperties. Tách kiểm tra schema với quyền và invariant nghiệp vụ |
| Dữ liệu | PostgreSQL 17, pgvector 0.8.x, btree_gist, FTS. Object store qua S3 API | Chốt extension trong image kiểm thử. Mã hóa object, versioning và chặn public. DB queue và outbox trước khi cân nhắc broker |
| UI production | React 19, TypeScript, Vite, Cytoscape.js cho đồ thị, danh sách HTML tương đương | Client sinh từ OpenAPI và project qua view model. UI cục bộ hiện có là bản minh họa riêng |
| Auth và secret | OIDC qua BFF cho web, bearer riêng cho agent, vault adapter cho connector | Danh sách issuer, audience, endpoint và quyền theo môi trường. Không trộn user token với token crawl |
| Kiểm thử | Vitest, Playwright, PostgreSQL thật và object store riêng cho integration | Ghi seed, version, artifacts và dấu vết đã lọc. Luôn kiểm tra cả trường hợp từ chối |
| Quan sát | Log JSON, trace OpenTelemetry, metric Prometheus | Không dùng nội dung, actor, tên file hay sys_id làm nhãn metric không giới hạn |

Khi chọn patch, ghi một biên bản tương thích có ngày, runtime, gói phụ thuộc quan trọng, digest, lệnh kiểm tra và kết quả. Đường dẫn chuẩn cho hợp đồng là [OpenAPI 3.1.1](https://spec.openapis.org/oas/v3.1.1.html) và [JSON Schema 2020-12](https://json-schema.org/draft/2020-12). Rà [PostgreSQL row security](https://www.postgresql.org/docs/17/ddl-rowsecurity.html) khi thêm role, view hoặc bảng dữ liệu khách hàng.

## 3. Cấu trúc đích

```text
context-lake/
  src/
    runtime/              config, API, worker, scheduler
    auth/ admin/ db/      principal, grant, bootstrap, transaction
    sources/ connectors/  registry, discovery, provider adapters
    jobs/ ingestion/      lease, checkpoint, staging, publish
    graph/ retrieval/     taxonomy, entity resolution, impact, ranking
    context/ personal/    snapshot, annotation, view, session
    usage/                reservation, ledger, reconciliation
    http/ mcp/            transport, DTO và ánh xạ lỗi
  apps/web/src/           ứng dụng production
  db/migrations/          thứ tự schema chỉ tiến
  scripts/                bootstrap, migration và kiểm chứng
  tests/fixtures/         dữ liệu giả cô lập
  tests/p0/ ... tests/p8/ kiểm tra theo cổng
  tests/e2e/              luồng trình duyệt thật
  explorer/               UI cục bộ, tách khỏi build production
  docs/contracts/         hợp đồng đã review
```

API và MCP dùng chung một service. Connector trả dữ liệu theo [SDK](connectors/sdk.md), không trực tiếp ghi bảng chính. Chỉ module publish được đổi con trỏ. Định danh ngoài giữ nguyên chữ và số 0 đầu. Dùng camelCase trong TypeScript, snake_case tại biên. Mã lỗi có ý nghĩa ổn định, trường message không dùng cho nhánh điều kiện. Gói ID, version và cursor thành kiểu riêng. Chặn phụ thuộc vòng, không đổi adapter từ chuỗi do người dùng gửi rồi import động.

## 4. Cấu hình và bí mật

| Biến dự kiến | Yêu cầu và kiểm tra khởi động |
|---|---|
| APP_ENV, PORT, PUBLIC_ORIGIN | Môi trường rõ ràng. Origin tuyệt đối được phê duyệt, HTTPS ngoài môi trường test cục bộ |
| DATABASE_API_URL, DATABASE_WORKER_URL, DATABASE_MIGRATION_URL | Cấp theo tiến trình. Chỉ job migration nhận URL sở hữu schema. Startup kiểm tra current_user và quyền bypass |
| OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_AUDIENCE, SESSION_KEY_REF | Issuer gắn đúng tenant đã đăng ký. Xác minh đối tượng nhận và phiên, lấy khóa từ secret store |
| OBJECT_ENDPOINT, OBJECT_BUCKET, OBJECT_REGION, VAULT_ADDR | Endpoint đã cho phép. Kiểm tra bucket kín và khả năng đọc ghi theo role mà không in secret |
| CONNECTOR_ALLOWLIST, EGRESS_POLICY_REF | Danh sách rỗng nghĩa là không cho kết nối ngoài. Không dùng wildcard cho production |
| SYNC_WORKERS, PARSE_WORKERS, ENRICH_WORKERS | Pilot đề xuất 2, 1, 0 khi chưa duyệt model. Đặt thêm trần theo tenant và endpoint |
| EMBEDDING_MODE, EMBEDDING_PROFILE | Mặc định off. Khi bật, yêu cầu profile được duyệt và ngân sách. Không tự fallback sang API ngoài |
| LOG_LEVEL, OTEL_EXPORTER_OTLP_ENDPOINT | Log theo allowlist. Nếu thiếu collector giám sát phải hiện degraded theo chính sách môi trường |

Tên file .env.example chỉ chứa tên biến và giá trị vô hại. Connection riêng lưu secret_ref và phiên bản cấu hình trong DB. Không khai báo một cặp SN_USERNAME/SN_PASSWORD cho mọi tenant. Mock secret store chỉ khả dụng ở test. Cấm ghi token hoặc raw content vào trace, crash report, job và fixture.

## 5. Bootstrap và xác thực

1. Người vận hành đã xác thực vào môi trường triển khai tạo một yêu cầu bootstrap có issuer, subject chính xác, tên tenant và hạn ngắn. CLI dùng quyền triển khai riêng, xác nhận chủ thể qua IdP, ghi fingerprint yêu cầu và log audit. Không mở endpoint công khai cho người truy cập đầu tiên tự nhận admin.
2. Trong một transaction, khóa định danh tenant, kiểm tra yêu cầu chưa dùng và còn hạn, ghi tenant, principal, membership quản trị và đánh dấu yêu cầu đã tiêu thụ. Retry cùng ID đọc lại kết quả không tạo admin thứ hai. Chặn thay đổi khiến tenant hoạt động mất quản trị viên cuối cùng.
3. Admin đăng nhập qua Authorization Code với PKCE, state và nonce. BFF đổi code ở server, kiểm tra chữ ký, issuer, audience, hạn, nonce và tình trạng membership. Cookie HttpOnly, Secure, SameSite, xoay ID sau đăng nhập hoặc nâng quyền. Đăng xuất hủy phiên server. Người ở nhiều tenant chỉ chọn trong membership hợp lệ, đổi tenant cấp phiên mới và làm trống context cũ.
4. Admin tạo workspace rỗng, đăng ký principal đã xác minh, gắn membership, cấp grant có thời hạn và quota. Lời mời chưa được người đúng issuer + subject chấp nhận chưa có quyền. Quản trị không tự đọc tài liệu riêng. Thay đổi quyền và tăng authz_version cùng transaction.
5. Kiểm tra 0 nguồn, 0 node và 0 job embedding trước khi chấp nhận tải file đầu tiên. Đăng ký adapter chỉ thêm capability. Tài liệu và nguồn thật luôn cần thao tác chủ động.

## 6. Quy trình làm việc của agent

- Đọc [mục lục phase](phases/README.md), chọn task nhỏ nhất có tiền đề đã đạt. Ghi rõ ID task, contract, tệp tạo, invariant, dữ liệu thử và tiêu chí dừng. Với tác vụ chia module, thống nhất DTO trước rồi mới tách người thực hiện.
- Tạo ca thử fail đúng lý do, thực hiện thay đổi tối thiểu và chạy lại cả ca âm lẫn ca dương. Khi thêm bảng tenant cần kiểm tra phiên rỗng, dùng lại connection, quyền cũ, worker sai tenant và FK chéo. Khi thêm job cần chạy thử trùng, quá hạn lease và crash hai phía commit.
- Đầu P0 tạo manifest và lockfile lần đầu bằng bản pnpm đã chọn. Các lần cài sau chạy `pnpm install --frozen-lockfile`, `docker compose up -d`, `pnpm db:init` hai lần, `pnpm typecheck`, `pnpm exec vitest run tests/p0`. CI kiểm tra cả vai trò DB và quyền bucket thật. Sau P6 bổ sung Playwright. Không tự tạo dữ liệu thật hay gọi instance thật khi chỉ có mock.
- Mỗi PR nêu thay đổi hành vi, đường rollback, thay đổi dữ liệu và quyền, ca chưa chạy, fixture, query plan nếu thêm index và số đo nếu đổi model. Cập nhật OpenAPI, SDK, schema job, test tương ứng và tài liệu trong cùng thay đổi.
- Báo cáo cuối task phải phân biệt đạt trên mock, integration thật và pilot. Dừng phát hành nếu có ca rò dữ liệu, mất thay đổi đã xác nhận, ghi nợ trùng hoặc mất bằng chứng bắt buộc. Các issue ngoài phạm vi ghi backlog với điều kiện kiểm chứng, không tự kích hoạt adapter hay gửi dữ liệu ngoài.

## 7. Hạng mục có thể tái sử dụng từ mã tham khảo

Tách thuật toán phân trang, ánh xạ metadata, AST và bộ thử từ mã có sẵn nếu vượt contract mới. Không phục hồi schema cũ, secret hay watermark. Đặc biệt, OAuth password grant khác client_credentials. Mọi adapter phải qua test theo connection và qua kiểm tra quyền trường trước khi được dùng cho pilot.
