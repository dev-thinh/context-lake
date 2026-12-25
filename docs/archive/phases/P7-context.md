# P7 · Ngữ cảnh developer và phân tích tác động theo quyền

Quyết định cá nhân trong tài liệu này áp dụng cho ngữ cảnh developer riêng. Xem [quyền đọc graph chung từ 090](../../engineering/security.md#đọc-chung-trong-tenant) khi kiểm tra dữ liệu đã công bố.

[Kế hoạch P7](P7.md) · [Bảo mật](../../engineering/security.md) · [Truy xuất](../../engineering/retrieval.md) · [Kiểm thử](../../engineering/testing.md)

**Trạng thái** — [Bản chạy thử P7](../../guides/sharing.md) áp dụng quyết định nguồn đã được xác minh theo actor và phiên bản, tách mức công bố khỏi đồ thị nhìn thấy. Kiểm thử dùng quyết định giả lập. Chưa chứng nhận hai tài khoản thật, tự đồng bộ Update Set hoặc công bố kết luận từ dịch vụ đặc quyền.

## 1. Một instance, nhiều góc nhìn

Dev A và B cùng làm trên DEV. A đang sửa cách tính Priority, B đang sửa SLA. Khi mở cùng một trường, cả hai cần thấy cùng phiên bản hiện hành nếu có cùng quyền và cùng snapshot. Mỗi người có thể chọn Update Set, ghi chú và cách trình bày khác nhau. Memory ảnh hưởng tới thứ tự ưu tiên và cách diễn đạt. Quyền đến từ chính sách hiện hành.

| Lớp | Dữ liệu | Quy tắc ghép |
|---|---|---|
| Instance | Định nghĩa, rule, script, phiên bản và quan hệ đã thu thập | Ghim nguồn, epoch và revision. Chỉ chia sẻ trong miền quyền phù hợp |
| Workspace | Nguồn đã gắn, tài liệu nhóm, quy ước dự án | Kiểm tra thành viên và quyền cho từng nguồn, đối tượng và trường |
| Công việc | Scope, Update Set, ticket được chọn, mốc so sánh | Chọn theo người và instance. Kiểm tra lại từng đối tượng khi mở |
| Cá nhân | Tùy chỉnh ServiceNow, tài liệu, ghi chú, trí nhớ, bố cục | Theo tenant và chủ sở hữu. Cho xem, sửa, xóa, tắt |
| Phiên | Node đang chọn, câu hỏi và bộ lọc tạm | Hết hạn cùng phiên. Chỉ ghi nhớ lâu dài theo lựa chọn của chủ sở hữu |

### Danh tính và nguồn quyền

1. Liên kết danh tính Context Lake với tài khoản ServiceNow đã xác minh theo tenant, instance và user sys_id. Không suy từ email, tên hiển thị, người tạo Update Set hoặc tài khoản dịch vụ.
2. Chủ nguồn xác định cách xác minh quyền thực tế cho từng phạm vi, bằng yêu cầu dưới danh tính người dùng hoặc quyết định quyền do hệ thống nguồn cung cấp. Ghi thời điểm, thời hạn và phiên bản quyền. Danh sách role đơn thuần không đủ để kết luận quyền phụ thuộc record hoặc script.
3. Lấy giao của quyền nguồn còn hiệu lực, quyền Context Lake và phạm vi đã duyệt. Thiếu liên kết, quyền hết hạn hoặc xác minh lỗi thì đóng phần bị ảnh hưởng, kể cả bản ghim. Các nguồn độc lập còn quyền vẫn dùng được.
4. Tách quyền đọc định nghĩa ACL, quyền đọc hoặc ghi giá trị của X, quyền sửa cấu hình X và quyền runtime của end user. Kiểm tra hai đầu cạnh cùng bằng chứng trước khi cho xem quan hệ. Tài khoản crawl không đại diện cho A hay B.

### Phiên bản và thay đổi cá nhân

| Chế độ | Bằng chứng cần có |
|---|---|
| Hiện hành | Cấu hình đã xuất bản gần nhất cùng thời điểm đồng bộ |
| Update Set đang chọn | Thành viên và payload được phép đọc. Hiển thị rõ thay đổi nào có bản chụp và phần nào đang tham chiếu cấu hình hiện hành |
| So sánh | Hai phiên bản có quyền đọc và cùng định danh đối tượng. Nêu khả năng xung đột khi bản hiện hành đã đổi sau bản ghi nhận |
| Bản nền | Phiên bản có nguồn gốc xác minh được trước thay đổi. Thiếu lịch sử thì ghi chưa đủ dữ liệu |

Update Set ghi nhận thay đổi trên instance chung. Việc chọn set không cô lập các thay đổi của A và B. Nếu A lưu X rồi B sửa X, giữ riêng bản ghi nhận của A và bản hiện hành. Không dùng bản hiện hành để tự điền vào lịch sử bị thiếu. Chỉ so sánh phần được phép đọc ở cả hai phía, kể cả tên và tác giả. Phân tích bản giả định phải mang nhãn riêng và không ghi đè graph hiện hành.

Mở rộng connector theo từng nhóm được duyệt riêng. Đọc `sys_update_set`, `sys_update_xml` và đối chiếu `sys_update_version` khi có quyền và dữ liệu. Giới hạn payload theo loại đối tượng và trường, xử lý XML như dữ liệu không tin cậy. Không gửi nguyên payload cho model. Một số thay đổi không có Customer Update. Xem [Customer Updates](https://www.servicenow.com/docs/r/platform-security/r_CustomerUpdatesTable.html).

Chỉ nhập tùy chỉnh của tài khoản đã liên kết theo danh sách khóa được phép trong `sys_user_preference`, đúng bảng và view. Xác minh cơ chế lưu danh sách của instance trước khi bổ sung `sys_ui_list` và `sys_ui_list_element`. Ẩn field trên form chỉ thay đổi cách trình bày. Xem [Form personalization](https://www.servicenow.com/docs/r/platform-administration/c_FormPersonalizationAdmin.html). Không tự mở rộng phạm vi 18 nhóm ITSM đã duyệt.

## 2. Khi A hỏi về incident.field_x

A được xem X, một Business Rule và một Client Script. Một ACL mà A không được đọc có thể chi phối X. Trước tiên xác định A định đổi kiểu dữ liệu, sửa logic ghi giá trị hay chỉ đổi nhãn. Phân biệt rule áp dụng cho X với script đọc X để quyết định quyền trên đối tượng khác. Không kết luận mọi thay đổi đều làm thay đổi quyền.

1. Kiểm tra quyền xem X, chốt phiên bản và kiểu thay đổi. Nếu X ngoài quyền, trả kết quả giống trường hợp không tìm thấy.
2. Duyệt graph đã lọc cho A. Ghi nhận giới hạn độ sâu, số cạnh, tình trạng nguồn và khả năng phân giải script trong phần được phép công bố.
3. Mặc định dừng ở kết quả này. Nếu công ty cấp riêng quyền công bố kết luận, một dịch vụ nội bộ biệt lập mới được kiểm tra dữ liệu bổ sung trong phạm vi được duyệt. Không cho client, MCP hoặc LLM gọi truy vấn đặc quyền tùy ý.
4. Xét ACL cấp bảng và trường, bảng cha như task, wildcard, thao tác read/write và điều kiện runtime. Việc tìm thấy tham chiếu chỉ chứng minh khả năng liên quan. Muốn xác nhận hành vi cần kiểm thử với danh tính, record và thao tác phù hợp trên môi trường được phép. Xem [ACL types](https://www.servicenow.com/docs/r/platform-security/access-control/acl-rule-types.html).
5. Áp dụng chính sách công bố trước khi tạo phản hồi, prompt, trích dẫn và cache. Kiểm tra lại quyền trước lúc trả. Khi dịch vụ lỗi, dữ liệu cũ hoặc kết luận không được phép công bố, quay về phạm vi nhìn thấy và giữ cảnh báo chung.

### Phạm vi được công bố

Các khả năng dưới đây là thiết kế chính sách, chưa phải các grant đang hoạt động. Xét riêng quyền biết đối tượng tồn tại, xem metadata, nội dung, script, quan hệ, lịch sử, so sánh và nhận kết luận tác động. Không suy quyền này từ quyền khác. Quyền đọc kết luận phải giới hạn cả loại thông tin được công bố, đối tượng đích và đối tượng nhận.

| Chính sách | Nội dung A được nhận về X |
|---|---|
| Mặc định, ẩn cả sự tồn tại | “Đã phân tích trong phạm vi bạn được xem. Cần review bổ sung để xác nhận tác động toàn instance.” Dùng cùng câu cho mọi truy vấn có cùng phạm vi giới hạn, kể cả khi không có ACL ẩn |
| Chỉ cho công bố yêu cầu review | Dịch vụ chỉ trả mã kết luận đã duyệt, ví dụ `REVIEW_REQUIRED`. Giao diện dùng mẫu cố định “Thay đổi cần được review trước khi triển khai.” Không nêu loại, số lượng hay nguyên nhân |
| Cho biết loại phụ thuộc | Chỉ khi được phép tiết lộ cả sự tồn tại, loại và liên hệ với X mới được nêu “Cần kiểm tra quyền ghi X”. Không gửi ID, role, điều kiện hoặc mã |
| Có quyền đọc bằng chứng | Trả đúng trường, cạnh và trích dẫn đã qua kiểm tra. Muốn xem lịch sử hay diff vẫn cần quyền tương ứng |

Ở hai mức giữa, ngay cả một bit “cần review” cũng tiết lộ thông tin. Chủ nguồn phải phê duyệt rõ nội dung suy ra được trước khi bật, giới hạn truy vấn lặp và kiểm toán truy cập. Tách kết luận được duyệt khỏi đồ thị bằng chứng. Không tạo cạnh hay node giả. Mặc định không phân nhánh theo dữ liệu ẩn, kể cả qua số đếm, bố cục, xếp hạng, thời gian chờ, mã lỗi, chi phí hiển thị và cursor.

Hiển thị riêng **mức rủi ro**, **phạm vi phân tích** và **độ tin cậy của bằng chứng**. Cho phép giá trị chưa xác định. Mức rủi ro và độ tin cậy chỉ dựa trên thông tin được phép công bố. Không lấy trạng thái đồng bộ hoàn tất, thiếu cạnh hay việc duyệt hết phần nhìn thấy làm chứng nhận an toàn. Không hiển thị tỷ lệ phần trăm trên tổng số đối tượng bị ẩn.

## 3. Lưu trữ, bộ nhớ và thu hồi

- Giữ PostgreSQL, pgvector và kho tệp hiện tại. Tái sử dụng bản chung theo tenant, nguồn, epoch và miền quyền. Chỉ tạo phiên bản và chỉ mục mới cho nội dung thay đổi hoặc miền quyền khác. Không nhân toàn bộ corpus theo developer.
- Lưu liên kết danh tính, lựa chọn công việc và tùy chỉnh riêng theo chủ sở hữu và instance. Lưu thành viên Update Set bằng tham chiếu phiên bản có nguồn gốc. Bản trích xuất từ payload phải giữ ràng buộc quyền của payload và đối tượng đích. Dọn phiên bản theo retention, giữ mốc được ghim hợp lệ.
- Tách sở thích độc lập như ngôn ngữ khỏi trí nhớ dẫn xuất từ dữ liệu nguồn. Mỗi trí nhớ dẫn xuất, tóm tắt và câu trả lời lưu lại cần chủ sở hữu, tham chiếu chứng cứ đến trường và phiên bản, thời hạn, phiên bản quyền và chính sách công bố. Thiếu nguồn gốc thì không tái sử dụng.
- Kiểm tra quyền trước truy xuất, trước gửi model và trước trả kết quả. Khóa cache gồm người gọi, tenant, workspace, snapshot, phạm vi cá nhân, Update Set, phiên bản quyền và chính sách. Cấp lại quyền cần đánh giá mới.
- Khi thu hồi, chặn đọc ngay, ngắt luồng, loại khỏi UI, lịch sử, gợi ý, kết quả vector, prompt và cache. Nếu không tách được phần bị thu hồi, ẩn cả nội dung dẫn xuất. Hủy hoặc tái kiểm tra job đang chờ. Dữ liệu đã tải xuống hoặc gửi ra ngoài không thể thu hồi chắc chắn. Mặc định giữ xử lý cục bộ.

## 4. Thứ tự triển khai và nghiệm thu

Thực hiện liên kết danh tính và kiểm tra quyền trước, sau đó ghép lớp cá nhân và Update Set, rồi phân tích trong phạm vi nhìn thấy. Chỉ thử công bố kết luận hạn chế sau khi có policy được duyệt. Hoàn tất các ca dưới đây trước khi đưa dữ liệu vào AI Chat. Khi quay lui, tắt công bố kết luận và ghép lớp riêng, vô hiệu cache liên quan, giữ kiểm tra quyền và cảnh báo phạm vi.

| Ca bổ sung G7.1 | Kiểm chứng bắt buộc |
|---|---|
| A và B cùng DEV | Cùng snapshot và quyền cho cùng cơ sở dữ liệu nhìn thấy. Đổi tài khoản, workspace, instance trùng sys_id hoặc tắt lớp riêng không làm lộ ghi chú, Update Set đã chọn hay layout của người khác |
| Hai người sửa X | A xem được bản của mình, bản hiện hành và diff khi đủ quyền. Thiếu baseline hoặc quyền ở một phía không làm lộ phần thay đổi bị cấm |
| ACL ẩn | So sánh hai bộ dữ liệu chỉ khác ACL ẩn dưới chính sách mặc định. Đối chiếu UI, REST, MCP, prompt, cache nóng/lạnh, số đếm, cursor, thứ tự, lỗi và phân bố độ trễ. Không có tín hiệu phân biệt do ACL |
| Công bố có giới hạn | Thử từng mức, kể cả quyền mâu thuẫn và truy vấn lặp. Chỉ cho phép kết luận đúng mẫu. Payload, ID và script ẩn không đi vào model, log hay graph |
| Thu hồi giữa phiên | Gỡ quyền khi đang đọc, khi đang tạo câu trả lời và khi mở lại lịch sử. Snapshot cũ, bookmark, bản tóm tắt và cache không phục hồi được nội dung đã mất quyền |
| Phân tích thiếu dữ liệu | Thử ACL trên task, wildcard, script động, thiếu quyền tài khoản crawl, nguồn cũ, dịch vụ lỗi và giới hạn duyệt. Không ca nào được suy diễn thành an toàn |

Lưu bằng chứng kiểm thử đã loại dữ liệu nhạy cảm. Ghi rõ ca nào chạy với hai tài khoản ServiceNow độc lập, ca nào mới kiểm thử nội bộ. Một phiên chủ ứng dụng cục bộ chưa đủ để xác nhận cách ly nhiều developer.
