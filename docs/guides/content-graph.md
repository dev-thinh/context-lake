# Đồ thị nội dung và Graph Explorer

Nếu đang dùng ứng dụng Docker hoặc Native, xem [thao tác chọn nhiều nút, phím tắt, lưu góc nhìn và hỏi AI](graph-ai.md). Bản HTML ngoại tuyến chỉ xử lý tệp trong tab.

[Chỉ mục](../README.md) · [Mở giao diện cục bộ](../../explorer/index.html) · [Đặc tả truy vấn](../engineering/retrieval.md) · [P4 · Dựng graph](../archive/phases/P4.md) · [P6 · UI](../archive/phases/P6.md)

## 1. Hệ thống mới bắt đầu từ đâu?

**Cài mới có 0 nguồn nội dung, 0 tài liệu, 0 node và 0 cạnh.** Hệ thống có thể có tài khoản quản trị, workspace rỗng, danh sách connector hỗ trợ, schema, bộ từ vựng quan hệ và chính sách mặc định. Tất cả là cấu hình điều khiển. Không tự đưa chúng lên đồ thị. Catalog chỉ sinh nội dung khi quản trị viên thực sự đăng ký và xuất bản một gói dữ liệu.

Giao diện chính biểu diễn **các đối tượng bên trong dữ liệu và quan hệ giữa chúng**. Tenant, worker, PostgreSQL, pipeline, queue và quy trình đồng bộ thuộc [kiến trúc triển khai](../engineering/architecture.md). Chúng không xuất hiện như node chỉ vì sản phẩm đang dùng chúng. Tên nguồn là bộ lọc và thông tin xuất xứ. Một khái niệm như database chỉ trở thành node khi nội dung được nhập thực sự mô tả đối tượng đó.

| Tình trạng | Nội dung hiển thị | Hành động chính |
|---|---|---|
| Chưa có dữ liệu được phép | Trang trống, không số liệu giả hay node minh họa | Thêm file hoặc đăng ký nguồn theo quyền |
| Đang nhập lần đầu | Trạng thái tác vụ, số phần đã xử lý, phần lỗi được phép biết | Xem tiến độ, thử lại phần lỗi |
| Có một tài liệu không liên kết | Một node tài liệu và các mục thực sự tìm thấy | Đọc nội dung, thêm ghi chú, nhập nguồn khác |
| Có nhiều nguồn | Tìm theo nội dung, chọn loại node và quan hệ, mở lân cận | Kiểm tra đoạn gốc, đường đi và phạm vi áp dụng |
| Bộ lọc rỗng | Không có kết quả trong bộ lọc | Xóa bộ lọc. Không yêu cầu nhập lại |
| Lỗi quyền hoặc mất kết nối | Thông báo phù hợp, ẩn dữ liệu không thể xác minh quyền | Xác thực lại hoặc liên hệ chủ nguồn |

Trong bản production, một lần đăng ký kết nối thành công chưa tạo bất kỳ fact nào. Chỉ dữ liệu thật đã kiểm tra và publish mới có thể tìm thấy. Không tạo tài liệu, tên bảng, quan hệ hoặc dữ liệu mẫu để làm đầy màn hình.

## 2. Dữ liệu nào tạo thành node?

| Nguồn và mức chi tiết | Node nội dung | Quan hệ có căn cứ |
|---|---|---|
| Tài liệu, wiki | Tài liệu, chương, mục, bảng có định danh, thuật ngữ đã xác nhận | Tài liệu chứa mục, mục dẫn tài liệu khác, bản mới thay bản cũ nếu có khai báo |
| Nguồn cấu hình | Bảng, trường, choice, rule, ACL, policy, script được phép | Bảng định nghĩa trường, rule đọc hoặc ghi trường, ACL điều chỉnh đối tượng |
| Mã nguồn và hợp đồng | File, function, class, endpoint, schema, thuộc tính | Định nghĩa, import, gọi, tham chiếu schema |
| Ticket và yêu cầu | Ticket, tiêu chí nghiệm thu, comment có quyền riêng | Liên kết ticket, trích dẫn quy định, đề cập đối tượng đã phân giải |
| Tri thức riêng | Ghi chú, bookmark và quan hệ do người dùng xác nhận | Tham chiếu có owner, hiệu lực phụ thuộc quyền hiện tại |

Một chunk embedding là đơn vị tính toán. Mặc định neo bằng chứng vào đoạn văn hoặc vị trí gốc. Không tạo một node hiển thị cho từng cửa sổ token chồng lấn. Tài nguyên chưa có quan hệ vẫn được tìm và mở. Có thể nhập và dùng riêng biệt bất kỳ loại nguồn nào.

## 3. Ví dụ giả định sau khi có dữ liệu

Sơ đồ sau dùng để kiểm thử đặc tả. Có thể thay tài liệu PDF bằng Markdown ở pilot. Nó không được nạp vào hệ thống hoặc UI. Tên bảng, rule và đoạn trích là ví dụ giả định của một tổ chức, không khẳng định cấu hình mặc định của ServiceNow.

```mermaid
flowchart LR
  subgraph C["Dữ liệu cấu hình được nhập"]
    T["Bảng incident"] -->|defines| F["Trường incident.priority"]
    R["Rule tính ưu tiên"] -->|reads| I["Trường incident.impact"]
    R -->|reads| U["Trường incident.urgency"]
    R -->|writes| F
    A["Điều kiện quyền ghi"] -->|governs| F
  end
  subgraph D["Nội dung tài liệu được nhập"]
    M["Ma trận ưu tiên v2"] -->|contains| S["Mục 3.2 · Mức khẩn cấp"]
    M -->|supersedes| V["Ma trận ưu tiên v1"]
    P["Quy trình xử lý sự cố"] -->|references| M
    P -->|references| L["Cam kết SLA"]
  end
  S -->|documents| F
  S -->|references| U
  P -->|references| R
```

Khi chọn **incident.priority**, người dùng thấy bảng định nghĩa, rule ghi giá trị, quy tắc quyền liên quan và mục 3.2. Chọn cạnh documents phải mở được tên tài liệu, nội dung trích, phiên bản, locator và lý do ánh xạ tới trường này. Mở rộng từ mục 3.2 về tài liệu cha rồi xem các tài liệu tham chiếu tới nó. Nếu chỉ nhập hai tài liệu, đồ thị chỉ có nội dung thực của hai tài liệu đó. Không tự tạo record ServiceNow từ một lần nhắc tên.

## 4. Cách nối dữ liệu

1. **Phân tích cấu trúc.** Adapter trả ID gốc, nguồn, phiên bản, loại đối tượng, thuộc tính được phép và locator. Parser tài liệu xác định cấu trúc theo tiêu đề và liên kết. Parser miền nhận diện quan hệ xác định theo schema hoặc cú pháp đã kiểm chứng.
2. **Lập bảng tra cứu.** Tạo alias có ngữ cảnh gồm provider, source, loại, không gian tên và tên chuẩn. Với record đổi tên, ưu tiên ID gốc bền. Không suy ra hai đối tượng là một chỉ vì trùng tên.
3. **Phân giải tham chiếu.** Liên kết rõ, ID gốc, tên đầy đủ trong phạm vi đã xác định được ưu tiên. Nếu hai nguồn cùng có incident.priority, cần đích cụ thể hoặc ánh xạ được duyệt. Giữ tham chiếu chưa xác định để xử lý lại khi có nguồn mới. Không đưa node ngoài quyền vào gợi ý.
4. **Lưu bằng chứng.** Quan hệ có hướng, loại, phiên bản hai đầu thích hợp, locator, phương pháp trích, phiên bản extractor, phạm vi quyền và mức tin cậy. Một câu nhắc tên chỉ đủ tạo references hoặc gợi ý. documents, writes và supersedes cần bằng chứng mạnh hơn.
5. **Suy luận tùy chọn.** Similarity chỉ tạo đề xuất có nhãn và ngân sách. Người dùng thêm liên kết riêng không làm nó thành sự thật chung. Công bố quan hệ đã xác nhận cần người có thẩm quyền và lịch sử phê duyệt.
6. **Cập nhật.** Khi sửa đoạn, chỉ tính lại quan hệ mà đoạn đó cung cấp bằng chứng. Khi một bằng chứng mất hiệu lực, giữ cạnh nếu còn bằng chứng khác đủ mạnh và người đọc có quyền xem. Khi xóa hoặc thu hồi quyền, loại ngay đường đi không còn hợp lệ.

### Các tình huống cần trả lời đúng

| Câu hỏi | Chiến lược |
|---|---|
| Tài liệu nào giải thích field này? | Duyệt ngược documents và references, nhóm theo tài liệu cha, hiển thị từng đoạn |
| Hai tài liệu có quan hệ gì? | Kiểm tra liên kết trực tiếp, phiên bản, trích dẫn, đường qua một thực thể chung. Ghi rõ khi quan hệ gián tiếp |
| Rule nào ghi giá trị? | Duyệt ngược writes có căn cứ. Tách việc có câu lệnh ghi khỏi việc rule thực sự chạy |
| Nếu đổi field thì xem lại tài liệu nào? | Tập hợp cạnh ngược từ field, mở tới section và tài liệu cha. Nêu scope, phần thiếu và lý do dừng |
| Tại sao hệ thống nối hai đối tượng? | Chọn cạnh xem hướng, loại, bằng chứng, cách trích và phiên bản, kể cả khi có nhiều căn cứ |

## 5. Hợp đồng tương tác UI production

- **Bên trái** chọn workspace và nguồn được phép, loại nội dung và loại quan hệ, danh sách kết quả. Không yêu cầu chọn instance để đọc tài liệu riêng.
- **Trung tâm** chỉ dựng phần graph có thể đọc, lấy lân cận 1 bước trước. Hỗ trợ kéo, zoom, vừa khung, mở thêm, thu gọn, điều hướng lịch sử và chuyển sang danh sách bằng bàn phím. Cạnh có hướng, nhãn và kiểu nét để phân biệt kể cả khi không nhận màu.
- **Bên phải** hiển thị thuộc tính được phép và nội dung theo loại, phiên bản, nguồn, trạng thái xác minh và danh sách liên kết vào/ra. Chọn cạnh mở bằng chứng hai đầu, đoạn trích và lịch sử hiệu lực được phép.
- **Thao tác người dùng** lưu góc nhìn, đánh dấu, tạo và gỡ liên kết riêng. Kéo nút chỉ đổi bố cục. Thao tác không được sửa bản ghi nguồn. Sửa dữ kiện chính thức qua quy trình quản trị nguồn.
- **Độ mới** giữ nguyên snapshot khi đang xem và báo khi có phiên bản mới. Khi làm mới, giữ node theo ID bền nếu còn quyền. Nếu quyền bị thu hồi, loại node và đường đi liên quan ngay khi nhận sự kiện hoặc khi request kế tiếp phát hiện.
- **Dữ liệu lớn** dùng giới hạn của [API](../contracts/api.md), trình bày phần bị cắt và cách tiếp tục. Không tải toàn bộ tenant xuống browser để tự lọc.

## 6. Bản cục bộ đi kèm

**Trao đổi JSON.** [Explorer](../../explorer/graph.js) đọc và xuất cạnh có đầu mút `a`, `b` trong bundle context-lake-local-1. [Bộ nhập trên server](../../src/documents/parse.ts) đọc `source` hoặc `from` và `target` hoặc `to`. Khi chuyển tệp có cạnh sang ứng dụng web, ánh xạ `a` thành `source`, `b` thành `target` và kiểm tra lại ID cùng loại cạnh. Không mặc định các trường proof và soft được giữ nguyên. Chỉ mở bundle từ nguồn tin cậy và kiểm tra nội dung trước khi chia sẻ.

Mở [explorer/index.html](../../explorer/index.html) bằng trình duyệt. Không cần server. Kéo thả hoặc chọn tệp của bạn. Chưa chọn tệp thì màn hình trống. Không có kết nối tới Git, wiki, ServiceNow hoặc model. Mọi dữ liệu chỉ nằm trong bộ nhớ của tab cho tới khi xóa phiên hoặc tải lại.

| Đầu vào | Hành vi thực tế |
|---|---|
| .md | Một node tài liệu, các heading ATX từ # tới ###### tạo cây mục. Đọc liên kết dạng `[nhãn](../tên-tệp)` và tham chiếu ngoặc vuông kép. Không theo URL ngoài |
| .txt | Một node tài liệu, tìm tham chiếu rõ trong văn bản |
| .json | Mảng object, một object hoặc object có result dạng mảng tạo các node bản ghi. Dùng name.element khi có, ID hoặc tên làm alias |
| .json có nodes và edges | Nạp quan hệ đã khai báo. Mỗi node cần id duy nhất trong file. Mỗi cạnh dùng a, b, type, proof và soft tùy chọn |
 
Chỉ nối khi đích trong tập đã nhập khớp duy nhất. Ví dụ một file nhắc `[[incident.priority]]` có thể nối tới record JSON có name và element phù hợp sau khi nhập record ấy. Không tự suy đoán quan hệ nghiệp vụ từ file JSON phẳng. Có thể tạo liên kết trong phiên bằng cách chọn một nút rồi bấm **Tạo liên kết riêng**. Muốn bỏ, chọn cạnh riêng rồi bấm **Gỡ liên kết riêng**.

**Giới hạn bản cục bộ.** Tối đa 30 tệp, tổng 2 MB, 100 node, 200 cạnh nhập. Tên file không được trùng. Không phải parser Markdown đầy đủ. Trích đoạn trên bảng chi tiết giới hạn 3.500 ký tự. Đường đi cục bộ tìm hai chiều trên các cạnh đang hiện. Chức năng xuất JSON ghi cả nội dung node đang hiển thị, bỏ qua ghi chú và cạnh riêng. Chỉ mở file bạn có quyền sử dụng, cẩn trọng với file xuất chứa nội dung nhạy cảm. Không có đăng nhập, xử lý quyền đa người, lưu bền hoặc tự đồng bộ trong bản cục bộ.

## 7. Ca nghiệm thu bổ sung

- **DG0** — Cài mới, không seed, mở màn hình trống và API trả tập rỗng. Chỉ tạo connection vẫn chưa có node.
- **DG1** — Nhập file A có hai mục và link tới file B chưa có. Không tạo node B giả. Nhập B sau đó tạo đúng liên kết với locator, không embedding lại A.
- **DG2** — Nhập hai nguồn có tên field giống nhau. Không chọn đích tùy ý. Sau khi gắn phạm vi rõ, chọn cạnh xem đúng chứng cứ.
- **DG3** — Một cạnh có bằng chứng riêng và chung. Thu hồi một bằng chứng, kiểm tra lại quyền và lý do hiển thị trên mọi đường đọc.
- **DG4** — Không có dữ liệu cấu hình nào, chỉ nhập tài liệu. Tìm đường và duyệt mục vẫn hoạt động. Thử ngược lại chỉ với record.
- **DG5** — Xóa dữ liệu cuối cùng, vô hiệu view và cache liên quan, UI trở lại trạng thái trống. Không nạp dữ liệu thay thế.
