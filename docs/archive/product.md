# Đặc tả giao diện và quy trình nghiệp vụ

Trong Quản trị, chỉ cấp quyền thao tác riêng. Khi duyệt nguồn mới, kiểm tra phạm vi [đọc chung](../engineering/security.md#đọc-chung-trong-tenant) trước khi đồng bộ.

## Màn hình hiện có

[Ứng dụng web](../../apps/web) dùng một trang tại `/`. Người dùng chuyển mục trong ứng dụng. URL đăng nhập chứa fragment được xóa khi vào trang. Các route ở mục 1 là đề xuất điều hướng, chưa dùng làm liên kết trực tiếp. Xem [hướng dẫn Graph và Hỏi AI](../guides/graph-ai.md) cho thao tác thực tế. Tạo câu trả lời cần bật mô hình. [Explorer](../../explorer) có giao diện và định dạng xuất riêng.

[Chỉ mục](../README.md) · [Đồ thị nội dung](../guides/content-graph.md) · [API](../contracts/api.md) · [P6](phases/P6.md) · [P7](phases/P7.md)

Thiết kế này áp dụng cho **ứng dụng production dự kiến**. Bản [HTML ngoại tuyến](../../explorer/index.html) chỉ mở tệp cục bộ, không có đăng nhập, credential, kết nối mạng hay lưu trữ lâu dài.

## 1. Điều hướng và màn hình trống

Bố cục desktop có thanh workspace, điều hướng chức năng, vùng tác vụ chính và thanh chi tiết theo ngữ cảnh. Trên màn hình hẹp hiển thị lần lượt danh sách, đồ thị và chi tiết. Dùng cùng snapshot khi chuyển chế độ xem. Mọi thao tác có phím tương đương và trạng thái loading, thành công, bị chặn, lỗi có thể thử lại.

| Route dự kiến | Người dùng thấy và làm được | Nguồn dữ liệu và điều kiện |
|---|---|---|
| /overview | Độ mới, số nguồn được phép, tài liệu, cảnh báo và tác vụ gần đây | Session, overview, operations. Không suy ra số lượng vùng bị ẩn |
| /sources | Nguồn đã gắn, trạng thái, phiên bản, lần quét, phần bị thiếu | List sources theo workspace. Phân biệt nguồn với credential |
| /connections | Tạo, kiểm tra, thay secret và ngắt kết nối | Quyền quản lý connection, không hiển thị credential sau khi nhập vào vault |
| /sources/new | Chọn connector, khám phá, duyệt bảng và chi phí | Registry chỉ hiển thị khả năng thực sự đã bật |
| /sources/{id} | Coverage từng bảng, lịch, cấu hình, run, lịch sử lỗi và thao tác điều khiển | Kiểm tra quyền trên source đích. Không hiển thị raw payload lỗi |
| /explore | Graph, bảng, inspect, tìm đường, phân tích tác động | [Graph Explorer](../guides/content-graph.md), kiểm tra bằng chứng và hai đầu |
| /documents | Thư viện, upload, lịch sử, chia sẻ và phê duyệt | Mặc định riêng tư. Thư viện nội bộ không đòi hỏi connection |
| /personal | Ghi chú, bookmark, collection, lớp cá nhân, session và sở thích | Phạm vi owner, có thể hẹp hơn theo workspace |
| /jobs | Tiến trình discovery, sync, parse, publish, enrichment | Lọc theo source, trạng thái và loại. Hiện lý do retry và ID yêu cầu |
| /usage | Đã tiêu, đang giữ, phần khả dụng, dự toán và hạn hiện hành | Theo đơn vị riêng. Không cộng byte và token thành một chỉ số |
| /admin | Thành viên, workspace, grant, quota và audit | Chỉ hiện chức năng đúng quyền. Kiểm tra lại tại API |

Lần đầu không vẽ biểu đồ giả. Có hai hành động chính là **Thêm tài liệu** và **Kết nối nguồn**. Nếu thiếu quyền quản trị, hiển thị cách liên hệ chủ workspace. Không tự tạo bất kỳ connection, source hay node nào. Khi đã có dữ liệu nhưng bộ lọc không khớp thì cho xóa bộ lọc. Khi không có quyền xác minh thì hiển thị lỗi an toàn.

## 2. Kết nối nguồn theo từng bước

### A. Chọn nhà cung cấp

Chọn File để vào thư viện, chọn ServiceNow để bắt đầu quy trình dưới đây. Git, wiki và các adapter mở rộng chưa khả dụng trong pilot. Chỉ lấy khả năng từ registry phía server. Cho chọn connection đã xác minh nếu có quyền sử dụng lại.

### B. Kiểm tra kết nối

| Trường | Kiểm tra tại client và server |
|---|---|
| Tên | Tên hiển thị dễ phân biệt, không là khóa dữ liệu |
| URL | Origin HTTPS đã duyệt. Không cho token, query, fragment, thông tin đăng nhập trong URL |
| Xác thực | OAuth Client Credentials của integration user chỉ đọc. Nếu instance chưa hỗ trợ, chỉ dẫn quản trị viên kiểm tra cấu hình |
| Bí mật | Chọn tham chiếu có quyền sử dụng từ kênh quản lý bí mật. Không gửi client secret qua API tạo connection, log, URL hay localStorage |
| Miền quyền | Chọn tập quyền đã được chủ dữ liệu chứng nhận. Không dùng tên môi trường để suy ra quyền |

Bấm **Kiểm tra kết nối**. Thông báo riêng lỗi mạng, TLS, cấu hình OAuth, thiếu quyền probe và gián đoạn. Cho sửa bằng cơ chế quản trị an toàn, không tự thử credential khác. Test thành công chỉ xác nhận khả năng đã thử. Đổi URL, miền, credential hoặc phiên bản adapter phải kiểm chứng lại với phạm vi tương ứng.

### C. Khám phá và chọn dữ liệu

Bấm **Khám phá**. Có thể đóng trang và mở lại theo ID operation. Trình bày từng partition, trạng thái, trường khả dụng, trường bắt buộc, dự toán số dòng nếu biết và thời gian hết hạn. Chỉ hiển thị những gì người gọi được biết.

- Không chọn toàn bộ mặc định. Nhóm cấu hình tách khỏi dữ liệu nghiệp vụ. Pilot chỉ hỗ trợ danh sách metadata đã duyệt.
- Bảng blocked hoặc unsupported bị khóa chọn. Unknown không tương đương 0 dòng. Chọn một bảng thêm các trường định danh bắt buộc, giải thích vì sao không thể gỡ. Nếu thiếu trường bắt buộc thì không cho chọn.
- Bộ lọc lấy từ danh sách đã được kiểm định. Không cung cấp ô để nhập truy vấn tùy ý vào nguồn. Hiển thị rõ bảng nào cần thêm để suy ra quan hệ. Người dùng có thể bỏ qua và nhận coverage hạn chế.
- Nếu cùng nguồn đã tồn tại và được phép dùng lại, đề xuất gắn vào workspace. Không tiết lộ tên hoặc trạng thái của nguồn ngoài quyền.

### D. Lịch, chi phí và phê duyệt

Cho xem khoảng quét delta, khoảng đối soát, khả năng sự kiện, giới hạn đồng thời, số request, dung lượng dự kiến và mức xử lý semantic. Mặc định đề xuất thử 900 giây cho delta, 86.400 giây cho đối soát, embedding off. Server có thể yêu cầu chu kỳ dài hơn. Với dự toán chưa đủ, hiển thị phần chưa biết và trần xử lý được cấp. Dừng tại trần để xin mở rộng, không coi thiếu dự toán là miễn phí.

Trang duyệt cuối liệt kê miền quyền, workspace, các bảng và trường, lịch, phần loại trừ, quota và quyền của người duyệt. Nút **Duyệt và đồng bộ lần đầu** là hành động chạy baseline. Khóa nút khi đang gửi, giữ Idempotency-Key cho cùng payload. Nếu mất phản hồi, dùng lại khóa và tra operation. Discovery hết hạn hoặc credential đổi phải khám phá lại. Không tự duyệt lại các lựa chọn cũ.

### E. Theo dõi sau khi duyệt

```text
Đã nhận → Đang đọc → Đang chuẩn hóa → Đã xuất bản
                                         └── Chỉ mục ngữ nghĩa tùy chọn
```

Hiển thị song song revision, coverage, thời điểm xác minh và trạng thái semantic. Job không biết tổng số hiển thị số phần đã duyệt, không tự tạo phần trăm. Khi một bảng thiếu dữ liệu, chỉ cho mở phần đã xuất bản hợp lệ kèm cảnh báo. Nếu chưa có publication, cho xem tiến trình thay vì chuyển sang đồ thị trống không giải thích.

## 3. Thao tác trên nguồn và job

| Ý định | Tác động được phép | Phản hồi cần thể hiện |
|---|---|---|
| Cập nhật ngay | Delta trên các phân đoạn đủ điều kiện, gộp tín hiệu trùng | ID operation và mốc coverage |
| Xác minh đối tượng | Refresh theo ID hoặc kiểm chứng trực tiếp theo capability | Chỉ xác nhận phạm vi yêu cầu, không nâng mốc toàn bảng |
| Đối soát | So inventory và kiểm tra mất liên kết hoặc xóa | Phân biệt nghi ngờ, mất quyền và xóa đã xác minh |
| Dựng lại | Full scan có dự toán, xác nhận và staging riêng | Giữ bản hợp lệ trước đó nếu còn quyền đến lúc đổi con trỏ |
| Tạm dừng | Dừng lịch mới, xử lý việc đang chạy theo policy | Không đồng nghĩa xóa dữ liệu. Hiển thị lần thành công cuối và tuổi |
| Thử lại | Chỉ job có retryable, kiểm tra lại chi phí, quyền và config | Operation mới tham chiếu lần trước, không tính phí trùng |
| Hủy | Yêu cầu dừng an toàn ở checkpoint khi có thể hủy | Không hứa hoàn tác publication hoặc lời gọi ngoài đã hoàn tất |
| Thay secret | Tăng config_version, vô hiệu test cũ, chặn worker cũ | Bắt buộc test và xác minh phạm vi trước lúc chạy tiếp |
| Gỡ khỏi workspace | Xóa liên kết phạm vi hoặc grant đúng mục tiêu | Không ảnh hưởng workspace khác |
| Ngắt connection | Thu hồi đường truy cập, dừng công việc phụ thuộc | Khi không còn căn cứ ACL, chặn dữ liệu liên quan dù còn cache |
| Xóa source | Xem trước ảnh hưởng, xác nhận tên và ETag, xử lý xóa theo chính sách | Nếu không có đủ quyền xem và xử lý ảnh hưởng thì chuyển người có thẩm quyền |

## 4. Tài liệu, quyền và chi phí

**Thư viện.** Chọn tệp, thấy định dạng, số byte, quyền và mức xử lý dự kiến. Pilot chấp nhận MD, TXT và JSON đã xác thực. File lỗi không làm hỏng file khác. Lần thay nội dung dùng ID và ETag. Nếu version xung đột, giữ bản người dùng chọn trên máy và cho so lại. Xóa chặn đọc ngay, giải thích phần đã công bố cho nhóm và phần đang được giữ theo chính sách.

**Phê duyệt.** Owner chọn một version và các mục đưa đi duyệt. Bản xem trước phải khớp nội dung nhận được, loại ghi chú, liên kết riêng và các trường không được phép. Người duyệt chỉ thấy phần được gửi. Không phê duyệt nếu preview chưa đủ hoặc version đổi. Bản nhóm có provenance và quyền độc lập.

**Personal.** Hiển thị nhãn riêng cho ghi chú, file phiên và liên kết thủ công. Có nút tắt lớp riêng, thời điểm hết hạn và thao tác xóa. Các tùy chọn hiển thị không thay đổi grant nguồn hay kết luận tác động. Bật semantic yêu cầu ngân sách và chính sách dữ liệu phù hợp.

**Usage.** Tách chi phí hệ thống, nguồn chung, workspace và cá nhân. Khi thiếu ngân sách tùy chọn, cho tiếp tục bằng FTS nếu đủ quota còn lại. Khi không đủ hạn mức bắt buộc, trả lý do, kỳ đặt lại và hành động giải phóng hợp lệ. Không tự tính thêm phí.

## 5. Hành vi khi có nhiều người dùng

Khi A thay đổi rule, B đang mở snapshot cũ thấy thông báo có phiên bản mới sau lần kiểm tra trạng thái hoặc tín hiệu hợp lệ. Cho làm mới và giữ vị trí nút theo ID bền. Khi quyền bị rút phải xóa nội dung khỏi giao diện ngay khi phát hiện. Đổi actor hoặc tenant hủy request cũ và xóa cache liên quan. Dữ liệu cũ trả về muộn không được ghi đè phiên mới.

Trong pilot, cập nhật trạng thái bằng polling có khoảng nghỉ tăng dần theo operation. Khi người dùng quay lại tab, xác minh lại quyền và phiên bản trước thao tác. Có thể thêm thông báo đẩy mà vẫn giữ cơ chế kiểm tra phía server. Tránh tự gửi refresh nguồn ngoài mỗi lần người dùng mở graph.

## 6. Tiêu chí nghiệm thu giao diện

Thử bằng bàn phím và chuột ở desktop và màn hình hẹp. Đo thời gian từ màn hình rỗng tới tài liệu đầu tiên và tới revision nguồn đầu tiên. Dùng ba tài khoản độc lập, hai nguồn cấu hình trùng ID gốc và một hướng dẫn nội bộ. Thực hiện S1–S6 trong [đặc tả](specification.md), DG0–DG5 trong [đồ thị](../guides/content-graph.md) và kiểm thử P6/P7. Khi model tắt, người dùng vẫn phải xem được relation và nguồn bằng chứng đã xuất bản. Khi cả hai hệ thống ngoài lỗi, thư viện nội bộ có quyền hợp lệ vẫn hoạt động.

## 7. Giao diện developer dự kiến từ P7

Mở vào đồ thị khi đã có nguồn. Thanh trên cùng hiển thị workspace, instance, scope, Update Set và thời điểm đồng bộ. Khi đổi ngữ cảnh, xóa lựa chọn cũ, kiểm tra quyền và tải lại dữ liệu trước khi cho thao tác. Khi chưa có nguồn, đưa người dùng đến **Thêm nguồn dữ liệu**.

| Khu vực | Hành vi dự kiến |
|---|---|
| Điều hướng trái | Đồ thị, Nguồn dữ liệu, Thay đổi của tôi, Trí nhớ và các đối tượng đã ghim |
| Đồ thị trung tâm | Chuyển giữa cấu trúc, phụ thuộc, tác động và thay đổi của tôi. Bắt đầu từ bảng chính rồi mở rộng theo yêu cầu. Dùng nhãn và biểu tượng cùng màu sắc |
| Chi tiết đối tượng | Xem thuộc tính, điều kiện, mã, bằng chứng, lịch sử và so sánh theo quyền. Phân biệt bản hiện hành với bản trong Update Set |
| Nguồn dữ liệu | Thêm kết nối, chọn phạm vi nghiệp vụ, duyệt đồng bộ. Hiện từng bước crawl, chia đoạn, tạo vector và dựng quan hệ theo số liệu thật |
| Thay đổi của tôi | Chọn Update Set, đối chiếu bản hiện hành, xem khả năng xung đột và yêu cầu review. Báo thiếu lịch sử khi không thể so sánh |
| Trí nhớ | Xem, chỉnh sửa, xóa hoặc tắt tùy chọn riêng. Cho biết nguồn gốc và hạn dùng của nội dung ghi nhớ khi còn quyền |
| Trợ lý bên phải | Khi có AI, hiện phạm vi đang dùng và bằng chứng cho từng kết luận. Chọn trích dẫn để xem node tương ứng. Chọn node để đưa vào câu hỏi. Giữ đồ thị và tìm kiếm dùng được khi AI tắt |

Với câu hỏi “Sửa X trên Incident ảnh hưởng gì?”, hiển thị kiểu thay đổi, rủi ro, phạm vi và độ tin cậy theo [chính sách P7](phases/P7-context.md). Không vẽ nút khóa hay chừa khoảng trống cho đối tượng bị ẩn. Chỉ hiện hành động yêu cầu review khi có quy trình xử lý thật. Hỏi AI đã có trên bản cá nhân. Tiêu chí P7 cho lớp developer vẫn cần kiểm chứng quyền riêng.
