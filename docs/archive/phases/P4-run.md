# P4 · Dựng và truy vấn đồ thị

[Tiêu chí G4](P4.md) · [Nhập dữ liệu](P3-run.md) · [Thiết kế đồ thị](../../engineering/graph.md)

## Chạy

Dùng Node 24.19.0, pnpm 10.33.4 và PostgreSQL 17 theo [P1](P1-run.md). Cài bằng `pnpm install --frozen-lockfile`, chạy `pnpm db:init` trước khi khởi động lại API và worker. Các migration 040–044 tạo chỉ mục có RLS, hàm đọc, phân giải kế thừa và lưu tập trường mã được phép phân tích. Khi quyền đổi ở một trường mã, worker xét lại bằng chứng dù phiên bản nội dung giữ nguyên. Worker ghi cấu trúc và bằng chứng trong giao dịch publish. Chỉ tài nguyên đã publish mới có thể xuất hiện.

Lệnh đọc dùng cấu hình của API, gồm API_DATABASE_URL, OBJECT_ROOT, OIDC_ISSUER, OIDC_AUDIENCE và OIDC_PUBLIC_KEY. Cấp thêm TOKEN là bearer token không có tiền tố và TENANT là UUID tenant. Truyền qua môi trường của tiến trình. Lệnh xác minh token, membership và quyền trước khi đọc. Không lưu kết quả vào log dùng chung.

```sh
pnpm graph snapshot "$WORKSPACE"
pnpm graph expand "$WORKSPACE" "$NODE"
pnpm graph path "$WORKSPACE" "$START" "$END"
pnpm graph impact "$WORKSPACE" "$FIELD"
pnpm graph snapshot "$DOCUMENT_ID" --personal
```

Lấy ID từ `nodes` trong snapshot. `--personal` cho phép thêm các file thuộc chính người đọc trên tenant, kể cả khi các file có workspace cá nhân khác nhau. Để theo liên kết từ file tới ServiceNow, truyền workspace có grant metadata và bật `--personal`. Impact chỉ đi ngược cạnh phụ thuộc chung, bỏ qua file cá nhân và gợi ý. CLI là công cụ nội bộ. Graph Explorer trên trình duyệt vẫn dùng dữ liệu cục bộ.

Với nguồn đã publish trước P4, chạy lệnh sau bằng môi trường của worker gồm WORKER_DATABASE_URL, DOCUMENT_ACTOR và OBJECT_ROOT. Cần cấu hình S3 nếu đã lưu object ở đó. Dùng đúng source, epoch và revision hiện hành lấy từ lake.heads. Lệnh khóa nguồn, dựng lại từ phiên bản hiện hành và blob đã đối chiếu SHA-256, rồi commit trong một giao dịch. Revision cũ, blob lỗi hoặc gián đoạn sẽ không thay kết quả đang dùng. File Markdown nhập trước P4 chưa có khai báo link cần được nhập lại để parser nhận dạng link mới.

```sh
pnpm graph rebuild "$SOURCE" "$EPOCH" "$REVISION"
```

## Liên kết và phân quyền

- File Markdown hỗ trợ link nội bộ dạng `[hướng dẫn](../../phases/guide.md)` giữa các file cùng chủ. Tên file phải khớp duy nhất. Không tải URL, không đi theo đường dẫn thoát thư mục. Bản này chưa phân giải anchor hay cây thư mục. Với JSON, dùng nodes và edges cùng ID theo [quy ước nhập](../../guides/content-graph.md). Các quan hệ JSON do người dùng khai báo bị giới hạn ở references, mentions và related.
- Metadata phân giải trong cùng source và epoch. Liên kết Markdown tới metadata dùng `lake://<source-uuid>/field/incident.priority`, `lake://<source-uuid>/id/sys_dictionary/<sys_id>` hoặc `lake://mapped/table/incident`. Quản trị dữ liệu ghi phê duyệt vào lake.graph_mappings với tenant_id, source_id và epoch của tài liệu, target_source, target_epoch và mã approval. Chỉ áp dụng trong tenant. Xóa mapping sẽ vô hiệu liên kết khi đọc tiếp. Mapping không cấp quyền đọc.
- Worker thấy trạng thái unresolved, ambiguous và resolved qua lake.graph_resolution. Kiểm tra tính duy nhất trước khi xét quyền từng trường. Phía đọc chỉ nhận lý do chung unresolved cho đích không xác minh được. Mỗi lần đọc kiểm tra lại cả hai phiên bản và ACL. Cùng một cạnh có thể có nhiều bằng chứng được phép. Tập kết quả chỉ dùng trong yêu cầu hiện tại.
- Business Rule có trường collection và script cùng được phép mới được phân tích tĩnh. Mẫu hỗ trợ gồm `current.priority = current.impact`, toán tử cập nhật và lời gọi qua `new Service().send()` tới Script Include. Không chạy script. Worker parser giới hạn 256 KiB, 4 giây, heap thế hệ cũ 128 MiB và độ sâu 128. Trường động, lỗi cú pháp hoặc binding không chắc chắn tạo thông tin thiếu bằng chứng. Có thể bỏ qua cả script khi phát hiện che khuất tên. Với trường cục bộ chưa tìm thấy, graph lần theo tối đa 16 cạnh extends, ưu tiên khai báo gần nhất. Mỗi bước phải có bằng chứng đọc được. Nếu khai báo gần nhất bị ẩn hoặc trùng, graph không chọn khai báo xa hơn. Chưa lần theo chuỗi reference động.
- Điểm tin cậy 1 xác nhận mẫu tĩnh. Kết quả không chứng minh rule đã chạy. Dùng `gaps` và `limited` khi đọc snapshot. Duyệt mặc định tối đa 4 bước, 500 ứng viên và 100 ms sau khi có snapshot. Trạng thái limit, incomplete và not_found có nghĩa khác nhau. Snapshot vượt 20.000 dòng trả limited. Chưa đo tải đồ thị lớn hoặc cung cấp snapshot lịch sử cho API.

## Kiểm tra ITSM DEV cục bộ

Dùng cụm PostgreSQL riêng của chế độ DEV, với các công cụ PostgreSQL 17 trong PATH. Khi đã có dữ liệu trong `.itsm/`, chạy lần lượt các lệnh sau để kiểm tra trạng thái, dựng lại chỉ mục và xuất bản chụp.

```sh
pnpm itsm:db
pnpm itsm status
pnpm itsm rebuild
pnpm itsm graph
```

Mở `.local-graphs/ITSM-DEV.html` để dùng cùng giao diện Graph Explorer như `.local-graphs/DEV.html`. Bản chụp mở toàn cảnh, không phân trang. Các trường nằm quanh bảng khai báo. Mũi tên từ rule tới trường có màu đỏ khi ghi và xanh lục khi đọc. Trường kế thừa vẫn nằm ở bảng cha. Cuộn để phóng to tại con trỏ, kéo nền để di chuyển hoặc chọn tên bảng bên trái để tới cụm đó. Bấm Vừa khung để xem lại toàn cảnh. File tĩnh chứa nhãn nội bộ và không cập nhật khi quyền thay đổi. Không đưa file này hoặc thư mục `.itsm/` vào Git. Dừng cụm bằng `pnpm itsm:db stop`.

Với PDI DEV đã cấu hình theo [P3](P3-run.md), `pnpm itsm check-related` lấy tên gọi tĩnh từ lần đồng bộ hoàn tất và thử đọc một Script Include. Bước này chỉ xác minh có bản ghi mẫu đọc được. Lệnh `pnpm itsm related` mở rộng phạm vi đồng bộ và có thể chuyển epoch. Chỉ dùng khi có phê duyệt cho phạm vi mới. Mỗi lượt quét gộp theo sys_id, từ chối bản ghi trùng khác nội dung và kiểm tra lại bằng lượt đọc độc lập.

## Kiểm chứng

Chạy `pnpm typecheck`, `pnpm regression`, `pnpm exec vitest run tests/p0 tests/p1 tests/p2 tests/p3 tests/p4` và `pnpm verify:runtime` trên lake_test dùng một lần. CI lưu kết quả tại artifacts/p4, gồm ast.json, graph.json và results.json trên dữ liệu giả. Bài runtime kiểm tra CLI với vai trò API và worker riêng. Ngày 18/12/2026, PostgreSQL 17 qua 171 ca P0–P4, gồm 9 ca trong tests/p4. G4 còn chờ đối chiếu độc lập của QA, bảo mật và chủ nguồn. G3 vẫn có các điều kiện riêng trong [hướng dẫn P3](P3-run.md).
