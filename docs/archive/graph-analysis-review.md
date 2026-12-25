# Đánh giá phân tích tác động của Context Lake

Đọc cùng [hướng dẫn dựng lại chỉ mục](../engineering/graph.md). Các kết luận dưới đây dựa trên code, hợp đồng và fixture trong repo. Chưa đo độ phủ trên một instance ServiceNow thực hoặc độ trễ ở quy mô production.

## Kết luận theo nhóm

| Nhóm | Đánh giá và cách xử lý |
| --- | --- |
| 1.1 · Phạm vi biến | Đúng với parser cũ. Hai method dùng cùng tên biến có thể triệt tiêu cạnh của nhau. Parser mới thu thập khai báo trước rồi phân giải theo scope của hàm, khối và vòng lặp. Chỉ chấp nhận gán tách dòng đơn giản trong cùng khối. Tên tham số `current` tùy ý chưa chứng minh được receiver, nên vẫn báo `binding` và giữ các quan sát độc lập. |
| 1.1 · API và tác dụng | Đã bổ sung lời gọi tĩnh có tên lớp viết hoa, các phép lọc, sắp xếp, cập nhật hàng loạt, cờ workflow và sự kiện hẹn giờ. Chỉ tạo cạnh tới Script Include nếu phân giải được đúng đích. Một số API có đối số trường tạo cạnh đọc. Phương thức động vẫn cần chẩn đoán. Tần suất gap giả cần được đo trên corpus thực. |
| 1.1 · Cấu hình | Bỏ phần script nếu Business Rule có `advanced='false'` rõ ràng. Ghi nhận `abort_action`, điều kiện reset/pause và tách hiệu ứng sang `graph_effects`. Qualifier dạng JavaScript đi qua parser tĩnh. Qualifier encoded chưa xác định được bảng đích được báo thiếu dữ liệu để tránh gán nhầm lên bảng chứa override. |
| 1.2 · Kế thừa | Trước đây chỉ đi lên. Bây giờ khi hỏi theo trường sẽ xét cả cây con của đúng bảng gốc, không mở rộng sang các bảng anh em. Cạnh phải trỏ đúng ID định nghĩa đã phân giải. Dictionary Override điều chỉnh thuộc tính có thể vẫn dùng định nghĩa cha. |
| 1.2 · Xuyên bảng và caller | Trước đây một số owner bị loại sau khi SQL tải. Hiện xét `uses_table`, gọi ngược từ Script Include khi tìm producer, phân biệt job với rule áp dụng trực tiếp. Dùng bảng khác chưa chứng minh thao tác ghi. `fieldRuleHits` vẫn chuyên tìm Business Rule đang bật. |
| 1.3 · SQL | Nhánh dự phòng tài liệu ở 085 có thật. Giới hạn 20.001 cũng có thể áp dụng sau khi lọc các hàng liên quan, nên không thể kết luận mọi snapshot lớn đều trả rỗng. Bước biên có mục đích phát hiện kết quả còn sâu hơn. Migration 088 giữ bước này, xét phiên bản cho nhánh phức tạp và dùng slice với tài liệu. Vẫn còn fallback khi vượt hạn mức. |
| 1.3 · Chi phí | 087 thu hẹp ứng viên theo bảng, liên kết và phiên bản cho phân tích, danh sách rule và tìm rule theo trường. Vẫn có chi phí duyệt inventory, chiếu quyền lặp lại, đối chiếu suffix, mở rộng nhóm caller và xét tài liệu khi có mapping. Tổng quan chi tiết chỉ chạy khi người dùng yêu cầu. Inspect nút dùng lookup, inspect cạnh thiếu endpoints vẫn có thể cần toàn graph. |
| 1.4 · Tài liệu và ghi chú | Có liên kết tệp và URI từ trước. Phần thiếu là luồng duyệt mapping trong sản phẩm. Đã thêm quản lý mapping theo epoch, cú pháp rút gọn và lớp liên kết cá nhân. Tìm kiếm văn bản vẫn hữu ích khi không có tham chiếu chính xác. |
| 1.4 · Độ phủ domain | Thêm `sys_choice` vào ITSM. Connector cho phép chọn Event Registry, Script Action và trường sự kiện của Notification. Không tự thêm các bảng sự kiện toàn instance vào ITSM. Cần kiểm tra tên cột, giá trị nội bộ và quyền trên PDI trước khi đồng bộ. |

## Chín lỗi và giới hạn

1. **Bằng chứng.** Tên trường tách khỏi đoạn offset. Với Markdown, xác định dòng tương đối từ locator của section rồi tìm chunk chứa vị trí liên kết. Đối chiếu source, owner, version. Trích dẫn vẫn có thể thiếu nếu vượt ngân sách, không đọc được chunk hoặc khoảng bằng chứng vượt một chunk.
2. **Chu trình.** SCC phải có ít nhất hai đối tượng ngoài trường. Bỏ đối tượng tắt rõ ràng. Có ID và cạnh để kiểm tra. `current.update()` là cảnh báo riêng trong audit. Chưa thể kết luận vòng lặp thực thi chỉ từ SCC.
3. **Điều kiện và xung đột.** Chuỗi rỗng đã xác minh khác với dữ liệu không đọc được. Xét chuỗi theo nghĩa đen, không mô phỏng collation của instance. Trường hợp OR phức tạp hoặc JavaScript có thể trả unknown. Gom các cặp theo ID trường ghi hoặc pha và thứ tự trên toàn tập đã duyệt, giữ tối đa 20 cặp. Policy điều khiển thuộc tính khác nhau chưa đủ để kết luận xung đột. Các cặp được nêu là ứng viên.
4. **Khoảng cách.** Chi phí là 1 và 2. Dùng hàng đợi theo mức khoảng cách và cho phép cập nhật đường ngắn hơn. 0–1 BFS trực tiếp không phù hợp với hai trọng số này.
5. **So sánh.** Lấy hợp các khóa quan sát được, đánh dấu thay đổi code mà không gửi lại script trong diff. Giới hạn 12 đối tượng, 32 chunk mỗi phía và 6 trường trong chi tiết. Trường biến mất cũng có thể do quyền đọc thay đổi.
6. **Điều khiển trường.** Hai đường duyệt dùng chung danh sách quan hệ gồm `controls`.
7. **Trạng thái.** Công bố `active` trong Node, đồng bộ OpenAPI và MCP. Giá trị null biểu thị thiếu trạng thái quan sát được.
8. **Web.** Hướng tự động chọn đi vào cho impact. `change_type` phục vụ đánh giá thay đổi, chưa định nghĩa tập cạnh khác nhau cho từng loại thay đổi. Nhãn AST, lọc tab, sắp xếp trước phân trang, trạng thái tắt và kiểu cạnh đã cập nhật. Còn luồng trả lời cũ dùng `fieldDependencies` và `fieldEffect`.
9. **Nợ kỹ thuật.** Đã thêm ép tái lập chỉ mục. Giữ `lexemes` vì đường tìm kiếm tài liệu còn gọi `lake.lexical`. `declarations` còn được kiểm tra khi xuất bản tệp. Việc bỏ bảng cần migration dữ liệu, kiểm tra tương đương và kế hoạch khôi phục. Các phép duyệt có quy tắc quyền, phân trang và ngân sách khác nhau.

## Các cách diễn giải cần tránh

- Không suy ra toàn instance ngừng chạy Business Rule khi thấy `setWorkflow(false)`. Cờ tác động tới các thao tác trên GlideRecord tương ứng. Một số trường hợp như xóa cascade có ngoại lệ. Xem [Business Rules](https://www.servicenow.com/docs/r/api-reference/business-rules-classic/c_BusinessRules.html) và [GlideRecord](https://www.servicenow.com/docs/r/api-reference/server-api-reference/c_GlideRecordAPI.html).
- Không mặc định rằng một lời gọi `new Helper()` thực thi tất cả method trong lớp. Cạnh ở cấp Script Include chỉ cho biết nơi cần kiểm tra tiếp. Cũng không thể kết luận một thay đổi chắc chắn an toàn từ kết quả rỗng.
- Trường hợp `gr.addQuery('caller_id.vip', true)` chỉ xác nhận việc truy cập `caller_id` trong phiên bản hiện tại. Một đường dẫn đầy đủ cần xác minh bảng tham chiếu, khai báo gần nhất và quyền đọc cho từng bước trong đúng snapshot.

## Hợp đồng và giới hạn vận hành

- Quản trị viên có thể liệt kê mapping của tài liệu mình sở hữu bằng `GET /graph-mappings?document_id=…`. `POST /graph-mappings` yêu cầu `document_id`, `target_source`, `target_epoch`, `approval`, `action` bằng `approve` hoặc `revoke`, cùng khóa idempotency. Khi phê duyệt, nguồn đích phải đang hoạt động và người duyệt có quyền đọc. Mapping không cấp quyền cho người đọc.
- `/graph/expand` có thể trả thêm `personal_edges` cho snapshot bật dữ liệu cá nhân. Các cạnh `my_link` được kiểm tra lại hai đầu, giới hạn ở trang đầu và phần ngân sách còn lại. Có thể dùng bộ lọc quan hệ `my_link` để dành chỗ cho chúng. Không dùng liên kết này làm chứng cứ, tính impact hoặc tìm đường nhiều bước.
- Khi các bảng tương ứng đã được thu thập và phân giải, `emits` nối tới event và `configured_handler` nối từ event tới cấu hình xử lý. Cạnh cấu hình chưa chứng minh thông báo sẽ gửi hoặc Script Action sẽ chạy.
- Các khả năng chưa hoàn tất gồm dot-walk nhiều bước, Flow Designer, Workflow, Data Lookup, SLA, Catalog Client Script và Catalog UI Policy. Cần fixture theo release, trường bắt buộc, chính sách đọc code và xác minh đích qua từng bước trước khi mở rộng.

## Kiểm chứng tiếp theo

Trên bản sao PostgreSQL, đo cùng truy vấn theo revision với và không có tài liệu, thêm mapping, lịch sử nhiều phiên bản, bảng hub và tên trường phổ biến. Ghi số ứng viên, số hàng sau chiếu, bộ đệm, thời gian p50/p95 và số lần vượt hạn mức. So sánh ID cạnh, bằng chứng, khoảng thiếu và endpoint khi thu hồi quyền. Chưa có cơ sở chọn ngưỡng số bảng hoặc cam kết mức tăng tốc.
