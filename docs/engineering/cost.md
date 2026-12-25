# Chi phí, hạn mức và đối soát

Việc [đọc chung graph](security.md#đọc-chung-trong-tenant) không thay đổi cách tính hạn mức theo tenant và người dùng.

## Hạn mức hiện có

[Ledger](../../src/usage/ledger.ts) theo dõi tokens, upload_bytes, publish_bytes và session_bytes qua usage_holds và postings. Đồng bộ còn dùng reservations riêng. Chưa thấy vòng Worker tự gọi reconcile cho khoản uncertain. Khi đối soát, kiểm tra cả hai luồng và thử riêng trường hợp parse lỗi hoặc xóa tệp. Không mặc định quota sẽ được hoàn. Các chính sách dưới đây mô tả mục tiêu.

[Bộ tài liệu](../README.md) · [Đặc tả](../archive/specification.md) · [Kiến trúc](architecture.md) · [Quyền dữ liệu](security.md)

Mục tiêu là dự báo chi phí trước khi nhận việc và giải thích được từng khoản sau khi xử lý. Các ví dụ dùng đơn vị tài nguyên giả định. Chưa có bảng giá, định mức thương mại hay kết quả đo tải.

## Ai chịu chi phí?

| Công việc | Nơi ghi nhận | Đơn vị cần đo |
|---|---|---|
| Mở nguồn, đồng bộ và đối soát | Ngân sách nguồn chung của tenant, tách lần nhập đầu khỏi cập nhật định kỳ | Request theo endpoint, byte đọc, CPU, số bản ghi đổi, thời gian giữ dữ liệu |
| Tài liệu được duyệt cho nhóm | Workspace sở hữu bản đã xuất bản | Byte lưu theo thời gian, trang quét, CPU parser, đầu vào model chưa có |
| File, ghi chú, góc nhìn riêng | Chủ sở hữu trong tenant | Byte, số phiên bản, thời gian xử lý, số liên kết và token cá nhân |
| Tìm kiếm, duyệt graph, gọi công cụ | Tenant và actor khởi tạo | Request, thời gian DB, số ứng viên, node, cạnh, byte và token trả về |
| Đổi model, dựng lại index, retry do hạ tầng | Sổ chi phí vận hành riêng | Lượt gọi thực, CPU/GPU, I/O, dung lượng chạy song song và thời gian giữ bản dự phòng |

Một repo dùng chung hai workspace chỉ chạy một lịch đồng bộ khi cùng miền quyền và selector. Mở IDE hoặc refresh trùng không chuyển chi phí cả nguồn cho người mở. Ghi cả chi phí vận hành thực và phần tính vào hạn mức người dùng để nhận biết lỗi khuếch đại chi phí.

## Tính dự toán

Với mỗi đơn vị, **khả dụng = trần kỳ − đã quyết toán − đang giữ**. Áp dụng đồng thời cho hệ thống, tenant, nhóm ngân sách và actor nếu có. Kiểm tra thêm trần từng request, tốc độ theo cửa sổ và số tác vụ đồng thời. Không cộng các đơn vị khác nhau trước khi quy đổi.

Chi phí quy đổi của một kỳ bằng tổng lượng thực đo nhân đơn giá tương ứng. Lưu phiên bản bảng giá, đơn vị tiền, quy tắc làm tròn và mốc hiệu lực. Ví dụ đơn giá trên một triệu token cần chia số token cho một triệu trước khi nhân. Dung lượng GB-tháng tính theo tích phân byte theo thời gian, gồm bản gốc, lịch sử, index và bản dự phòng theo chính sách phân bổ. Theo dõi riêng chi phí cố định của DB, worker và lưu trữ tối thiểu. Nếu thiếu đơn giá thì hiển thị lượng sử dụng, chặn việc ngoài cần dự toán bằng tiền.

**Ví dụ Payments.** Một runbook 100 đoạn, mỗi đầu vào đã chuẩn hóa có 300 token. Cùng miền tái sử dụng, cùng model và chưa có vector thì cần 30.000 token dù 50 người cùng đọc bản nhóm. Sửa đúng ba đầu vào tốn thêm 900 token. Nếu thay heading được chèn vào mọi đoạn, phải đếm lại mọi đầu vào bị ảnh hưởng. Khi tắt embedding, số token embedding bằng 0. Parser, FTS, lưu trữ và truy vấn vẫn tốn tài nguyên.

**Ví dụ lịch đồng bộ.** Mười nguồn hoạt động quét mỗi phút, 90 nguồn còn lại mỗi 15 phút. Với một request mỗi lượt mỗi nguồn, tổng là 960 request/giờ. Nếu quét cả 100 nguồn mỗi phút thì cần 6.000. Nhân thêm số phân đoạn, trang và lượt kiểm tra quyền thực tế, cộng retry và đối soát trước khi chọn lịch. Cập nhật độ trễ dự kiến cho người dùng khi giảm tần suất.

## Giữ trước và hoàn phần dư

1. **Xác định công việc.** Gắn mã chống lặp với tenant, bên chịu phí, thao tác logic, giai đoạn và phiên bản đầu vào. Lưu dấu vân tay yêu cầu. Cùng mã khác nội dung phải báo xung đột. Job retry giữ nguyên mã logic, thêm ID lần chạy để đo chi phí thực.
2. **Kiểm tra nguyên tử.** Khóa các dòng hạn mức theo thứ tự cố định trong PostgreSQL. Chỉ tạo một khoản giữ, tăng tổng đang giữ và phát việc qua outbox khi mọi trần đều đủ trong cùng giao dịch. Không gọi dịch vụ ngoài khi đang giữ khóa DB. Kiểm tra quyền trước khi cho người dùng xem dự toán.
3. **Chia từng bước.** Giữ dung lượng và công trích xuất trước upload. Dừng luồng khi byte vượt mức. Sau khi kiểm tra định dạng, xin riêng ngân sách OCR nếu cần. Đếm token từ đầu vào sạch còn thiếu vector rồi giữ kinh phí model. Nếu cần thêm, tăng khoản giữ nguyên tử trước khi làm tiếp. Chia lô có cận trên khi chưa biết tổng.
4. **Thực hiện.** Worker kiểm tra lease, quyền, trạng thái xóa, phiên bản, hiệu lực khoản giữ và mã chống lặp trước khi gọi. Ghi bền vững ý định cùng mã giao dịch nhà cung cấp. Chỉ tái gửi lời gọi chưa rõ kết quả khi có cơ chế chống tính phí trùng đã xác minh.
5. **Quyết toán một lần.** Trong một giao dịch, ghi sổ lượng được tính, trừ toàn bộ phần đang giữ của bước đó, hoàn phần dư và đóng khoản giữ. Dùng ràng buộc duy nhất để phát lại an toàn. Hủy trước khi chạy thì hoàn toàn bộ. Hủy sau khi phát sinh chi phí thì ghi lượng thực theo chính sách và loại kết quả lỗi thời. Hoàn khoản đã quyết toán bằng bút toán bù có lý do, giữ nguyên lịch sử.
6. **Xử lý mất phản hồi.** Hết lease không chứng minh chưa bị tính phí. Khóa quyền chạy của worker cũ, cách ly giao dịch chưa rõ, tra cứu theo mã nhà cung cấp và đối chiếu hóa đơn. Chỉ giải phóng sau khi xác nhận không phát sinh hoặc đã quyết toán. Báo vận hành nếu quá hạn đối soát. Khoản giữ qua kỳ vẫn thuộc kỳ gốc, không tự tạo thêm hạn mức bằng cách đổi kỳ.

Ví dụ ngân sách ngày 10.000 token đã dùng 8.500. Hai yêu cầu riêng cùng xin 1.000 thì chỉ một được duyệt. Nếu dùng thực 900, sổ sau quyết toán ghi đã dùng 9.400, đang giữ 0, còn 600. Phát lại kết quả không làm đổi ba số này. Nếu nhà cung cấp báo vượt mức đã duyệt, khóa việc tùy chọn và điều tra phần chênh như chi phí vận hành, không tự động ghi nợ vượt trần người dùng.

## Giới hạn tải và giảm chức năng

| Tình huống | Hành vi bắt buộc |
|---|---|
| Nhiều file nhỏ hoặc PDF scan | Giới hạn đồng thời cả số file, trang, dung lượng giải nén, CPU, thời gian và dung lượng lưu. Từ chối phần chưa đủ ngân sách trước khi chạy |
| Graph dày hoặc mở rộng liên tục | Giới hạn fan-out mỗi bước, độ sâu, ứng viên, cạnh, byte và thời gian. Hủy truy vấn cũ khi đổi bộ lọc. Trả trạng thái cắt bớt và cách thu hẹp. Không tự quét toàn nguồn |
| Cạn ngân sách model | Giữ tìm kiếm khóa, FTS và cạnh xác định nếu các hạn mức này còn đủ. Phân biệt bị hoãn vì quota với đang xử lý. Không tự chuyển sang nhà cung cấp khác |
| Nguồn bị giới hạn tốc độ | Áp trần theo kết nối và tenant, gộp refresh cùng mục tiêu, giãn lịch theo phản hồi nguồn. Chỉ báo độ mới đã kiểm chứng |
| Một tenant tạo tải đột biến | Chia hàng đợi theo loại việc và phân bổ công bằng trong mỗi loại. Dành năng lực riêng cho thu hồi, xóa, kiểm tra quyền và xuất bản. Dừng backfill rồi giảm enrichment trước khi giảm tải đọc |

Tái sử dụng vector theo miền dữ liệu được duyệt, dấu vân tay của đầu vào thực, cách chuẩn hóa, model, phiên bản và số chiều. Cô lập riêng từng owner theo mặc định. Chặn job trùng bằng khóa duy nhất. Không trả cache hit, hash hay dự toán có thể dùng để dò file của người khác. Tắt mặc định việc dựng cạnh tương đồng toàn bộ cho dữ liệu cá nhân.

## Kiểm soát mỗi kỳ

Hiển thị theo [hợp đồng API](../contracts/api.md) lượng đã dùng, đang giữ, khả dụng, giới hạn tốc độ, kỳ đặt lại, nguyên nhân và cách xử lý. Ngưỡng cảnh báo thử là 80% tổng đã dùng và đang giữ. Khi chạm trần, từ chối phần vượt và nêu thời điểm thử lại nếu xác định được. Giải phóng dung lượng chỉ khi đã dọn phần lưu thuộc hạn mức tương ứng.

Hằng ngày, đối soát tổng sổ với bộ đếm, job, dung lượng và báo cáo nhà cung cấp theo đơn vị, kỳ và bên chịu phí. Kiểm tra khoản giữ quá hạn, số âm, việc trùng, hóa đơn chưa khớp và tỷ lệ retry. Chênh lệch chưa giải thích được phải có người xử lý và tạm dừng đường tính phí liên quan theo [quy trình vận hành](operations.md). So sánh chi phí trên mỗi 1.000 lần đọc thành công, mỗi nguồn hoạt động và mỗi tài liệu thay đổi cùng [kết quả chất lượng](testing.md) trước khi bật tính năng tùy chọn.

## Lưu trữ trước P2

Đo riêng byte logic theo field và byte vật lý sau tái sử dụng. Tính cả ACL, index và WAL. P2 phải kiểm tra ngân sách trước khi lấy payload, kể cả khi dự kiến trùng. Xem [phạm vi P1.5](../archive/phases/P1.5.md).
