# Đánh giá Graph, truy xuất và trả lời theo nguồn

Đánh giá này ghi nhận bản đến migration 084. Đọc tiếp [đợt 085–089 và structure-v6](graph-analysis-review.md) để xác định nhận xét nào còn áp dụng.

## Phạm vi đã đối chiếu

| Nhận định trong audit | Kết quả kiểm tra và quyết định |
| --- | --- |
| Mọi thao tác đều tải toàn đồ thị về Node.js | Mở rộng một bước đã có truy vấn riêng. Tìm đường, tác động và mở rộng nhiều bước trước đây lấy tối đa 20.001 dòng từ toàn đồ thị. Giờ PostgreSQL chọn nhánh theo hướng, quan hệ và số bước trước khi trả về Node.js. |
| Có thể thay kiểm tra quyền bằng phiên bản cao nhất của ACL | Thay đổi một quyền có phiên bản thấp hơn, quyền hết hạn hoặc thay đổi tập trường có thể không làm tăng giá trị lớn nhất. Giữ xác minh trước truy vấn và trước khi trả dữ liệu. |
| Nên cộng số token của từng phần tử | Token ở ranh giới JSON và độ dài con trỏ thay đổi. Với trang tìm kiếm và danh sách cạnh, thử theo các mốc tăng gấp đôi rồi tìm nhị phân, đo lại toàn bộ phản hồi cuối. |
| Trình duyệt chỉ lấy 10 cạnh mỗi lần | Đã nâng yêu cầu lên 40. Phản hồi vẫn bị giới hạn bởi bằng chứng, số nút và ngân sách 8.000 token. |
| Chat đóng khi xem trích dẫn | Giữ cả hai bảng khi mở trích dẫn. Trên màn hình hẹp, chi tiết và chat chia chiều cao. |
| Hàm esc trong explorer thiếu escape | Bản đang có trong explorer/app.js đã xử lý cả hai dấu nháy, dấu và và dấu ngoặc nhọn HTML. Cần chỉ rõ điểm chèn và ngữ cảnh trước khi kết luận có XSS. |

## Kiểm chứng

- `tests/p6/query.test.ts` thêm 100.000 bản ghi chỉ có ID vào luồng SQL đã lọc quyền của tài liệu riêng. Kiểm tra đường đi qua nút cha, giới hạn một bước và mở rộng hai bước. Đây là kiểm thử tính đúng của phép lọc. Các bản ghi thêm vào không có ACL, chunk hay embedding riêng.
- Cùng bộ kiểm thử đo số lần gọi hàm thử kích thước trang cho mọi ngưỡng từ 0 đến 200 cạnh. Tối đa 15 lần thử, chưa tính kiểm tra nút gốc và phản hồi cuối.
- Đo riêng trên Node 24.19 với 40 cạnh giả dạng `incident → field`, một bằng chứng mỗi cạnh, mảng nút rỗng và ngân sách 8.000 token. Trong 6 lượt, trung vị của bước chọn kích thước trang giảm từ 169 ms (40 lần đếm) xuống 18 ms (5 lần đếm). Cả hai cách đều giữ đủ 40 cạnh. Phép đo không bao gồm PostgreSQL, ký con trỏ, kiểm tra cuối hoặc thời gian mạng.
- `tests/p6/explorer.test.ts` kiểm tra phân làn cho cạnh song song, ngược chiều và vòng tự nối. `tests/e2e/explorer.spec.ts` kiểm tra chat còn hiển thị sau khi mở trích dẫn.
- `tests/local-answer.test.ts` kiểm tra câu phủ định, mã sai và trích đoạn lặp. `scripts/compare-chat.ts` dùng dữ liệu giả, không đo thời gian truy xuất. Bốn lượt Qwen cục bộ mất 1.832, 1.912, 1.599 và 1.602 ms. Ở lượt cuối mô hình chọn nhầm nhóm, bộ xác minh từ chối câu trả lời.

## Các thay đổi sau đánh giá

- **P8, P16** — [Benchmark PostgreSQL](../engineering/benchmark.md) có dữ liệu riêng cho từng tài nguyên, kiểm tra cả đối tượng bị ẩn. Kiểm thử 100.000 ID ở trên vẫn hữu ích để phát hiện lỗi lọc nhánh.
- **P9, P10** — Snapshot chứa thống kê theo nguồn trong phạm vi đọc được. Khi phân giải lại, máy chủ kiểm tra quyền và độ mới rồi đối chiếu người dùng, workspace, nguồn, phiên bản, quyết định truy cập và dấu thay đổi trước khi dùng lại thống kê và mã băm. Mỗi lần tạo snapshot có khóa ký riêng. Graph lưu cặp cạnh nội bộ theo phiên bản. Truy vấn duyệt theo lớp, kiểm tra quyền trên hai đầu và bằng chứng.
- **P11** — Tìm kiếm ưu tiên ID, bí danh và metadata. Truy vấn từ khóa thu hẹp ứng viên trước khi lấy trường được đọc. Khi dùng E5, kết hợp thứ hạng và loại kết quả trùng tài nguyên. Nếu danh sách xếp hạng thay đổi, cần tìm lại từ đầu thay vì tiếp tục bằng con trỏ cũ.
- **P12, P13** — [Quy trình bằng chứng](../contracts/api.md) chọn tối đa bốn đoạn. Chữ ký ràng buộc câu hỏi, snapshot và nội dung các đoạn theo thứ tự. Câu hỏi đếm thuộc mẫu hỗ trợ dùng SQL trực tiếp. Giao diện phải hiện cảnh báo nếu phạm vi chưa đầy đủ.
- **P14** — Graph nhỏ dùng SVG và DOM. Graph lớn dùng WebGL2 hoặc Canvas, giảm nhãn theo mức thu phóng, bỏ qua phần ngoài khung nhìn. Có thể chọn nhiều nút, ẩn, ghim, hoàn tác và làm lại. Mở từ trang nguồn ưu tiên đúng nguồn đã chọn.
- **P15** — Xuất bản theo lô tối đa 128 mục phù hợp, tái sử dụng nội dung khi phát lại, xử lý E5 theo lô nhỏ và tiếp tục sau trang tác vụ đã mất quyền.

## Phạm vi chưa kiểm chứng

1. Đồ thị chứa tài liệu, ánh xạ chéo nguồn hoặc các quan hệ cần phân giải đặc biệt vẫn có thể dùng toàn bộ `context_graph`. Giới hạn 20.000 dòng tính cả cạnh ở biên. BFS phía ứng dụng giới hạn 1.000 nút. Chưa đo FPS với dữ liệu thực.
2. Kết quả tìm từ khóa hiếm không đại diện cho từ khóa phổ biến, nhiều người dùng đồng thời hay độ bao phủ của tìm kiếm vector gần đúng. Chưa đo một triệu nút hoặc đồng bộ trực tiếp với ServiceNow.
3. Trích nguyên văn vẫn có thể bỏ sót điều kiện ở câu khác. Bộ kiểm tra số liệu và phủ định chỉ nhận diện một số mâu thuẫn. Khi cần quyết định quan trọng, mở vị trí trích dẫn để xem văn bản đầy đủ.

## P17 · Áp dụng

Giữ phiên cá nhân đến lần khởi động tiếp theo bằng trình khởi chạy cục bộ. Sao lưu cơ sở dữ liệu trước khi nâng cấp. `scripts/local.ts` chạy migration khi khởi động và tạo khóa đăng nhập mới. Các migration 078–084 bổ sung chỉ mục, dấu thay đổi và bảng cạnh, nhãn. Dự trù dung lượng và thời gian điền dữ liệu cũ. Vai trò migration phải đọc được dữ liệu cũ để điền đầy đủ. Các lệnh bảo trì ghi vào bảng có trigger cần đặt đúng tenant và actor trong giao dịch. Tải lại giao diện đồng bộ với backend và tạo snapshot mới. Nếu cần quay lui, phục hồi bản sao lưu cùng phiên bản ứng dụng tương ứng.
