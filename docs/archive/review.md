# Rà soát trước khi xây sản phẩm

[Chỉ mục](../README.md) · 18/12/2026 · Quyết định cho thiết kế mới

## Kết luận

Rủi ro chính của sản phẩm là cung cấp bằng chứng sai người, sai phiên bản hoặc thiếu mà người đọc tưởng đã đủ. Chất lượng semantic search chỉ đáng tối ưu sau khi hệ thống trả lời được ai có thể xem dữ liệu nào, nó đến từ đâu và đã được quan sát khi nào.

Bài đánh giá này dùng tình huống phản ví dụ trên thiết kế. Chưa có kết quả đo hiệu năng hoặc kiểm thử production. Các quyết định dưới đây là đầu vào cho đặc tả và kế hoạch.

## Những điểm phải sửa trước pilot

| Mức | Phản ví dụ | Quyết định và cách chứng minh |
|---|---|---|
| Chặn phát hành | A và B cài cùng connector bằng hai token. Nếu dùng token làm định danh, có hai bản dữ liệu. Nếu chỉ dùng URL, B có thể đọc phần riêng của A | Định danh source theo tập dữ liệu và miền quyền. Tách connection. Thử hai credential cùng kho, khác quyền, sau đó thu hồi một credential |
| Chặn phát hành | Cả hai node công khai, quan hệ giữa chúng chỉ xuất hiện trong ticket riêng | Quyền trên cạnh là giao của quyền hai đầu và bằng chứng cần thiết. Thử cả số đếm, tìm đường, export và đồ thị thu gọn |
| Chặn phát hành | B lưu URL đã ghim rồi bị thu hồi quyền | Ghim phiên bản dữ liệu, luôn kiểm tra quyền hiện tại. Vô hiệu cache và cursor liên quan. Chặn nếu nguồn quyền động không thể xác minh |
| Chặn phát hành | A sửa hợp đồng API, worker chết sau ghi, vector cũ vẫn được dùng | Publish dữ liệu, FTS, hard edge và outbox trong cùng giao dịch. Kiểm thử dừng worker trước và sau commit, từ chối vector sai phiên bản |
| Chặn phát hành | Quét được một phần danh sách sau khi quyền bị thay đổi | Không suy ra xóa từ trang trống. Cách ly vùng có quyền bất định. Chỉ báo đầy đủ theo phạm vi thực sự đã xác minh |
| Chặn phát hành | 50 upload cùng lúc đều đọc thấy còn quota | Giữ trước chi phí nguyên tử cho cả tenant và actor. Định danh nghiệp vụ chống tính tiền lại khi job retry |
| Cao | A đổi Git, wiki đang lag. Một số revision chung khiến agent tưởng hai nguồn cùng release | Snapshot chứa từng mốc độc lập. Muốn khẳng định đồng nhất cần release manifest có bằng chứng |
| Cao | Embedding vừa xong giữa trang 1 và 2 làm nhảy thứ hạng | Cố định phiên bản enrichment và bộ xếp hạng trong phiên đọc. Từ chối cursor hết hạn. Đọc mới có thể nhận thứ hạng mới |
| Cao | Tài liệu riêng bị biến thành policy hoặc cạnh nguồn khi người dùng kéo thả | Phân loại lớp hiển thị, ghi chú và cạnh nguồn. Chỉ quy trình phê duyệt có quyền phát hành policy |
| Cao | Người dùng muốn xem toàn bộ graph hàng triệu node | Tải lân cận theo ngân sách. Trả trạng thái cắt bớt, bộ lọc và cách mở rộng. Đánh giá cả bàn phím và màn hình nhỏ |
| Cao | Nguồn hỗ trợ webhook nhưng không đảm bảo giao đủ hoặc đúng thứ tự | Xem event như tín hiệu, đọc lại trạng thái, dùng đối soát định kỳ và chống worker cũ ghi đè |
| Trung bình | Đổi model hoặc parser khiến mọi tenant chịu đợt xử lý lớn | Tách ngân sách thay đổi hệ thống, chạy theo đợt, đo chất lượng và cho phép quay lại phiên bản trước |

## Chốt phạm vi

1. Pilot hai đường nhập khác nhau. File nội bộ được đẩy vào lake và metadata ServiceNow được đọc theo quyền. Kiểm chứng hai nguồn ngoài độc lập bằng DEV và TEST. Git và wiki là bài thử mở rộng về sau.
2. Giữ thao tác nghiệp vụ trên hệ thống ngoài ở pipeline chủ quản. Sản phẩm nhận tín hiệu và xác minh. Chưa trao quyền chạy script, ghi cấu hình hoặc deploy cho agent.
3. Cho ra bản dùng được theo từng mốc. G3 kiểm chứng tài liệu riêng và crawl có phê duyệt, G4 kiểm chứng quan hệ nội dung, G6 kiểm chứng API và giao diện. Không đặt model AI vào đường bắt buộc cho ba mốc này.
4. Chưa cần cluster graph, broker riêng hoặc vector service riêng. Chỉ tách khi có profile truy vấn, hàng đợi hoặc mục tiêu cách ly chứng minh chi phí vận hành bổ sung là hợp lý.

## Khoảng trống đã đưa vào kế hoạch

| Rủi ro nhận diện khi giao agent | Quyết định | Bằng chứng cần có |
|---|---|---|
| Hardcode credential toàn hệ thống hoặc dùng nhầm OAuth password grant | [Hồ sơ ServiceNow](../contracts/connectors/servicenow.md) và vault theo connection | Hai token riêng, đổi token khi job đang chạy, không lẫn dữ liệu |
| Snapshot rỗng mâu thuẫn ràng buộc dữ liệu | Chấp nhận 0 dòng con khi không có nguồn | DG0 qua API, DB và UI |
| Agent tự chọn stack, cách tạo admin, định dạng sự kiện | [Nền tảng](../engineering/README.md), [hợp đồng REST](../contracts/openapi.json), [schema job](../contracts/jobs.schema.json) | Khởi tạo sạch hai lần, thử yêu cầu hợp lệ và sai quyền |
| Nhầm cây Markdown với đồ thị đã làm giàu | [Graph](../engineering/graph.md) và [xử lý](../engineering/processing.md) tách bằng chứng, chunk và vector | Mở graph trước khi model trả lời và kiểm tra lại khi version đổi |
| Không có ai sở hữu thao tác vận hành từ UI | [Màn hình và quyền](product.md) gắn với FR18 | Từ trang trống tới baseline và phục hồi lỗi trong môi trường thử |

## Điều cần xác nhận qua pilot

| Giả thuyết | Phép thử | Hành động nếu sai |
|---|---|---|
| Dev cần tìm bằng chứng giữa các nguồn thường xuyên | Quan sát người dùng tự xử lý câu hỏi “thay field này ảnh hưởng gì?” và ghi nguồn họ phải mở ngoài sản phẩm | Ưu tiên cải thiện connector và coverage trước khi thêm loại cạnh |
| Tích hợp quyền nguồn đủ chi tiết | Đối chiếu kết quả cùng danh tính trên nguồn và lake, kể cả trường riêng | Thu hẹp tập ingest hoặc xác minh tại nguồn. Dừng pilot trên nguồn đó nếu có đọc vượt quyền |
| Vector cải thiện truy vấn tiếng Việt và tiếng Anh | Đánh giá mù cùng corpus với exact + FTS, thêm vector, rồi thêm graph | Tắt bước không tăng chất lượng tương xứng với chi phí |
| Mọi nhóm chấp nhận mục tiêu độ mới giống nhau | Đo phân bố độ trễ theo nguồn và tần suất yêu cầu xác minh | Đặt mức theo tác vụ, ngân sách và khả năng từng connector |

Quyết định triển khai cụ thể nằm trong [kiến trúc](../engineering/architecture.md). Dùng [ma trận nghiệm thu](../engineering/testing.md) và [các cổng phát hành](phases/README.md) để chuyển từng giả thuyết thành kết quả có bằng chứng.
