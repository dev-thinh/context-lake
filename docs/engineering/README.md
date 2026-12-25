# Sổ tay kỹ thuật và bàn giao

[Chỉ mục](../README.md) · [Cấu hình mẫu](../../.env.example) · [Lệnh pnpm](../../package.json) · [Ma trận nghiệm thu](testing.md)

- **Hệ thống** · [Kiến trúc](architecture.md) · [Schema và RLS](data-model.md) · [Migration SQL](../../db/migrations)
- **Dữ liệu** · [Đồng bộ](ingestion.md) · [Chia đoạn và E5](processing.md) · [Graph và reindex](graph.md) · [Retrieval](retrieval.md)
- **Vận hành** · [Bảo mật](security.md) · [Hạn mức](cost.md) · [Đo hiệu năng](benchmark.md) · [Phát hành](operations.md)

## Nhận bàn giao

1. Chọn [Native](../guides/native.md) cho devbox Linux hoặc [Docker cá nhân](../guides/docker.md) cho máy có Docker Compose. Xác định thư mục dữ liệu, phiên bản schema và bản sao lưu trước khi khởi động trên dữ liệu cũ. Hai chế độ lưu dữ liệu riêng. [Trình xem ngoại tuyến](../guides/content-graph.md) hoạt động độc lập.
2. Kiểm tra [schema](data-model.md) và phiên bản extractor. Bản mã này có 54 migration đến 090. [Đọc chính sách mới](security.md#đọc-chung-trong-tenant) trước khi nâng cấp vì phạm vi đọc mở rộng cho cả nguồn đã xuất bản. Khi khởi động mới, [local.ts](../../scripts/local.ts) chạy migration trước khi phục vụ. Chạy lại lệnh khởi động khi tiến trình Native vẫn đang chạy có thể dùng lại tiến trình cũ. Đợi job kết thúc trước khi dừng và khởi động lại. Không sửa lịch sử migration đã áp dụng.
3. Kiểm tra `/live`, `/ready`, đăng nhập rồi xem nguồn, coverage và revision. Với nguồn có sẵn, đối chiếu một rule đã biết và bằng chứng trên cùng snapshot qua [UI](../guides/graph-ai.md) và [Copilot](../guides/copilot-graph.md). Kiểm tra cả trường hợp bị từ chối quyền. Xác minh riêng việc [dựng lại chỉ mục](graph.md) khi đổi extractor.
4. Ghi lại commit, phiên bản DB, model, ca đã chạy, ca bỏ qua và lỗi còn mở. Nếu bàn giao qua Git, kiểm tra `git status --short` và bảo đảm có đủ [native.sh](../../scripts/native.sh), [native-host.sh](../../scripts/native-host.sh), [native-proxy.ts](../../scripts/native-proxy.ts) và [native-ai.sh](../../scripts/native-ai.sh). Không gửi kèm .env, .itsm, token, bản sao DB hay thông tin đăng nhập.

## Bản đồ mã nguồn

| Phần | Điểm vào và hành vi |
|---|---|
| Runtime | Node.js 24.19.0, pnpm 10.33.4, TypeScript strict ESM, kiểm tra kiểu với noEmit. [Server](../../src/runtime/server.ts) dùng node:http. [API](../../src/runtime/api.ts) và [Worker](../../src/runtime/worker.ts) có thể chạy riêng. Bản cá nhân khởi động cả hai bằng local.ts. |
| Dữ liệu | PostgreSQL 17, vector, FTS, RLS. [Docker](../../compose.local.yaml) và CI dùng pgvector 0.8.1. Kiểm tra phiên bản extension riêng trên Native. [Storage](../../src/storage) có đường lưu file và S3. |
| Nhập và xuất bản | [Kết nối](../../src/connections), [adapter](../../src/connectors), [tài liệu](../../src/documents), [sync](../../src/sync), [publish](../../src/publish) và [hàng đợi](../../src/jobs). File cá nhân và đồng bộ nguồn có vòng đời riêng. |
| Phân quyền | [Danh tính](../../src/auth), [quản trị](../../src/admin), [nguồn](../../src/sources), [tài nguyên](../../src/resources), [quyền DB](../../src/db), [bí mật](../../src/security), [cá nhân](../../src/personal) và [usage](../../src/usage). |
| Đọc | [Snapshot](../../src/context), [retrieval](../../src/retrieval/service.ts), [graph structure-v6](../../src/graph/structure.ts), [chunking](../../src/chunking), [E5 ONNX](../../src/enrichment/e5.ts) 384 chiều. [Hỏi đáp](../../src/http/localAnswer.ts) tùy chọn dùng llama.cpp hoặc Ollama. |
| Client | [Web](../../apps/web) và [Explorer](../../explorer) dùng JavaScript và CSS riêng. [HTTP](../../src/http) phục vụ REST và MCP. [Copilot](../../src/mcp/copilot.ts) có danh mục tool riêng. [Telemetry](../../src/telemetry) cần được đối chiếu với yêu cầu giám sát khi triển khai. |

## Cấu hình theo tiến trình

- Các lệnh cá nhân có hướng dẫn riêng ở bước 1. Compose lấy biến từ .env và chỉ truyền vào container các biến đã khai báo. Khi chạy trực tiếp, truyền biến vào môi trường của đúng tiến trình. Các script Node không tự động nạp mọi giá trị trong .env.
- Trên DB biệt lập, dùng `DATABASE_MIGRATION_URL` với `pnpm db:init`. [Bootstrap](../../scripts/bootstrap.ts) đọc token và request từ stdin, dùng `BOOTSTRAP_DATABASE_URL` và cấu hình OIDC. Tách quyền triển khai khỏi login runtime.
- `pnpm api` dùng `API_DATABASE_URL` với role lake_control, mặc định 127.0.0.1 cổng 8080. `pnpm worker` dùng `WORKER_DATABASE_URL` với lake_worker, loopback cổng 8081. Cả hai cần OBJECT_ROOT và OIDC_ISSUER, OIDC_AUDIENCE, OIDC_PUBLIC_KEY. Chọn khóa công khai RSA từ 2048 bit vì [authenticate](../../src/auth/authenticate.ts) kiểm tra độ dài khi nhận token. [trust](../../src/runtime/config.ts) chỉ kiểm tra loại khóa khi khởi động.
- Worker nhận DOCUMENT_ACTOR hoặc danh sách DOCUMENT_ACTORS cho tài liệu, SERVICENOW_MANIFEST cho nguồn quản lý. Kiểm tra khả năng truy cập cùng kho file và quarantine nếu tách tiến trình. Đọc [phạm vi connector](../contracts/connectors/servicenow.md) trước khi dùng thông tin thật.

## Kiểm thử

Từ thư mục gốc, chuẩn bị Python 3.10+ với jsonschema từ 4.18 đến dưới 5 cho kiểm tra hợp đồng. Dùng Node và pnpm theo package.json.

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm regression
```

Regression chạy Graph, liên kết và ví dụ Markdown, DOM Explorer rồi hợp đồng Python. Để chạy tích hợp, dùng PostgreSQL thử riêng tên lake_test, đặt DATABASE_MIGRATION_URL và TEST_DATABASE_URL cho DB này. Không dùng DB cá nhân.

```sh
pnpm db:init
pnpm db:init
node scripts/model.ts
pnpm verify:runtime
pnpm exec vitest run tests/p0 tests/p1 tests/p2 tests/p3 tests/p4 tests/p5 tests/p6 tests/p7 tests/local-answer.test.ts
```

[Model](../../scripts/model.ts) tải E5 nếu thiếu hoặc sai digest. [verify-linux.sh](../../scripts/verify-linux.sh) chuẩn bị E5 và chạy danh sách trên nhưng bỏ qua regression. [CI](../../.github/workflows/ci.yml) chạy regression và P0–P7, bỏ sót local-answer và có thể bỏ qua [E5 batch](../../tests/p5/e5-batch.test.ts) trên máy chưa có model. Kiểm tra số ca bị bỏ qua. [Tokenizer](../../src/chunking/tokenizer.ts) có nhánh đếm theo khoảng trắng khi chạy Vitest. Khi đo ngân sách thật, đối chiếu bằng tokenizer E5 ngoài Vitest. Chạy `pnpm e2e` riêng với Docker và Chromium của Playwright theo [P6](../guides/docker.md).

## Các giới hạn cần xử lý trước khi mở rộng

| Ưu tiên | Hiện trạng và việc cần xác minh |
|---|---|
| Hợp đồng | Xem [bảng khác biệt API](../contracts/api.md). Chưa đưa webhook vào tích hợp thực. Xác minh phạm vi refresh, header xác thực và phân trang trên nhiều tiến trình. |
| Quyền | [ready](../../src/runtime/config.ts) kiểm tra 30 bảng trên đường gọi API, MCP và mỗi vòng Worker. Kiểm kê toàn schema riêng. [Worker transaction](../../src/runtime/dispatch.ts) bỏ thiết lập strict khi PGDATABASE=lake_test. Kiểm tra biến thực tế khi triển khai. P2_SIMULATION có kiểm tra tên DB trong URL của Worker. |
| Tài nguyên | [Hỏi đáp](../../src/http/v1.ts) giữ client DB khi chờ model. [Upload](../../src/documents/upload.ts) và [S3](../../src/storage/s3.ts) có I/O trong giao dịch. Thử tải chậm, rollback và đối soát object khi lỗi. [GC](../../src/storage/collect.ts) có phạm vi giới hạn. |
| Vận hành | Server có xử lý sự kiện close. Hai entrypoint riêng chưa đăng ký SIGTERM/SIGINT để thoát có kiểm soát. Kiểm tra thời hạn đọc, giới hạn lưu lượng và khả năng khôi phục theo [kế hoạch vận hành](operations.md). |
| Công cụ | [ITSM CLI](../../scripts/itsm.ts) và local.ts dùng khóa khác nhau. Tránh ghi đồng thời. [Reindex](../../scripts/reindex-rules.ts) và [benchmark Copilot](../../scripts/benchmark-graph.ts) mặc định theo Docker. Kiểm tra đường dẫn, cổng và danh tính trước khi chạy. Xem [benchmark truy vấn](benchmark.md) cho phép đo trên DB cách ly. |

Các giới hạn trên được xác định khi đọc mã. Chỉ kết luận về mức độ ảnh hưởng sau khi đo trên cấu hình đích. Xem [kế hoạch nghiệm thu](../archive/phases/README.md) để tách kết quả test tự động khỏi quyết định phát hành.
