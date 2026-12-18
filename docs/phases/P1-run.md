# Chạy và kiểm chứng P0 và P1

[Phạm vi P1](P1.md) · [SDK v1](../connectors/sdk.md) · [Mô hình dữ liệu](../data-model.md) · [Ma trận nghiệm thu](../testing.md)

## Chạy tại máy

Ngày kiểm tra 18/12/2026. Dùng Node.js 24.19.0, pnpm 10.33.4, TypeScript 5.9.3, Vitest 4.1.10, Ajv 8.20.0 và pg 8.23.1. Các bài hồi quy cũ cần Python 3.10+ có jsonschema 4.x hỗ trợ Draft 2020-12.

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm exec vitest run tests/p0 tests/p1
pnpm regression
```

Khi không đặt `TEST_DATABASE_URL`, bộ thử tạo PostgreSQL 17.5 trong bộ nhớ bằng PGlite 0.3.15, có btree_gist 1.7 và vector 0.8.0. Các bài thử thực thi SQL, đổi role, kiểm tra RLS và hủy giao dịch chứa dữ liệu giả. Không gọi mạng, tạo dữ liệu mẫu lúc khởi động hoặc chạy worker. Test khóa ngoại dùng workspace chỉ tồn tại ở tenant khác. Test lịch sử kiểm tra cả trigger hoãn bằng `SET CONSTRAINTS ALL IMMEDIATE`.

## Chạy với PostgreSQL 17 độc lập

Chỉ dùng DB thử nghiệm biệt lập. Thiết lập `POSTGRES_PASSWORD` bằng mật khẩu tạm, rồi chạy `docker compose up -d --wait`. Compose chỉ công bố cổng 55432 trên loopback. Dữ liệu nằm trên tmpfs và sẽ mất khi dừng container. Đặt `DATABASE_MIGRATION_URL` và `TEST_DATABASE_URL` tới DB `lake_test` bằng tài khoản quản trị của container thử nghiệm, ví dụ PowerShell sau.

```powershell
$encoded = [Uri]::EscapeDataString($env:POSTGRES_PASSWORD)
$env:DATABASE_MIGRATION_URL = "postgresql://postgres:$encoded@127.0.0.1:55432/lake_test"
$env:TEST_DATABASE_URL = $env:DATABASE_MIGRATION_URL
pnpm db:init
pnpm db:init
pnpm verify:runtime
pnpm exec vitest run tests/p0 tests/p1
```

CI dùng cùng luồng với dịch vụ `pgvector/pgvector:0.8.1-pg17`. Khi đã cung cấp URL mà kết nối thất bại, bộ thử báo lỗi. Admin chỉ khởi tạo schema, cấp role và thiết lập fixture. Mã đọc chạy với `lake_api` qua hàm thuộc `lake_reader`. Mã ghi dùng `lake_worker`. Cả ba role đều NOLOGIN, không sở hữu bảng và không bypass RLS. Ứng dụng phải gắn actor và tenant đã xác thực trong giao dịch trên cùng kết nối, không cho người dùng tự đặt hai giá trị này.

## Đối chiếu yêu cầu

| Nhiệm vụ | Điểm vào và điều kiện | Test trong tests/p1 |
|---|---|---|
| P1-01 | `registerSource` nhận lựa chọn được core duyệt, chuẩn hóa partition và field, kiểm tra container, domain và phiên bản connection. File dùng ID thư viện. Mount workspace không cấp quyền đọc. | source-contract.test.ts |
| P1-02 | `appendVersion` chỉ ghi trong giao dịch có revision. `setAccess` đổi quyền độc lập. `blockUnavailable` chặn hàng chưa xác minh. `readResource` giao ACL tại revision với ACL mới nhất, grant và membership. | resource-identity.test.ts, integration.test.ts |
| P1-03 | `normalizeBatch` kiểm tra từng hàng bằng profile của core, loại hàng lỗi và cả hai phía xung đột. `normalizePages` chỉ trả checkpoint ứng viên khi `sdk.verifyPages` xác minh đúng chuỗi đã đọc. | envelope.test.ts, integration.test.ts |
| P1-04 | `ConnectorRegistry` chỉ nhận module tĩnh. `createDiscovery` dùng connection trước khi có source. `createSdk` giữ target và khả năng đã chốt. `createJob` và `validateJob` dùng schema v1 cùng khóa chống trùng. | sdk.test.ts, jobs.test.ts |
| P1-05 | `runConformance` nhận factory kịch bản với đồng hồ và provider giả. Kiểm tra tập tối thiểu, tập đầy đủ và các adapter cố ý báo sai. | conformance.test.ts, evidence.test.ts |

### Các quyết định cần lưu ý

- Định danh tự nhiên chỉ duy nhất khi vòng đời còn mở. Chỉ mục `active_identity` thay ràng buộc UNIQUE toàn lịch sử của DDL tham chiếu để đáp ứng G1.1. Xóa đã chứng minh sẽ đóng vòng đời. ID cũ và tombstone được giữ riêng. Bản ghim của vòng đời đã xóa bị chặn.
- Migration 001 và 002 cung cấp phần nền cần cho P1. Migration 010 và 011 bổ sung nguồn, grant đọc, phiên bản, ACL và các mốc revision. Không áp dụng chồng `docs/contracts/schema.sql`. Các mốc revision của test được tạo trong giao dịch. Giao dịch publication, manifest, kho đối tượng từ xa và con trỏ hiện hành thuộc P3.
- Mỗi field được khai báo kiểu và mục đích trong profile. Văn xuôi dùng NFC và LF, mã và ID giữ nguyên. Locator dạng `partition/id#field` hoặc `document/id#L1-L3`. Mất quyền, lỗi từng phần và thiếu trường không tạo tombstone. Chỉ core được phân giải policy, xác minh bằng chứng và cấp danh sách người đọc. Không lấy policy nội bộ từ JSON của người dùng.
- `WindowSpec.consistency` mô tả snapshot hoặc cửa sổ có giới hạn. Tập capability v1 theo SDK, không giả định mọi lần full scan là snapshot. File đăng ký qua `registerFile`, độc lập với PullConnector. Parser thật và ServiceNow thật thuộc P3.
- Trước khi mở provider, core phải triển khai callback kiểm tra cấu hình, ngân sách, bằng chứng kết thúc, quyền và schema partition của môi trường đó. Kết quả SDK không tự nâng checkpoint hoặc cấp quyền. Credential, discovery có phê duyệt và điều phối thật thuộc P2.

## Bằng chứng và giới hạn

Chạy cả hai thư mục test cùng lúc để tạo `artifacts/p1/`. Xem `run.json` cho phiên bản schema, môi trường và thời gian, `results.json` cho số ca theo tệp, `rls.json` cho catalog, `normalized.json` cho mẫu giả, `capabilities.json` và `conformance.json` cho từng cấu hình. CI lưu báo cáo sau khi kiểm tra thành công.

## Kết quả P0 và P1 trước khi bổ sung P1.5

Đã chạy Node 24.19.0, PostgreSQL 17.8, vector 0.8.1 và btree_gist 1.7 trên image của Compose qua Podman. Dùng volume thử riêng để kiểm tra lại sau restart. Bảy migration áp dụng được hai lần. Typecheck, regression và 107/107 test qua, không bỏ qua ca nào. Xem báo cáo tại `artifacts/p0/` và `artifacts/p1/`. CI tạo lại báo cáo từ checkout. Các thư mục này được gitignore.

| Cổng | Bằng chứng tự động |
|---|---|
| G0.1 | foundation.test.ts và rls.test.ts kiểm tra danh tính, owner, vai trò, RLS, kết nối tái sử dụng, thu hồi và khóa chéo tenant |
| G0.2 | resource-identity.test.ts đổi ACL từng đầu cạnh, bằng chứng và trường tạo summary trên tài nguyên thật. Kiểm tra đọc blob trước và sau thu hồi |
| G0.3 | Hai kết nối PostgreSQL cùng bootstrap, chỉ một lần tạo admin. PGlite thử lại tuần tự. verify:runtime tạo hai login NOINHERIT tạm, chạy API và worker hai vòng, kiểm tra DG0 và từ chối thư mục công khai |
| G1.1 | resource-identity.test.ts và integration.test.ts kiểm tra định danh, vòng đời, ACL lịch sử và quyền hiện tại |
| G1.2 | envelope.test.ts kiểm tra payload, chuẩn hóa, bằng chứng xóa và dữ liệu không hợp lệ |
| G1.3 | sdk.test.ts, conformance.test.ts và integration.test.ts kiểm tra baseline, cursor, adapter báo sai và File không cần connection ngoài |

## Cấu hình nền tảng

Dùng [.env.example](../../.env.example) làm danh sách biến. Truyền biến qua môi trường riêng của từng tiến trình. Lệnh `pnpm verify:runtime` chỉ dành cho DB thử trống tên `lake_test` đã migrate. Lệnh tạo login tạm và dùng khóa RSA sinh trong bộ nhớ. Chạy trước khi thêm dữ liệu. Không cấp URL migration hay bootstrap cho API hoặc worker.

- Tạo login riêng NOINHERIT cho mỗi tiến trình. Cấp `lake_control` cho login của API, `lake_worker` cho login của worker. Đặt URL tương ứng trong `API_DATABASE_URL` hoặc `WORKER_DATABASE_URL`. Không cấp quyền sở hữu, SUPERUSER hoặc BYPASSRLS. API chuyển role trong transaction. Đọc nội dung dùng `lake_api` riêng qua hàm giới hạn trường.
- Đặt `OIDC_ISSUER`, `OIDC_AUDIENCE`, `OIDC_PUBLIC_KEY` dạng PEM RSA tối thiểu 2048 bit. Chỉ dùng issuer tin cậy cấp bearer RS256 cho audience này. Đặt `OBJECT_ROOT` là thư mục tuyệt đối của tài khoản chạy dịch vụ, mode 0700, nằm dưới thư mục cha đáng tin cậy. Kho thử P1.5 dùng tệp riêng theo tenant, source, epoch và SHA-256, không có endpoint liệt kê.
- Qua CLI vận hành `pnpm bootstrap`, truyền `BOOTSTRAP_DATABASE_URL` có quyền tạo tenant riêng và cấu hình issuer. Đưa JSON qua stdin từ kênh triển khai được ủy quyền. Trường `token` là bearer đã cấp cho người nhận. Trường `request` gồm `tenantId` UUID, `name`, `issuer`, `subject`, `expires` theo giây Unix trong 10 phút tới. CLI đối chiếu danh tính và lưu fingerprint. Retry cùng yêu cầu còn hạn trả created=false.
- Chạy `pnpm api` và `pnpm worker` riêng trên loopback, mặc định cổng 8080 và 8081. GET /live kiểm tra tiến trình, GET /ready kiểm tra primary, role, schema và thư mục riêng. Worker chưa nhận job. API dùng Authorization Bearer và X-Tenant-Id. GET /session, POST /workspaces, /principals, /invitations và /invitations/{id}/accept, PATCH hoặc DELETE /workspaces/{id}/members/{principalId} là phạm vi quản trị hiện tại. Chuyển quản trị viên và thay đổi grant qua module nội bộ trong transaction có actor đã xác minh.

## Phạm vi duyệt

Kiểm thử dùng issuer giả, vault adapter giả và kho tệp cục bộ. Chưa tích hợp IdP trình duyệt, dịch vụ vault hoặc kho đối tượng từ xa. Chưa có đồ thị, vector hay hàng đợi thật để kiểm tra đường đọc về sau. DG0 hiện đo các bảng nội dung đã tồn tại. P0 dùng audit DB cho thay đổi thành công, log mã từ chối và trace ID cho lỗi HTTP. Cần nền tảng, bảo mật, kiến trúc và QA xem xét bằng chứng trước khi ký G0/G1. Không dùng kết quả này để mở pilot.

## Kiểm chứng [P1.5](P1.5.md)

Bộ thử P1 bao gồm cả P1.5. Khi dùng PGlite, Vitest chạy từng tệp trong tiến trình riêng để cách ly WebAssembly. Khi có PostgreSQL độc lập, Vitest dùng luồng. Chạy benchmark riêng với `TEST_DATABASE_URL` trỏ đến DB thử trống đã migrate, sau khi kết thúc các kiểm thử khác.

```sh
LAKE_STORAGE_BENCH=1 pnpm exec vitest run tests/p1/resource-identity.test.ts -t 'measures 10k'
```

Bài đo tạo 10.000 tài nguyên có title và script ngắn, quét lại nguyên trạng, rồi đổi title của 100 tài nguyên. Cả ba lần dùng chung một giao dịch và rollback cuối bài. Mỗi lần in thời gian ghi tuần tự, tổng số phiên bản, số ACL và tổng pg_column_size(attributes) của mọi phiên bản. Đây là số byte riêng cột JSONB. Để tính chi phí triển khai còn cần đo bảng, chỉ mục, WAL, backup, kho object và tải đồng thời.

Bài thử 1 MiB dùng field script riêng. Hai phiên bản đổi title chỉ dùng một file, mỗi attributes khi xuất JSON dưới 100 byte. Test đổi quyền giữa lúc đọc và từ chối digest sai. Hãy đối chiếu [bộ thử lưu trữ](../../tests/p1/storage.test.ts) và [bộ thử phiên bản](../../tests/p1/resource-identity.test.ts).

### Kết quả P1.5 ngày 18/12/2026

Node 24.19.0, PostgreSQL 17.12 và vector 1.0.0 trên DB thử riêng. Tám migration áp dụng hai lần, kiểm tra API và worker thành công. PostgreSQL qua 113/113 bài, PGlite qua 112/112 bài. Riêng bài đếm khóa dùng pg_locks trên PostgreSQL độc lập. Typecheck và hồi quy Graph, DOM, tài liệu, hợp đồng Python đều qua.

Phép thử hai giao dịch lớn cùng lúc từng làm đầy bộ nhớ khóa khi mỗi định danh chiếm một khóa advisory đến cuối giao dịch. Sau khi đổi sang khóa theo tenant, source và epoch, quan sát một khóa advisory cho nguồn thử với 10.000 record. Các transaction cùng ghi vào một epoch phải chờ nhau. Chưa đo thông lượng của nhiều nguồn độc lập sau thay đổi.

| Lượt quét tuần tự | Tổng phiên bản | Tổng ACL | Byte của attributes | Giây |
|---|---:|---:|---:|---:|
| Nhập 10.000 record | 10.000 | 10.000 | 400.000 | 318,799 |
| Không thay đổi | 10.000 | 10.000 | 400.000 | 326,351 |
| Đổi 100 title | 10.100 | 10.000 | 404.300 | 454,872 |

Bài đo riêng hoàn thành sau khoảng 18 phút 22 giây. Dù không tăng số phiên bản ở lượt hai, mỗi record vẫn cần tra quyền, so sánh hash và cập nhật last_seen_revision. P2 nên đo xử lý theo lô và đọc delta trước khi mở rộng. Một số kiểm thử khác chạy cùng máy trong lượt đầu. Chưa thể suy ra tốc độ production từ phép đo này.
