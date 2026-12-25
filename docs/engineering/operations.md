# Triển khai và vận hành

[Bộ tài liệu](../README.md) · [Kiến trúc](architecture.md) · [API](../contracts/api.md) · [Kiểm thử](testing.md) · [Các giai đoạn](../archive/phases/README.md)

Đây là quy trình đích cho một hệ thống dựng mới. Tên số đo bên dưới mô tả ý nghĩa cần thu thập. Chỉ sử dụng lệnh triển khai, phiên bản hạ tầng và mã bản dựng đã được kiểm chứng trong môi trường tương ứng. Chưa có kết quả đo hay cam kết SLA.

## Dựng môi trường và phát hành

1. **Chuẩn bị.** Chỉ định người trực dịch vụ, DBA, chủ nguồn và người phụ trách an toàn dữ liệu. Tách môi trường, tài khoản, kho secret, khóa mã hóa và mạng. Đặt giới hạn egress, dung lượng, kết nối DB và thời gian chờ. Ghi lại vùng lưu dữ liệu, lịch xóa, mốc khôi phục cần đạt và ngân sách được duyệt.
2. **Dựng lưu trữ.** Tạo PostgreSQL có pgvector, kho object riêng có phiên bản, sao lưu độc lập, lưu WAL liên tục và sổ xóa/thu hồi nằm ngoài phạm vi khôi phục của DB chính. Chạy thay đổi schema bằng vai trò triển khai một lần. Dùng chính vai trò API và worker kiểm tra RLS khi thiếu ngữ cảnh, sai tenant và đúng quyền.
3. **Cấu hình ứng dụng.** Từ cùng bản dựng TypeScript, chạy API và các nhóm worker đồng bộ, xử lý file, enrichment với giới hạn riêng. Gán danh tính theo nhiệm vụ. Chừa kết nối DB cho quản trị và xử lý thu hồi. Bật thu thập số đo, audit và cảnh báo trước khi nhận dữ liệu. Để kết nối ngoài và model tắt cho tới khi có phê duyệt.
4. **Kiểm tra sức khỏe.** Phép kiểm tra tiến trình chỉ xác nhận vòng lặp còn hoạt động. Chỉ cho nhận lưu lượng khi đọc được schema tương thích, quyền và con trỏ phiên bản nhất quán. Kiểm tra riêng kho file đối với upload, heartbeat và khả năng nhận lease của từng nhóm worker. Một model ngừng hoạt động chỉ làm giảm tính năng liên quan.
5. **Kiểm tra nhanh.** Dùng tenant giả thử tải file riêng, tìm, cập nhật và xóa. Đăng ký hai nguồn ServiceNow thử nghiệm chỉ đọc theo miền quyền đã duyệt, kiểm tra baseline, coverage và mốc quét. Dùng hai danh tính kiểm tra đọc sau publish khi model tắt, thu hồi khi đã có cache và chống lặp sau khi dừng worker. Không cấp quyền công khai cho nguồn chưa chứng minh ACL.
6. **Phát hành tăng dần.** Ghi mã bản dựng, schema, phiên bản job, chính sách, cờ tính năng và người duyệt. Mở cho tenant thử, sau đó một nhóm pilot rồi từng nhóm lớn hơn. Mỗi bước phải qua ít nhất một chu kỳ đồng bộ, một chu kỳ đối soát và kiểm tra cảnh báo. Đối chiếu lỗi, độ trễ, chất lượng và chi phí với nhóm đối chứng trước khi mở tiếp.

**Quay lui.** Dừng mở rộng khi có dấu hiệu lộ dữ liệu, đọc cũ, mất việc, chênh lệch chi phí hoặc vượt ngưỡng đã duyệt. Tắt tính năng liên quan, dừng nhận loại job mới, để job an toàn hoàn tất hoặc thu hồi lease bằng thế hệ mới. Chuyển về bản ứng dụng đã kiểm chứng tương thích schema và payload hiện có. Tách thay đổi schema thành bước bổ sung, chuyển đường đọc/ghi, rồi dọn sau thời hạn quay lui. Nếu bản cũ không hiểu dữ liệu mới, cô lập đường lỗi và phát hành bản sửa tiến tới. Không giảm revision, phục hồi grant cũ hoặc xóa hàng đợi để quay lui. Chạy lại kiểm tra nhanh và đối chiếu mọi operation đã nhận.

## Bảng theo dõi và điều kiện báo động

Các ngưỡng thời gian là **giả thuyết pilot** để hiệu chỉnh bằng [phép đo có thể lặp lại](testing.md). Tính p95 trên các mẫu thành công, công bố kèm tổng mẫu, lỗi, timeout và khoảng quan sát. Không gộp truy vấn tra cứu với truy vấn cần gọi nguồn ngoài.

| Tín hiệu | Cách đo và ngưỡng ban đầu | Phản ứng |
|---|---|---|
| Cách ly và tính nhất quán | Bất kỳ lần đọc trái quyền, đọc phiên bản hiện hành thấp hơn mốc đã xác nhận trong cùng epoch hoặc phục hồi tài liệu đã xóa | Báo trực ngay, chặn đường bị ảnh hưởng, dừng phát hành |
| Publish từ sự kiện | Từ nhận bền vững đến commit nhìn thấy được. Thử p95 dưới 10 giây cho thay đổi nhỏ một đối tượng, báo riêng thời gian chờ nguồn | Xem tuổi outbox, chờ lease, giới hạn nguồn và khóa DB |
| Polling và coverage | Tuổi lần kiểm tra đủ gần nhất theo phân đoạn. Cảnh báo khi quá hai chu kỳ đã cấu hình hoặc coverage giảm | Hiển thị phần thiếu, đối soát, báo chủ nguồn. Mất căn cứ ACL thì chặn ngay |
| Đường đọc | Theo API, chế độ độ mới, kích cỡ kết quả. Thử p95 dưới 1 giây cho tìm kiếm nội bộ 20 kết quả khi không gọi nguồn. Theo dõi thêm p99, tỷ lệ lỗi và hủy | So sánh với bản trước, xem kế hoạch truy vấn và giới hạn fan-out |
| Worker và DB | Tuổi việc sẵn sàng lâu nhất, số lần nhận lại, heartbeat, lease hết hạn, việc bị cách ly, đợi kết nối, khóa, WAL, dung lượng, độ trễ replica | Điều tra khi có việc bị cách ly hoặc hai kỳ heartbeat liên tiếp bị lỡ. Giảm xử lý tùy chọn trước |
| Tính phí, xóa và sao lưu | Khoản giữ quá hạn, chênh lệch sổ, tuổi yêu cầu xóa, điểm khôi phục nhất quán gần nhất | Báo chủ trách nhiệm khi chênh lệch khác 0 hoặc vượt lịch đã duyệt. Dừng tính phí chưa rõ |

Chỉ gắn nhãn số đo theo nhóm hữu hạn như môi trường, loại nguồn, loại job, kết quả và mã lỗi. Tra cứu chi tiết bằng request ID, operation ID, epoch, revision và ID lần chạy trong hệ thống hạn chế quyền. Không đưa ID người dùng, URL, nội dung truy vấn hay file vào nhãn. Theo dõi cả tỷ lệ mẫu thiếu để phát hiện hỏng đo đạc.

## Xử lý sự cố

Khi nhận báo động, chỉ định người điều phối, ghi mốc UTC, phạm vi, phiên bản cuối đã xác minh và người phụ trách từng thao tác. Giữ bằng chứng đã lọc ở nơi hạn chế quyền. Cập nhật trạng thái cho người bị ảnh hưởng qua kênh đã duyệt. Mỗi mục dưới đây kết thúc bằng điều kiện mở lại.

### Nghi lộ nội dung hoặc quyền không chắc chắn

1. Chặn đọc, export, graph, cache và tác vụ gửi dữ liệu ra ngoài cho phạm vi liên quan. Nếu chưa khoanh vùng được thì chặn rộng hơn. Thu hồi phiên hoặc khóa bị nghi lộ.
2. Từ audit xác định actor, nguồn, phiên bản quyền, đầu cạnh và bằng chứng có thể đã trả. Đối chiếu ACL với hệ thống sở hữu. Kiểm tra cả dữ liệu dẫn xuất, URL tải và nội dung có thể đã ra khỏi hệ thống.
3. Sửa chính sách, tăng phiên bản quyền, hủy cache, dựng lại phần dẫn xuất có nguy cơ. Chạy ca âm với người bị thu hồi và ca dương với người còn quyền trên từng giao diện. Người phụ trách bảo mật xác nhận phạm vi, xử lý thông báo theo quy trình tổ chức rồi mới mở lại.

### B đọc dữ liệu cũ sau khi A nhận xác nhận

1. Kiểm tra cùng tenant, source, epoch, selector và kiểu đọc. Tách phiên bản ghim hoặc trang tiếp của snapshot cũ khỏi lần đọc mới theo đầu nguồn. Đối chiếu operation và con trỏ trên primary.
2. Bỏ qua cache và replica của phạm vi lỗi. Nếu primary đúng, chuyển đọc sang primary đến khi replica bắt kịp và chứng minh cache dùng đúng khóa. Nếu primary thiếu dữ liệu, dừng xác nhận mới, so manifest, FTS, cạnh xác định, tombstone và outbox của cùng giao dịch.
3. Đọc lại nguồn hoặc bản gốc đã xác minh và xuất bản bản sửa theo thứ tự tăng. Không ghi đè bằng sự kiện cũ. Dùng phiên mới của B tìm, mở chi tiết và duyệt cạnh khi model tắt. Mở lại sau khi cả ba cùng đúng mốc.

### Mất đồng bộ, hàng đợi tồn hoặc model lỗi

- **Nguồn trả lỗi.** Với 401/403, cô lập miền quyền, kiểm tra secret và ACL trước khi chạy lại. Với 429, tôn trọng thời gian chờ, giảm số luồng và thêm khoảng nghỉ ngẫu nhiên. Lỗi tạm thời thử lại có giới hạn. Không tăng mốc hoàn thành hoặc suy ra xóa từ trang thiếu, 404 đơn lẻ hay lần quét dở. Đối soát đến khi đủ manifest với cùng selector và quyền.
- **Worker chết.** So ID sự kiện, outbox, khóa chống lặp, thế hệ lease, cursor và số lượt refresh đã nhận/đã xử lý. Thu hồi quyền ghi của worker cũ trước khi nhận lại. Phát lại đúng việc còn thiếu với khóa cũ, không xóa hàng loạt. Với lỗi lặp, cách ly payload và sửa nguyên nhân trước khi thử một mẫu. Xác nhận backlog giảm và không bỏ thay đổi đến giữa lúc chạy.
- **Model lỗi hoặc chi phí tăng.** Tắt nhận việc tùy chọn, giữ FTS và cạnh xác định. Kiểm tra [sổ và khoản giữ](cost.md) trước khi phát lại. Khi phục hồi, chỉ nhận đầu vào còn hiệu lực, tăng dần tốc độ và kiểm tra chi phí thực. Đổi model bằng index song song, đánh giá riêng từng phiên bản rồi chuyển con trỏ. Giữ index trước trong khoảng quay lui đã duyệt.

## Sao lưu và diễn tập phục hồi

Đặt mục tiêu thử **RPO tối đa 15 phút, RTO tối đa 4 giờ** cho phạm vi dữ liệu pilot đã đo. RPO tính từ thời điểm sự cố đến mốc nhất quán phục hồi được gần nhất. RTO tính từ lúc gián đoạn đến khi phục vụ an toàn các luồng cốt lõi. Chưa coi các số này là bảo đảm. Kiểm tra mỗi ngày khả năng đọc bản sao, khoảng trống WAL, phiên bản object và quyền dùng khóa giải mã. Diễn tập trước pilot, sau thay đổi lưu trữ lớn và ít nhất mỗi quý khi vận hành.

1. **Khoanh vùng.** Dừng writer, ngắt lịch, webhook, worker và egress. Lưu sổ thu hồi, xóa, thanh toán và các operation đã xác nhận sau điểm dự kiến phục hồi ở nguồn độc lập. Chọn mốc có cả DB, manifest và phiên bản object còn đọc được.
2. **Dựng bản cô lập.** Phục hồi DB đến mốc đã chọn, gắn đúng phiên bản object theo manifest và kiểm tra checksum. Không dùng object mới nhất cùng tên. Nếu thiếu bằng chứng, giữ tài liệu liên quan ở trạng thái không thể đọc. Không cho bản khôi phục gửi sự kiện hay gọi dịch vụ có phí.
3. **Chống hồi sinh.** Đổi thế hệ worker, vô hiệu phiên, cursor và cache cũ. Đối soát danh tính và ACL với nguồn hiện hành. Phát lại mọi thu hồi và xóa sau mốc phục hồi trước khi dựng index. Nếu sổ độc lập có khoảng trống, khóa phạm vi đó cho tới khi xác minh đầy đủ.
4. **Khớp phiên bản.** So mốc đã xác nhận bên ngoài với bản phục hồi. Bù thay đổi từ dữ liệu bền vững hoặc đối soát nguồn. Chặn đọc hiện hành nếu chưa khôi phục được mốc đã hứa. Khi phải dựng baseline mới, đổi epoch và báo rõ snapshot cũ không khả dụng. Báo riêng file chỉ có trong lake bị mất, không giả định có thể tải lại từ nguồn.
5. **Khôi phục việc.** Kiểm tra manifest, tham chiếu blob, tombstone, FTS và cạnh xác định. Đối soát khoản tính phí chưa rõ rồi mới phát lại outbox theo khóa logic. Dựng vector còn thiếu sau cùng. Xác minh nguồn ghi cũ đã bị cô lập để tránh hai bên cùng xuất bản.
6. **Mở lại.** Chạy bộ thử Payments với dữ liệu đã xóa và thu hồi sau mốc backup. Kiểm tra đọc đúng, từ chối đúng, không có nợ trùng. Mở đọc từng phạm vi an toàn, rồi mở ghi, sync và cuối cùng là enrichment. Ghi RPO/RTO thực, dữ liệu chưa khôi phục, sai lệch và người duyệt. Nếu không đạt, giữ phạm vi lỗi đóng và diễn tập lại sau khi sửa.
