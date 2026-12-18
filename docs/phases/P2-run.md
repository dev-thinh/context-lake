# P2 · Chạy và kiểm chứng điều phối đồng bộ

[Phạm vi P2](P2.md) · [Nền tảng](P1-run.md) · [Kịch bản tích hợp](../../tests/p2/sync.test.ts)

## Phạm vi đã chạy

P2 dùng adapter mô phỏng, không gọi mạng bên ngoài và không đọc credential thật. Dữ liệu thử chỉ gồm một nguồn cấu hình giả. Bộ thử còn dựng hai instance riêng để kiểm tra cô lập. G0, G1 và G2 chờ phê duyệt độc lập. Chưa mở pilot.

Dùng DB thử trống tên lake_test, Node 24.19.0, pnpm 10.33.4 và môi trường như [hướng dẫn P1](P1-run.md). Dùng riêng DATABASE_MIGRATION_URL và TEST_DATABASE_URL cho quy trình kiểm thử. Không gắn tài khoản quản trị vào dịch vụ. Đặt cả hai URL khi kiểm tra PostgreSQL độc lập. Bỏ TEST_DATABASE_URL để chạy Vitest với PGlite.

```sh
pnpm typecheck
pnpm db:init
pnpm db:init
pnpm verify:runtime
pnpm exec vitest run tests/p0 tests/p1 tests/p2
pnpm regression
```

Lệnh verify:runtime tạo tenant tạm, hai login không sở hữu bảng, API và worker trên loopback. [Bài thử HTTP](../../scripts/verify-sync.ts) xác thực bằng bearer, tạo workspace, kiểm tra kết nối, khám phá, xem trước, duyệt đồng thời hai lần và chờ worker báo complete. Dọn dữ liệu thử theo tenant sau khi đóng server. Không dùng với DB chia sẻ.

## Ánh xạ nhiệm vụ

| Mục | Mã và hành vi đã triển khai |
|---|---|
| P2-01 | [Quản lý](../../src/connections/manage.ts) kiểm tra quyền admin, HTTPS origin chính xác, reference gắn tenant và phiên bản. Đổi secret, pause hoặc remove vô hiệu xác minh và lease. Không duy trì cache token. Đổi miền quyền cần connection và phê duyệt mới. |
| P2-02 | [Khám phá](../../src/connections/discover.ts) dùng SDK v1 và danh sách field phía core. Kết quả sống tối đa 15 phút, xác minh kết nối tối đa 24 giờ. Duyệt khóa theo tenant và ghi một stream ban đầu. Mount workspace độc lập với grant đọc. |
| P2-03 | [Quét](../../src/sync/scan.ts) chốt cửa sổ từng partition. Adapter hỗ trợ delta phải trả lower trước mốc cũ. SDK loại trùng, kiểm tra chuỗi trang và bằng chứng cuối. So ID và native version với danh sách kỳ vọng độc lập trong fixture. |
| P2-04 | [Inbox](../../src/sync/inbox.ts) dùng bộ đếm received và finished để giữ tín hiệu đến khi worker sắp kết thúc. Quét bù theo lịch và đối soát mỗi ngày. Webhook chỉ kích hoạt đọc lại. |
| P2-05 | Lưu hash nội dung và checkpoint trong cùng giao dịch theo partition, epoch và fingerprint. Khởi động lại từ checkpoint đã commit. Refresh một ID đọc cửa sổ và chỉ ghi ID đó. Không suy ra xóa từ lỗi hoặc thiếu hàng. Chỉ thay inventory khi snapshot đã kiểm chứng hoặc xử lý xóa tường minh có bằng chứng. |
| P2-06 | [Lease và quota](../../src/sync/lease.ts) giữ trước ngân sách khi claim, cùng giao dịch chuyển sang running. Kiểm tra generation trước mỗi lượt đọc và khi ghi. Theo dõi coverage, thời điểm thành công và số trang tạm qua [HTTP](../../src/http/connections.ts). |

## Vận hành bản mô phỏng

Mặc định API từ chối mọi origin và worker chỉ phục vụ health check. CONNECTION_ORIGINS là JSON ánh xạ HTTPS origin đã cho phép tới ID instance dự kiến. Để chạy worker thử trên lake_test, đặt P2_SIMULATION riêng cho worker theo [cấu hình fixture](../../src/runtime/simulation.ts). Cần actor với tenantId và actorId đã tồn tại, refs ánh xạ từng origin tới reference giả dạng `vault://<tenant-uuid>/<name>` và signingKey thử riêng dài ít nhất 32 ký tự. Không dùng bí mật thật. Mỗi worker thử phục vụ một tenant.

Đường gọi nội bộ hiện tại dùng bearer và X-Tenant-Id trên API. Đây là tập con thử nghiệm của REST. [OpenAPI](../contracts/openapi.json) vẫn là đích cho P6. Lịch dùng interval_ms từ 60.000 đến 86.400.000 và filterId là tên bộ lọc đã được duyệt.

1. POST /connections với ConnectionInput. POST /connections/{id}/test rồi POST /connections/{id}/discover, mỗi lần chờ GET /operations/{id} hoàn tất. GET /discoveries/{id} chỉ trả metadata được phép.
2. POST /sources/preview với connection_id, discovery_id, selection và interval_ms. POST /sources với cùng dữ liệu và fingerprint, workspace_id, name. Thay đổi phạm vi cần xem trước và duyệt lại.
3. POST /sources/{id}/refresh với workspace_id, access_domain_id và external_id tùy chọn. POST /sources/{id}/sync yêu cầu quét toàn bộ. GET /sources/{id}/status trả trạng thái stream gần nhất. Dùng source_id làm ID thao tác cho POST /operations/{id}/cancel hoặc /retry.
4. PATCH /connections/{id} nhận secret_ref mới. POST /connections/{id}/pause tạm dừng. DELETE gỡ liên kết bằng trạng thái removed và giữ lịch sử. Kiểm tra, khám phá và duyệt lại sau khi đổi credential.
5. Worker thử nhận POST /connections/{id}/events, tối đa 8192 byte. Thân JSON gồm source, partition và event. X-Timestamp là mili giây Unix trong cửa sổ 5 phút. X-Signature là HMAC-SHA256 dạng hex của ID connection, dấu chấm, timestamp, dấu chấm và byte thân gốc. Khóa theo connection do fixture dẫn xuất bằng HMAC-SHA256 từ signingKey và ID connection. Chỉ xác nhận sau commit.

## Ngân sách và giới hạn

Mỗi lượt mặc định giữ 100 request, 10 MiB và 60 giây. Cửa sổ một giờ cho một connection có 1 worker, 1000 request, 100 MiB và 600 giây. Tenant có 4 worker, 5000 request, 500 MiB và 3000 giây. Tối đa 120 refresh mỗi actor mỗi phút. Worker mất lease hoặc bị hủy chịu toàn bộ phần đã giữ. Lỗi tạm thời thử lại tối đa ba lần, có jitter và tôn trọng Retry-After. Lượt bị gián đoạn chạy lại partition từ checkpoint đã commit. Các phần đã commit độc lập vẫn được giữ.

Bộ ghi thử lưu manifest hash trong JSONB và giữ trang trong bộ nhớ trong giới hạn job. Số byte đo trên phản hồi adapter đã tuần tự hóa. P3 cần giới hạn byte ngay trên transport, kiểm chứng DNS, egress và redirect, tích hợp vault, ServiceNow, ACL thật và publication nguyên tử. Các bài thử chưa đo tải sản xuất. Đường ghi từng record P1.5 vẫn cần tối ưu theo lô khi tích hợp P3.

## Bằng chứng

Vitest tạo artifacts/p2/results.json và artifacts/p2/sync.json với field được chọn, dự toán, mốc thời gian qua hai lượt, coverage, generation và mức dùng trên fixture. Không lưu cursor thô, credential, mã kết nối thật hoặc nội dung. Báo cáo phụ thuộc lần chạy gần nhất. Kiểm tra kết quả runtime và CI trước khi duyệt G2.

Ngày 18/12/2026, Node 24.19.0 và PostgreSQL 17.12 đã chạy 10 migration hai lần, kiểm tra runtime và 125/125 bài Vitest, trong đó 12 bài P2. PGlite qua 124/124 bài. Bài đếm advisory lock của P1.5 chỉ chạy trên PostgreSQL độc lập. Typecheck, Graph Explorer, tài liệu và contract Python đều qua. Đây là kết quả kỹ thuật trên dữ liệu giả, chưa có xác nhận của chủ nguồn.
