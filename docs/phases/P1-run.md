# Chạy và kiểm chứng Phase 1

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
pnpm exec vitest run tests/p0 tests/p1
```

CI dùng cùng luồng với dịch vụ `pgvector/pgvector:0.8.1-pg17`. Khi đã cung cấp URL mà kết nối thất bại, bộ thử báo lỗi. Admin chỉ khởi tạo schema, cấp role và thiết lập fixture. Mã đọc chạy với `lake_api` qua hàm thuộc `lake_reader`. Mã ghi dùng `lake_worker`. Cả ba role đều NOLOGIN, không sở hữu bảng và không bypass RLS. Ứng dụng phải gắn actor và tenant đã xác thực trong giao dịch trên cùng kết nối, không cho người dùng tự đặt hai giá trị này.

## Đối chiếu yêu cầu

| Nhiệm vụ | Điểm vào và điều kiện | Test trong tests/p1 |
|---|---|---|
| P1-01 | `registerSource` nhận lựa chọn được core duyệt, chuẩn hóa partition và field, kiểm tra container, domain và phiên bản connection. File dùng ID thư viện. Mount workspace không cấp quyền đọc. | source-contract.test.ts |
| P1-02 | `appendVersion` chỉ ghi trong giao dịch có revision. `setAccess` đổi quyền độc lập. `blockUnavailable` chặn hàng chưa xác minh. `readResource` giao ACL của phiên bản với ACL mới nhất, grant và membership. | resource-identity.test.ts, integration.test.ts |
| P1-03 | `normalizeBatch` kiểm tra từng hàng bằng profile của core, loại hàng lỗi và cả hai phía xung đột. `normalizePages` chỉ trả checkpoint ứng viên khi `sdk.verifyPages` xác minh đúng chuỗi đã đọc. | envelope.test.ts, integration.test.ts |
| P1-04 | `ConnectorRegistry` chỉ nhận module tĩnh. `createDiscovery` dùng connection trước khi có source. `createSdk` giữ target và khả năng đã chốt. `createJob` và `validateJob` dùng schema v1 cùng khóa chống trùng. | sdk.test.ts, jobs.test.ts |
| P1-05 | `runConformance` nhận factory kịch bản với đồng hồ và provider giả. Kiểm tra tập tối thiểu, tập đầy đủ và các adapter cố ý báo sai. | conformance.test.ts, evidence.test.ts |

### Các quyết định cần lưu ý

- Định danh tự nhiên chỉ duy nhất khi vòng đời còn mở. Chỉ mục `active_identity` thay ràng buộc UNIQUE toàn lịch sử của DDL tham chiếu để đáp ứng G1.1. Xóa đã chứng minh sẽ đóng vòng đời. ID cũ và tombstone được giữ riêng. Bản ghim của vòng đời đã xóa bị chặn.
- Migration 001 và 002 cung cấp phần nền cần cho P1. Migration 010 và 011 bổ sung nguồn, grant đọc, phiên bản, ACL và các mốc revision. Không áp dụng chồng `docs/contracts/schema.sql`. Các mốc revision của test được tạo trong giao dịch. Giao dịch publication, manifest, blob thật và con trỏ hiện hành thuộc P3.
- Mỗi field được khai báo kiểu và mục đích trong profile. Văn xuôi dùng NFC và LF, mã và ID giữ nguyên. Locator dạng `partition/id#field` hoặc `document/id#L1-L3`. Mất quyền, lỗi từng phần và thiếu trường không tạo tombstone. Chỉ core được phân giải policy, xác minh bằng chứng và cấp danh sách người đọc. Không lấy policy nội bộ từ JSON của người dùng.
- `WindowSpec.consistency` mô tả snapshot hoặc cửa sổ có giới hạn. Tập capability v1 theo SDK, không giả định mọi lần full scan là snapshot. File đăng ký qua `registerFile`, độc lập với PullConnector. Parser thật và ServiceNow thật thuộc P3.
- Trước khi mở provider, core phải triển khai callback kiểm tra cấu hình, ngân sách, bằng chứng kết thúc, quyền và schema partition của môi trường đó. Kết quả SDK không tự nâng checkpoint hoặc cấp quyền. Credential, discovery có phê duyệt và điều phối thật thuộc P2.

## Bằng chứng và giới hạn

Chạy cả hai thư mục test cùng lúc để tạo `artifacts/p1/`. Xem `run.json` cho phiên bản schema, môi trường và thời gian, `results.json` cho số ca theo tệp, `rls.json` cho catalog, `normalized.json` cho mẫu giả, `capabilities.json` và `conformance.json` cho từng cấu hình. CI lưu báo cáo sau khi kiểm tra thành công.

Bản chạy cục bộ dùng PostgreSQL qua WASM. Docker daemon không sẵn sàng khi triển khai nên chưa kiểm chứng image, digest và đường kết nối pg độc lập. Chưa nghiệm thu toàn bộ G0, bao gồm xác thực, bootstrap, quản trị, audit và kho đối tượng. G1 còn chờ chạy trên môi trường đích và duyệt kiến trúc, bảo mật, QA. Không dùng kết quả này để mở pilot. Khi quay lui, ngừng đăng ký module, chặn lô sai phiên bản, giữ lịch sử và sửa schema bằng migration kế tiếp.
