# Dựng đồ thị nội dung và phân giải thực thể

[Đọc chung từ 090](security.md#đọc-chung-trong-tenant) thay đổi phạm vi người xem. Các bằng chứng vẫn phải khớp phiên bản, trường và phạm vi nguồn.

[Đọc Graph đã xuất bản trong GitHub Copilot](../guides/copilot-graph.md)

### Phân tích bảng với structure-v6

[Đánh giá phạm vi, giới hạn và việc cần kiểm chứng](../archive/graph-analysis-review.md)

Trong Graph, chọn bảng theo tên kỹ thuật rồi mở Theo trường, Thứ tự, Lời gọi, Xung đột, Chất lượng hoặc Thay đổi. Danh sách gợi ý xếp tối đa 100 trường theo số quan hệ. Khi so sánh, nhập revision cũ thuộc cùng nguồn và epoch. Kết quả giới hạn ở dữ liệu còn đọc được tại từng mốc. Thay đổi quyền có thể làm thay đổi số lượng. Phần chi tiết lấy mẫu 12 đối tượng thay đổi và tối đa 6 trường mỗi đối tượng, kể cả trường chỉ thấy ở một mốc. Với mã nguồn và biểu thức, giao diện chỉ báo đã thay đổi.

Khi có `fields`, `/graph/analyze` mặc định xét cả bảng con. Đặt `include_descendants: false` để chỉ xét bảng và tổ tiên. Định nghĩa gần nhất được phân giải trước khi lọc quyền. Nếu không được đọc, hệ thống không tự thay nó bằng định nghĩa cha. Đối tượng có cờ `descendant` hoặc `cross_table` được liệt kê riêng về mặt ngữ nghĩa, không cộng vào tổng số Business Rule áp dụng trực tiếp. Trường `view` nhận `order`, `calls` hoặc `conflicts`. Dùng `next_offset` để xem tiếp.

Trong **Tài liệu riêng**, quản trị viên sở hữu tài liệu có thể chọn **Ánh xạ** rồi chọn nguồn ServiceNow đang hoạt động mà mình được đọc và nhập mã phê duyệt. Mở snapshot mới chứa cả hai nguồn. Cú pháp Markdown `[[incident.priority]]` dùng cùng cơ chế phân giải với `lake://mapped/field/incident.priority`. Tệp đã nhập trước khi nâng cấp cần được nhập lại để phân tích cú pháp mới. Trường hợp nhiều nguồn cùng khớp vẫn được báo mơ hồ.

### Dựng lại chỉ mục

[scripts/reindex-rules.ts](../../scripts/reindex-rules.ts) mặc định dùng Docker. Với ITSM Core trên Native, chạy trong thư mục repo **bên trong devbox** khi PostgreSQL đang chạy. Thay `REVISION` bằng số phiên bản của nguồn từ `pnpm native:status`.

```bash
export PATH="$PWD/.itsm/runtime/usr/bin:$PATH"
source_id=$(node -p "require('./.itsm/private/identity.json').source")
node scripts/reindex-rules.ts "$source_id" REVISION --native --all
```

Cờ `--native` dùng socket PostgreSQL trong `.itsm/pg`, chủ sở hữu ITSM và kho object cục bộ. Khi chạy `--all`, số phiên bản hoạt động dùng extractor mới phải bằng số tài nguyên đã xử lý trước khi commit. Mở snapshot mới sau khi hoàn tất.

Khởi động bản mới để áp dụng các migration đến 090 trước khi dựng lại chỉ mục. Thêm `--all` cuối lệnh dưới đây để xử lý mọi tài nguyên đang hoạt động theo lô 128 khi nâng cấp bộ phân tích. Thêm `--force` để tính lại cả bản ghi đã dùng cùng phiên bản extractor. Chờ đồng bộ hoàn tất và dùng đúng revision hiện tại. Lệnh không tải dữ liệu từ PDI. Nếu thay đổi phạm vi đồng bộ, hãy duyệt lại cấu hình nguồn và đồng bộ các trường mới.

Khi xuất bản `sys_script`, hệ thống phân tích thêm `filter_condition` để tạo cạnh đọc và `template` để tạo cạnh ghi. Với dot-walk, Graph chỉ gắn trường đầu tiên trên bảng nhận. Vế phải thông thường là giá trị, chỉ các toán tử so sánh trường được hỗ trợ mới tạo thêm cạnh đọc. Bộ phân tích không chạy JavaScript trong giá trị. Cú pháp chưa nhận diện, giá trị JavaScript và giới hạn phân tích được đánh dấu chẩn đoán. Các quyền trên `collection` và trường chứa biểu thức phải cùng được cấp. Cạnh lưu locator của mệnh đề và dùng cơ chế phân giải bảng cha, kiểm tra quyền như cạnh mã nguồn.

Trên bản Docker cá nhân, dùng `docker exec lake-personal-app-1 node scripts/reindex-rules.ts SOURCE_UUID REVISION` với ID nguồn và revision đã xuất bản. Lệnh chạy trong giao dịch có khóa nguồn, kiểm tra phiên bản và checksum nội dung, chỉ cập nhật chỉ mục Business Rule cần đổi. Nếu kiểm tra số rule thất bại thì giao dịch hoàn tác. Báo cáo đếm rule đã lập chỉ mục, rule có bằng chứng lọc, số tham chiếu đọc, ghi và số chẩn đoán điều kiện. Các số này chưa phản ánh số cạnh sau lọc quyền và phân giải. Hãy mở snapshot mới sau khi dựng lại.

Lệnh dùng dữ liệu có sẵn và không gọi PDI. Bản cũ thiếu `advanced`, `template` hoặc `abort_action` cần chạy backend mới, cập nhật lựa chọn trường trên kết nối và đồng bộ đầy đủ trước khi đánh giá hành động khai báo. Không suy ra một rule không ghi gì chỉ vì script rỗng. Đối chiếu [ví dụ XML sys_script](https://gist.github.com/asimpkin/40613887eb22081f45cc97bea9075dac) khi kiểm tra các trường cấu hình.

[Chỉ mục](../README.md) · [Mô hình lưu](data-model.md) · [Xử lý nội dung](processing.md) · [Truy vấn](retrieval.md) · [Giao diện](../guides/content-graph.md)

P3 cung cấp phiên bản nguồn có quyền và locator. P4 biến chúng thành nút, tham chiếu và khẳng định kiểm chứng được. P5 có thể bổ sung gợi ý. P6 trả đồ thị đã lọc. P7 thêm lớp riêng. Cài mới, kết nối thành công hoặc discovery xong đều chưa sinh nút. Quy tắc dưới đây dành cho backend mục tiêu, vượt phạm vi trình xem tệp cục bộ.

## 1. Mỗi nút đại diện cho điều gì?

Dùng **R** cho khóa (tenant, source, epoch, resource_id), **V** cho R kèm version_id. PostgreSQL lưu cạnh giữa hai R, gắn V của chủ khẳng định và từng bằng chứng. Trên API, dùng ID mờ cùng snapshot. Nhãn, URI và tên kỹ thuật đều có thể đổi.

| Nhóm | Loại nút và khóa ngoài trong source | Điều kiện tạo |
|---|---|---|
| Tài liệu | document theo document_id, section theo document_id và anchor bền, bảng hoặc mục JSON theo khóa do schema khai báo | Có dữ liệu thật đã publish. Không có anchor bền thì dùng đường cấu trúc có thứ tự trong phiên bản, không tự nhận diện lại sau khi di chuyển |
| Metadata ServiceNow | table, field, choice, business_rule, acl và các kind trong [danh sách collector](../contracts/connectors/servicenow.md) theo bảng metadata và sys_id trong instance được chọn | Chỉ tạo loại và thuộc tính đã duyệt và đọc được. Table.name, table.element và nhãn dịch là alias theo namespace |
| Khái niệm chuẩn | concept theo ID trong nguồn thuật ngữ có chủ sở hữu, định nghĩa, phạm vi áp dụng và trạng thái phê duyệt | Chỉ sau khi nhập mục từ được duyệt. Thiếu từ điển thì vẫn chạy đầy đủ với đối tượng gốc |
| Lớp cá nhân | note, bookmark hoặc chủ của manual_edge trong source riêng | Do chủ sở hữu tạo, tắt mặc định khi phân tích tác động chung |
| Mở rộng | symbol theo file, phạm vi và chữ ký, endpoint theo dịch vụ, phương thức và route, skill theo ID gói và tên khai báo | Chỉ bật khi có adapter, parser, chính sách và kiểm thử tương ứng |

**Khái niệm và hiện thân.** Hai trường cùng tên ở hai instance vẫn có R, quyền, trạng thái và lịch sử riêng. Có thể nối mỗi trường tới cùng concept bằng quan hệ `represents` khi có ánh xạ đã duyệt. Không suy ra hai trường thay thế được nhau, không truyền cạnh đọc/ghi hay quyền qua concept. Đổi định nghĩa phải xét lại ánh xạ. Tách hoặc gộp mục từ bằng bản mới và quan hệ lịch sử có chứng cứ, giữ các pin cũ. Một source không có concept vẫn có thể được hai tài liệu cùng trỏ tới.

## 2. Từ cấu trúc đến ngữ nghĩa

1. **Cây cấu trúc** do parser có phiên bản sinh ra. Mỗi node nội bộ có loại, đường cha, thứ tự, span gốc và nhãn đã lọc. Markdown dùng cây heading, đoạn, bảng, link và code fence. TXT giữ đoạn và dòng. JSON giữ object, key, array và JSON Pointer. Parser metadata đọc trường đã cấp phép. Không biến mỗi token, leaf JSON hay cửa sổ embedding thành nút.
2. **Cây cú pháp trừu tượng (AST)** chỉ dành cho ngôn ngữ đã hỗ trợ. Phân tích tĩnh trong sandbox, có hạn kích thước, độ sâu và thời gian. Theo dõi biến, scope, kiểu receiver, gán lại, literal và vị trí đọc/ghi. Không chạy script, macro hay skill. Lỗi parser chỉ cho phép hiển thị phần văn bản an toàn và báo thiếu coverage quan hệ.
3. **Đồ thị miền** chọn thực thể có ích từ hai lớp trên. Mỗi extractor công bố phiên bản, loại đầu vào, loại đầu ra, cặp kiểu đầu mút, rule ID, locator bắt buộc, projection dùng tính hash và mức coverage. Từ chối loại chưa đăng ký. Không suy ra hành vi từ comment, chuỗi ví dụ, tên giống nhau hay thứ tự hai đoạn.

| Chủ thể → đích | Quan hệ | Bằng chứng và cách dùng |
|---|---|---|
| document → section, section → section | contains | Cha trực tiếp trong cây, kiểm tra không chu trình. Dùng điều hướng |
| table → field, field → choice | defines, has_choice | Khai báo dictionary hoặc khóa choice gồm bảng, phần tử, ngôn ngữ và giá trị. Phân biệt giá trị với nhãn |
| table → table, field → table | extends, references | Khai báo kế thừa hoặc reference có đích duy nhất. Giới hạn 16 bước kế thừa, báo chu trình |
| business_rule → table, acl → table hoặc field | applies_to, governs | Đích cấu hình cụ thể. Wildcard chưa triển khai giữ nguyên biểu thức. Đồ thị ACL không tự quyết định quyền của người đọc |
| business_rule hoặc script → field | reads, writes | Chỉ khi ngữ cảnh bảng và đường truy cập xác định được. Phép cập nhật có thể cần cả hai cạnh với cùng span. Chỉ phản ánh khả năng tĩnh |
| section hoặc document → document, section, table, field | references, documents | Tham chiếu rõ ràng chỉ chứng minh việc dẫn nguồn. Dùng documents khi tác giả khai báo phạm vi mô tả và được xác nhận |
| đối tượng → concept, tài liệu mới → tài liệu cũ | represents, supersedes | Cần bản ánh xạ hoặc tuyên bố thay thế có thẩm quyền. Không tự đổi pin |
| hai đối tượng được phép | related | method là mentions hoặc similar_to. Chỉ hiển thị khi bật gợi ý, không dùng kết luận tác động |

Các kiểu mở rộng và hướng duyệt nằm trong [từ điển truy vấn](retrieval.md). Một đường có thể trộn quan hệ cấu trúc, tài liệu và mã. Trả từng bước với loại và phương pháp riêng. Không suy diễn quan hệ bắc cầu giữa hai đầu đường.

## 3. Phân giải liên kết

Lưu reference_candidate theo V, locator, namespace và digest khóa tra. Namespace ràng buộc loại đích, source hoặc tập source được phép ánh xạ, instance, ngôn ngữ nếu cần và phiên bản chuẩn hóa. Chỉ xử lý trong miền được phép. Trước khi tìm theo tên phải có inventory đủ cho phạm vi phân giải.

| Đầu vào | Cách tra | Khi không chắc chắn |
|---|---|---|
| Link Markdown giữa hai file | Phân giải đường tương đối trên manifest thư viện của bản nhập. Chuẩn hóa Unicode, dấu phân cách và escape đúng một lần, chặn thoát root. Khớp chính xác file rồi anchor theo parser của đích | Không tải URL. Thiếu anchor thì giữ tham chiếu chưa giải, không tự chuyển sang cả file |
| TXT hoặc JSON | Nhận URI theo registry, ID đích có namespace, hoặc trường liên kết theo schema đã đăng ký. JSON Pointer xử lý escape ~0 và ~1. Đường dẫn trong chuỗi thường chỉ là ứng viên | Không coi mọi chuỗi, mọi key tên id hoặc mọi URL là tài liệu nội bộ |
| Tài liệu → field ServiceNow | Ưu tiên liên kết tới bản ghi dictionary có instance, tên bảng metadata và sys_id. Với tên đủ bảng.phần_tử, yêu cầu ánh xạ thư viện → instance đã duyệt, tra dictionary đúng bảng rồi các bảng cha, xét override | Thiếu mapping, metadata bị che, hai namespace cùng khớp hoặc có override chưa hỗ trợ thì không chọn đại. Không nối bằng nhãn hiển thị |
| Script → field | Chỉ theo receiver gắn được với bảng khai báo. Với chuỗi reference, kiểm tra từng dictionary và table đích, giữ dependency cho từng bước | Tên thuộc tính tính lúc chạy, receiver mơ hồ hay bảng chưa đọc được thì lưu vị trí chưa giải |

Quy tắc quyết định theo thứ tự ID gốc, địa chỉ chuẩn có phạm vi, tên kỹ thuật đủ định tính, rồi alias. Không giảm cấp khi ID rõ ràng mâu thuẫn với tên. Một đích có chứng cứ đầy đủ cho phép tạo cạnh. Không có đích thì unresolved. Nhiều đích thì ambiguous. Giới hạn 32 ứng viên mỗi khóa, vượt ngưỡng cũng coi là mơ hồ. Không tự chọn một đích chỉ vì các đích khác bị ACL che. Người đọc chỉ thấy thông tin của chính tài liệu họ có quyền đọc, không thấy tên hoặc số đích bị loại.

## 4. Phát hành và sửa cạnh

- Mỗi cạnh lưu loại, hai R, V chủ sở hữu, method, confidence, extractor, danh sách bằng chứng bắt buộc và dependency. Mỗi bằng chứng có V, locator gốc và SHA-256 của phần được trích theo phiên bản chuẩn hóa. Mỗi dependency chỉ định V chính xác hoặc R với tên projection có phiên bản và digest. Bao gồm nguồn ánh xạ, từng bước kế thừa và quy tắc phân giải đã dùng.
- Đặt confidence bằng 1 cho quan hệ được kiểm chứng trực tiếp theo quy tắc của nó. Giá trị này chỉ xác nhận điều extractor quan sát. Phân loại xác định, do người duyệt, cá nhân hay suy luận bằng method. Với suy luận, lưu điểm thô và profile trong bằng chứng xử lý, chỉ ghi confidence sau hiệu chỉnh trên tập đã gán nhãn. Chưa hiệu chỉnh thì giữ ứng viên ngoài edges. Không nâng hạng thành fact bằng ngưỡng.
- Băm tuần tự hóa chuẩn có phân cách độ dài của loại, method, hai R, V chủ, phiên bản rule, tập bằng chứng và dependency đã sắp xếp, cùng thế hệ làm giàu nếu có. Replay cùng đầu vào giữ nguyên edge_id. Chứng cứ độc lập tạo khẳng định riêng. Gộp khi đọc sau khi kiểm tra quyền từng khẳng định.
- Khi thay V, dùng chỉ mục ngược trên edge_evidence, edge_dependencies và reference_candidates để lập tập xử lý. Đối chiếu cả alias cũ và mới, kể cả tham chiếu đã giải nay trở thành mơ hồ. Worker nhận lô tối đa 500 reference theo khóa tăng dần, lưu cursor, gộp job trùng và đánh dấu coverage thiếu tới khi hoàn tất.
- Cạnh cùng lần xuất bản được ghi cùng manifest. Khi một nguồn khác đổi sau đó, kiểm tra lại **ngay lúc đọc** mọi V, fingerprint, điều kiện duy nhất và quyền theo snapshot. Nếu chưa chứng minh được thì ẩn. Đối soát muộn tạo thế hệ enrichment mới của nguồn chủ và đóng khoảng cũ, giữ nguyên revision nội dung và method. Ghim cũ không thấy cạnh mới. Không sửa văn bản, không embed lại nếu chuỗi đầu vào giữ nguyên.

**Đường kiểm thử xuyên nguồn.** Sau khi người dùng nhập hai tài liệu có link tương đối và tài liệu thứ hai nêu một trường kỹ thuật, kiểm tra được hai bước dẫn nguồn và hai locator riêng. Đổi tên trường nhưng giữ sys_id phải làm mất liên kết dựa trên tên cũ ở bản mới. Liên kết dựa trên ID vẫn có thể hợp lệ. Gỡ quyền tài liệu giữa phải làm mất cả đường, kể cả khi duyệt ngược. Thử thêm trường cùng tên ở instance khác, xóa đích, tái nhập và chạy cùng job hai lần. So toàn bộ tập cạnh với kết quả dựng lại từ đầu ở cùng mốc và cùng chính sách.
