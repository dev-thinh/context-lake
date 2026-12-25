# Đặc tả sản phẩm và hành vi

[Chỉ mục](../README.md) · Thiết kế mục tiêu v1 · Trạng thái đề xuất

## Mục tiêu và người dùng

**Điều kiện ban đầu bắt buộc.** Không cài dữ liệu nghiệp vụ mẫu. Khi chưa nhập dữ liệu, mọi giao diện trả tập rỗng có hướng dẫn phù hợp. [Graph Explorer](../guides/content-graph.md) hiển thị các đối tượng trong nội dung đã nhập và quan hệ có bằng chứng giữa chúng. Sơ đồ kiến trúc chỉ phục vụ thiết kế kỹ thuật.

Context Lake giúp người và agent tìm, đối chiếu và truy vết bằng chứng từ nhiều nguồn trong một lần làm việc. Một câu trả lời hữu ích cho biết nguồn, phiên bản, phần chưa kiểm chứng và tác động của thay đổi. Không yêu cầu người dùng phải có kết nối bên ngoài để bắt đầu.

| Vai trò nghiệp vụ | Hành trình chính | Điều kiện thành công |
|---|---|---|
| Cá nhân | Đăng nhập, tạo thư viện riêng, tải tài liệu, tìm đoạn, thêm ghi chú | Chủ sở hữu đọc được, đồng nghiệp không suy ra sự tồn tại |
| Thành viên dự án | Chọn workspace, xem cấu hình và hướng dẫn, truy vết rule nào dùng một field | Tìm được bằng chứng, phân biệt tham chiếu trực tiếp và suy luận |
| Chủ nguồn | Đăng ký kết nối, chọn phạm vi, xem độ mới và lỗi, chạy refresh | Biết phân đoạn nào chưa đủ và hành động nào khắc phục được |
| Quản trị tenant | Cấp quyền, đặt hạn mức, điều tra truy cập | Không tự nhận quyền đọc tài liệu riêng vì là quản trị viên |
| Agent | Nhận quyền ủy nhiệm, tra cứu, kiểm tra và dẫn chứng | Quyền và độ mới tương đương cùng người dùng trên UI |
| Vận hành | Theo dõi tải, cô lập lỗi, khôi phục | Chứng minh được G8 trước mở rộng sử dụng |

## Hành vi bắt buộc

Mã FR là yêu cầu có thể kiểm thử. G là cổng nghiệm thu đầu tiên cho chức năng đầy đủ tương ứng.

| ID | Yêu cầu | Tiêu chí chấp nhận | Cổng |
|---|---|---|---|
| FR01 | Danh tính và tenant | Thiếu tenant hoặc cấp sai grant bị chặn ở dịch vụ và DB. Không tin tenant/owner trong body | G0 |
| FR02 | Tài liệu nội bộ | Tải, tìm, thay và xóa version khi không có connector. Mặc định private. Không xử lý ngoài quota | G3 |
| FR03 | Ghi nguyên tử | Khi published, request mới xem được bản mới, mất dấu vết tìm kiếm cũ, kể cả lúc model offline | G3 |
| FR04 | Nguồn dùng chung | Hai workspace có thể dùng cùng source được phép, thu hồi một workspace không ảnh hưởng bên kia | G3 |
| FR05 | Đồng bộ | Event trùng, cập nhật muộn, lỗi giữa trang, xóa, thay quyền và dựng lại baseline đều có trạng thái quan sát được | G3 |
| FR06 | Đọc đa nguồn | Chốt từng version và coverage, hỗ trợ latest và ghim. Không tự thay bản ghim đã hết hạn | G6 |
| FR07 | Tìm kiếm và inspect | Xếp hạng và liệt kê tách biệt. Trích dẫn về đúng đối tượng, đoạn và phiên bản. Giới hạn token | G6 |
| FR08 | Graph và impact | Hướng cạnh, kiểu bằng chứng, giới hạn hop, phân trang, đường đi và nguyên nhân thiếu kết quả đều rõ | G6 |
| FR09 | Agent | Công cụ MCP đọc dùng cùng policy và snapshot với REST. Nội dung nguồn là dữ liệu không tin cậy | G6 |
| FR10 | UI đồ thị | Chọn, lọc, mở rộng, xem bằng chứng, thao tác bằng bàn phím, lưu view và chú thích riêng an toàn | G6 |
| FR11 | Cá nhân hóa | Phân biệt tùy chọn, ghi chú, bookmark, file tạm và tài liệu chia sẻ. Tắt lớp riêng không làm mất bản chung. [Ngữ cảnh developer](phases/P7-context.md) gắn với danh tính và Update Set. Memory không cấp quyền. Kết luận tác động tuân thủ chính sách công bố | G7 |
| FR12 | Kiểm soát tài nguyên | Dự toán, giữ trước, đối soát, hủy việc lỗi thời. Khi hết quota vector, vẫn đọc được chỉ mục văn bản đã có | G7 |
| FR13 | Phát hành | Đối soát quyền, đo độ mới, chi phí, chất lượng truy vấn, diễn tập khôi phục và rollback | G8 |
| FR14 | Resource và SDK | Connector mới phải qua bộ thử hợp đồng, nguồn nội bộ hoạt động khi không có connection. ID và quyền gắn đúng nguồn | G1 |
| FR15 | Kết nối và discovery | Test → khám phá → duyệt tập bảng, trường, lịch, dự toán. Không tạo graph trong discovery hoặc nhận cấu hình đã hết hạn | G2 |
| FR16 | Đồ thị nội dung | Truy vết từng cạnh tới bằng chứng. Cập nhật, đổi tên, xóa hoặc thu hồi không để lại quan hệ sai. Tham chiếu mơ hồ không được tự nối | G4 |
| FR17 | Xử lý và retrieval | Phân đoạn theo định dạng, so hash, tái sử dụng đúng miền và profile. Mất model vẫn tìm bằng khóa và FTS, không dùng vector cũ | G5 |
| FR18 | Quản trị và theo dõi | Người có quyền tự đăng ký nguồn, xem coverage, lỗi, lịch sử, đồng bộ lại, quản lý thành viên và grant. UI phân biệt đang xử lý với đã publish | G6 |

## Ngữ nghĩa sản phẩm

- **Đối tượng** có ID bền trong source và epoch. Đường dẫn hiển thị có thể đổi. Collection nhóm các tham chiếu. Workspace là nơi cộng tác, không đồng nghĩa với một nguồn cụ thể.
- **Đang dùng bản mới nhất** nghĩa là request mới chọn mốc đã publish gần nhất trong lake. Nếu có sửa đổi ngoài tầm quan sát, trả thời điểm xác minh. Khi phải bảo đảm trạng thái hiện tại của nguồn, chọn verify_source và ghi rõ đối tượng đã kiểm tra.
- **Phiên đang mở** giữ snapshot nhất quán cho việc duyệt. Khi có bản mới, hiển thị cảnh báo và cho tải lại. Kiểm tra quyền hiện tại luôn ưu tiên hơn snapshot.
- **Đã lưu** nghĩa là hệ thống nhận bền vững thao tác. **Đã xuất bản** nghĩa là có thể tra bằng ID, FTS và cạnh xác định. **Đã làm giàu** nghĩa là chỉ mục tùy chọn hợp lệ cho đúng version. Hiển thị ba mốc riêng.
- **Không có kết quả** chỉ mô tả tập hợp được phép trong phạm vi đã duyệt. Không suy ra đối tượng không tồn tại từ search top-K, lần quét thiếu hoặc quyền bị hạn chế.
- **Tác động** cho biết đường phụ thuộc có bằng chứng theo chiều quy định. Cạnh suy luận và liên kết cá nhân tắt mặc định khi kết luận tác động bắt buộc.
- **Cá nhân hóa** chỉ điều chỉnh lớp thông tin người dùng được xem và cách trình bày. Không thay đổi chính sách bắt buộc, nội dung chính thức hay quyền ở nguồn.

## Kịch bản nghiệm thu xuyên suốt

### S1 · Từ file cá nhân tới tài liệu nhóm

A tải hướng dẫn 20 trang, đặt riêng tư. B tìm theo đúng tiêu đề hoặc truy cập bằng ID đều không nhận thông tin. A đề nghị xuất bản. Người duyệt chỉ nhận nội dung được A chủ động đưa vào quy trình. Sau phê duyệt, hệ thống tạo phiên bản nhóm riêng, ghi tác giả, quyền và chi phí. Sửa ghi chú cá nhân sau đó không sửa bản nhóm. Xóa bản cá nhân phải báo rõ nếu còn bản nhóm được công bố hợp lệ.

### S2 · Cùng xem một thay đổi

A thay đổi một Business Rule trên nguồn DEV trong khi tài liệu nhóm còn chỉ dẫn cũ. Sau khi lake xác nhận published, B mở truy vấn mới thấy rule mới, kể cả khi embedding đang chờ. UI đưa hai bằng chứng kèm phiên bản tách biệt. C đang ghim revision trước chỉ đọc được nếu quyền lịch sử còn hợp lệ. Nguồn TEST giữ nguyên. Nếu A sửa trực tiếp ngoài pipeline, chỉ báo độ mới đã quan sát, dùng verify_source khi cần xác nhận.

### S3 · Thu hồi giữa phiên

B mở graph và lưu view. Chủ nguồn rút quyền một tài liệu. Lần gọi tiếp theo không cho dùng snapshot cũ vượt quyền. Khi nhận thông báo hủy quyền, client xóa dữ liệu liên quan trong bộ nhớ, bỏ highlight, tải lại phạm vi hợp lệ. Không hiển thị số lượng node bí mật bị bỏ qua. Dữ liệu người dùng đã nhìn thấy hoặc đã tải ra trước đó không thể thu hồi bằng giao thức này.

### S4 · Nguồn không sẵn sàng

Nguồn bên ngoài trả lỗi. Nếu quyền hiện tại còn xác minh được, cached có thể dùng bản đã publish với cảnh báo. bounded quá hạn trả trạng thái chưa đủ mới. verify_source không thành công phải dừng thao tác phụ thuộc. Nếu quyền không được xác nhận, chặn đọc kể cả khi cache còn dữ liệu.

### S5 · Từ môi trường trống đến lần đồng bộ đầu

Người quản trị tạo workspace và gán quyền, chủ kết nối cấu hình ServiceNow. Sau test và discovery, graph vẫn có 0 node. Chủ nguồn duyệt tập đọc và dự toán, chỉ khi đó worker mới dựng baseline. Một bảng bị từ chối phải hiện rõ ở cấp quản trị. Không coi nguồn được bao phủ đầy đủ. Khi hai workspace cùng cần một nguồn, dùng lại publication và cấp quyền riêng nếu chứng minh được cùng miền quyền.

### S6 · Đổi quyền, hết hạn và ngắt kết nối

Đổi secret làm tăng config_version. Job cũ chưa commit phải bị từ chối, lần test cũ không được tái sử dụng. Tạm dừng lịch khác với thu hồi quyền dữ liệu. Khi ngắt kết nối duy nhất và không xác nhận được ACL, chặn đọc dữ liệu dẫn xuất. Xóa nguồn đang chia sẻ đòi hỏi xem trước ảnh hưởng, thẩm quyền tương ứng và xác nhận đúng phiên bản.

## Chất lượng và phạm vi phát hành

Các giới hạn truy vấn, trạng thái lỗi và ví dụ nằm trong [API](../contracts/api.md). Mục tiêu tải và phục hồi ở [vận hành](../engineering/operations.md), ngân sách ở [chi phí](../engineering/cost.md), ràng buộc quyền ở [bảo mật](../engineering/security.md). Khi có xung đột giữa tiện lợi và quyền hiện tại, từ chối truy cập và ghi lý do cho audit.

Pilot gồm thư viện file Markdown, TXT và JSON, connector ServiceNow chỉ đọc metadata, REST, MCP đọc, quản trị nguồn và Graph Explorer. Git, wiki, Jira, PDF và DOCX là hướng mở rộng có hợp đồng riêng sau pilot. Connector khác dùng cùng hợp đồng. Điều khiển hệ thống ngoài, chỉnh trực tiếp fact từ UI, tự chạy skill, thanh toán thương mại và phối hợp sửa graph thời gian thực nằm ngoài phạm vi phát hành đầu tiên.
