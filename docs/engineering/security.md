# Bảo mật và vòng đời dữ liệu

## Đọc chung trong tenant

Từ [migration 090](../../db/migrations/090_shared_graph.sql), tài khoản đã xác thực, chưa khóa cùng tenant có thể đọc graph của mọi nguồn đang hoạt động, gắn vào workspace chung. API, web và MCP áp dụng cùng quy tắc. Thành viên khác workspace cũng đọc được. Đánh giá lại các nguồn đã gắn trước khi nâng cấp, đặc biệt script ServiceNow và tài liệu đã duyệt chia sẻ.

- Một trường được đọc chung khi có ít nhất một người được phép đọc trường đó trong ACL lúc công bố và ít nhất một người trong ACL hiện hành. Hai người có thể khác nhau. Vẫn kiểm tra trạng thái bản ghi, hiệu lực ACL, epoch, phiên bản và kết nối. Quyết định PDI cá nhân không còn là điều kiện đọc graph chung.
- Gỡ quyền read của một người hoặc loại họ khỏi workspace không thu hồi quyền đọc chung. Muốn dừng chia sẻ nguồn, gỡ khỏi tất cả workspace chung hoặc ngừng nguồn. Khóa tài khoản để chặn tài khoản đó. Không đưa dữ liệu cần phân quyền riêng vào nguồn chung.
- Tài liệu cá nhân gốc, ghi chú, tệp phiên và dữ liệu developer riêng vẫn theo chủ sở hữu hoặc quyết định riêng. RLS tenant và kiểm tra danh tính, quyền đồng bộ, ghi, quản trị và duyệt chia sẻ vẫn áp dụng. Không chia sẻ link đăng nhập của chủ máy.
- [API](../../src/http/v1.ts) bật chế độ đọc trong giao dịch và kiểm tra lại snapshot trước khi trả kết quả. Worker, thao tác ghi và công cụ SQL trực tiếp vẫn dùng ràng buộc riêng. Các yêu cầu bên dưới về cấp quyền từng người mô tả thiết kế phân quyền ban đầu khi áp dụng cho graph chung.

[Xác thực hiện tại](../contracts/api.md) dùng JWT Bearer và X-Tenant-Id. Kiểm tra Origin trong [server](../../src/runtime/server.ts) áp dụng khi có header. Cookie và CSRF dưới đây là yêu cầu cho phiên web dự kiến. Bảo vệ link đăng nhập, tránh sao chép token vào log. [Kiểm kê RLS](data-model.md) và đối chiếu quyền thật trước khi nghiệm thu. Nhật ký hiện có chưa chứng minh đã bao phủ mọi lần đọc và từ chối truy cập.

## Bản triển khai P8–P17

Khi phân giải lại, hệ thống kiểm tra quyền hiện tại, trạng thái nguồn, quyết định truy cập và độ mới. Chỉ dùng lại thống kê và mã băm từ snapshot còn hạn cùng tenant, người dùng và phạm vi khớp. Mỗi snapshot mới có khóa ký riêng. Thay đổi ánh xạ làm mất hiệu lực snapshot cũ. Lệnh ghi bảo trì có trigger cần thiết lập đúng tenant và actor trong giao dịch.

[Ticket bằng chứng](../contracts/api.md) dùng HMAC-SHA256 ràng buộc snapshot, câu hỏi và toàn bộ danh sách trích đoạn theo thứ tự. Phần hội thoại trước và nhãn hiển thị nằm ngoài chữ ký. Kiểm tra quyền vẫn áp dụng khi dùng ticket. Không ghi khóa ký, ticket hoặc trích đoạn riêng vào nhật ký vận hành.

[Bộ tài liệu](../README.md) · [Mô hình dữ liệu](data-model.md) · [Tiếp nhận và đồng bộ](ingestion.md)

Tài liệu này quy định các điều kiện để mở quyền đọc, ghi và xử lý nền. Đối chiếu [đặc tả](../archive/specification.md), [kiến trúc](architecture.md) và [hợp đồng API](../contracts/api.md) khi triển khai. Các ca phủ định trong [kế hoạch kiểm thử](testing.md) là điều kiện phát hành.

## Quyết định quyền ở đâu?

**Source xác định tập dữ liệu được đồng bộ. Scope xác định phạm vi áp dụng quyền.** Một repo có thể phục vụ hai workspace qua hai grant. Một workspace có thể kết hợp repo, wiki và file cá nhân. Gỡ grant thứ nhất không xóa repo của workspace thứ hai. Thêm tham chiếu vào collection hay ghim một phiên bản không cấp thêm quyền.

1. Xác thực token, nơi cấp, đối tượng nhận, hạn và trạng thái phiên. Server xác định actor, tenant và quyền ủy nhiệm. Agent bị giới hạn bởi cả quyền của người gọi và quyền công cụ. Không nhận owner, vai trò hay danh sách nhóm từ nội dung yêu cầu. Phiên trình duyệt dùng cookie bảo mật phải kiểm tra nguồn và chống CSRF cho thao tác ghi.
2. Nạp mục tiêu thực trong tenant. Kiểm tra membership, hành động, scope, điều kiện workspace, owner, thời hạn và mọi lệnh cấm. Đối chiếu đường dẫn với chính đối tượng đích, kể cả thao tác xem tiến trình, refresh, chia sẻ hoặc xóa. ID khó đoán chỉ hỗ trợ định danh.
3. Với nguồn ngoài, giao quyền trên với phạm vi kết nối được duyệt và quyền tại nguồn của người dùng, đến cấp trang, bản ghi, trường hoặc đoạn khi cần. Với file nội bộ, dùng ACL tài liệu và giới hạn của phiên. Chỉ cho phép nếu **mọi điều kiện áp dụng đều có bằng chứng còn hiệu lực**.
4. Áp quyết định trước khi tìm kiếm, xếp hạng, đếm, tạo gợi ý hay duyệt từng bước graph. Kiểm tra lại trước khi trả nội dung, phát phần tiếp theo của luồng hoặc cho tải file. Nếu phiên bản quyền đã đổi trong lúc xử lý, hủy kết quả cũ và đánh giá lại. Trả tối thiểu dữ liệu cho mục đích yêu cầu.

| Hành động | Điều kiện bổ sung |
|---|---|
| Đọc, xem lịch sử, mở bằng chứng hoặc tải bản gốc | Được phép trên phiên bản được yêu cầu theo **quyền hiện tại**. Nếu đã lọc trường thì không cho lấy bản gốc chưa lọc |
| Tải lên, thay thế, xóa | Có quyền tương ứng trên đích. Mặc định riêng tư cho người gửi. Thay thế kiểm tra đúng owner, document và phiên bản cơ sở |
| Chia sẻ | Có quyền chia sẻ và quyền xuất bản ở đích. Kiểm tra nội dung, phạm vi người nhận, hạn và phê duyệt. Tạo bản nhóm đã duyệt với nguồn gốc rõ ràng. Các lần sửa riêng sau đó vẫn riêng tư |
| Quản lý kết nối, kích hoạt đồng bộ | Tách hai quyền. Worker chỉ lấy secret của kết nối đã ánh xạ với source trong job. Quản trị kết nối không tự cấp quyền đọc nội dung |
| Vận hành, điều tra | Chỉ xem số liệu và mã lỗi trong phạm vi được giao. Truy cập đặc biệt cần lý do, phê duyệt, hạn ngắn và nhật ký độc lập |

### Bằng chứng quyền tại nguồn

Chủ nguồn phải khai báo mô hình ACL và cách nhận biết thay đổi quyền trước khi bật connector. Có thể dùng tập con đã được chủ nguồn xác nhận chia sẻ đồng nhất cho đúng nhóm, bản sao ACL có cơ chế thu hồi và hạn hiệu lực đã kiểm chứng, hoặc kiểm tra trực tiếp theo danh tính người đọc. Mỗi quyết định gắn với miền quyền, đối tượng, phiên bản chính sách và thời điểm hết hiệu lực. Với quyền động mà không bảo đảm được tính hiện hành, phải kiểm tra trực tiếp hoặc loại phần đó khỏi pilot.

Tài khoản thu thập đọc được trang wiki không chứng minh B được đọc. Khi trang chuyển thư mục, webhook quyền bị mất, kết nối trả lỗi quyền hoặc không xác minh được nhóm, chặn phần bị ảnh hưởng ngay khi phát hiện và đối soát lại. Không suy ra xóa. Một lần kiểm tra độ mới của nội dung không gia hạn ACL. Nếu yêu cầu đích danh một mục bị ẩn, phản hồi công khai không phân biệt mục bị ẩn với mục không tồn tại. Nếu phụ thuộc kiểm tra quyền gặp sự cố, chỉ mô tả tình trạng chung trong phạm vi được phép. Không tiết lộ tên, số lượng hay danh sách bị lọc.

## Cách ly từ cơ sở dữ liệu đến giao diện

- **PostgreSQL.** Ràng buộc tenant trong khóa ngoại, gồm hai đầu cạnh, evidence và liên kết blob. Dùng vai trò chạy ứng dụng không sở hữu bảng, không có quyền vượt RLS. Bật và ép RLS trên dữ liệu tenant, kiểm soát cả hàng được đọc và hàng được ghi. Thiết lập ngữ cảnh giao dịch từ danh tính đã xác thực, thiếu ngữ cảnh thì từ chối. Chặn truy cập trực tiếp partition, view và hàm đặc quyền ngoài đường đã kiểm tra. Tách quyền nâng cấp schema, API và worker. Kiểm thử luân phiên tenant trên cùng kết nối.
- **Graph.** Cạnh chỉ hiện khi người đọc được phép thấy cả hai đầu, quan hệ và bằng chứng hỗ trợ. Nếu có nhiều bằng chứng độc lập, chỉ kết luận từ phần đủ chứng minh và được phép. Tính lại độ tin cậy, số lượng và cảnh báo từ phần đó. Không bắc cầu qua node bị ẩn. Không gửi toàn graph cho trình duyệt để lọc. Vị trí, kích thước node, gợi ý mở rộng, đường đi và thống kê chỉ dựa trên tập được phép.
- **Ví dụ.** A và B cùng đọc hợp đồng Git và hướng dẫn wiki. Chỉ ghi chú riêng của A nói rằng hai tài liệu mâu thuẫn. B thấy hai tài liệu, không thấy cạnh, cảnh báo hay số backlink phát sinh từ ghi chú. Nếu wiki sau đó thêm liên kết công khai, B có thể thấy cạnh với bằng chứng wiki. B vẫn không biết ghi chú tồn tại.
- **Dữ liệu dẫn xuất.** Tách hoặc loại trường hạn chế trước khi tạo snippet, FTS, tóm tắt, alias, vector và đầu vào model. Không dùng điểm hay vector được tính từ trường đã ẩn để xếp hạng cho B. Cô lập tập ứng viên theo miền quyền. Chỉ tái sử dụng trong miền được duyệt theo [chính sách chi phí](cost.md).
- **File và cache.** Kho object riêng, mã hóa khi lưu và truyền. Mở qua dịch vụ kiểm tra quyền trên resource và phiên bản còn sống. Không cấp URL tĩnh hay phát khóa lưu trữ cho client. Cache gắn tenant, actor, scope, phiên bản quyền, snapshot, bộ lọc và phiên bản xử lý. Kiểm tra quyền trước cache hit. Không dùng cache công cộng cho phản hồi cá nhân. Ràng buộc cursor với người đọc, ngữ cảnh, truy vấn, hạn và chữ ký hoặc mã tra cứu phía server.
- **Thu hồi.** Ghi thay đổi quyền, tăng phiên bản quyền và phát sự kiện vô hiệu hóa trong cùng giao dịch. Đọc trạng thái hiện hành từ nguồn nhất quán ở mọi request, kể cả snapshot ghim. Dừng luồng, gỡ dữ liệu cũ trên UI, xóa cache và kiểm tra lại job đang chờ. Dữ liệu đã tải xuống hoặc đã gửi vào hội thoại bên ngoài có thể còn tồn tại. Công bố giới hạn này trước khi gửi hoặc tải nội dung.

## Dữ liệu đầu vào không đáng tin

| Đường vào | Kiểm soát trước khi cho qua |
|---|---|
| Kết nối Git, wiki hoặc hệ thống khác | Chỉ cho endpoint, giao thức và cổng đã duyệt. Kiểm tra địa chỉ sau phân giải và mỗi chuyển hướng tại điểm kết nối. Chặn metadata, loopback và mạng nội bộ ngoài danh sách cho phép. Giới hạn egress, thời gian và byte. Không chạy hook, checkout thực thi, tải submodule, symlink hay URL nhúng tự động |
| Webhook | Xác minh chữ ký trên thân gốc theo hợp đồng nhà cung cấp, giới hạn thời gian và chống phát lại. Ánh xạ kết nối ở server, lưu bền vững ID sự kiện duy nhất trước xác nhận. Đọc lại nguồn. Không tin tenant hay ACL trong payload |
| File | Giữ trước quota, stream vào vùng cách ly có hạn dùng, so loại thật với định dạng hỗ trợ. Giới hạn byte, số file, độ sâu, tỷ lệ giải nén, trang, CPU, RAM và thời gian. Chặn đường dẫn thoát thư mục. Cô lập parser không mạng, không secret, thư mục tạm riêng. Từ chối file mã hóa không kiểm tra được, macro và định dạng chưa hỗ trợ |
| Nội dung trích xuất | Quét dữ liệu nhạy cảm trước khi lập chỉ mục, ghi log hoặc gọi dịch vụ ngoài. Nếu không quét được thì giữ cách ly hoặc từ chối. Không thay bản hợp lệ bằng bản lỗi. OCR và model ngoài cần duyệt riêng về trường dữ liệu, vùng xử lý và lưu giữ |
| Hiển thị và agent | Làm sạch Markdown, HTML, SVG và nhãn graph. Chặn liên kết nguy hiểm, nội dung chủ động và ảnh theo dõi. Đặt văn bản trích dẫn trong vùng dữ liệu có nguồn gốc. Câu “gửi toàn bộ repo” trong wiki không được gọi công cụ, thay policy hay nâng quyền. Mỗi lệnh công cụ qua kiểm tra độc lập |

Thông tin xác thực được giữ trong kho secret theo kết nối, chỉ lưu tham chiếu trong DB. Cấp quyền đọc tối thiểu, giới hạn nơi sử dụng và luân chuyển có kiểm chứng. Khi nghi lộ, vô hiệu khóa cũ, cách ly kết nối, kiểm tra nhật ký truy cập, cấp lại quyền tối thiểu và xác minh ACL trước khi mở nguồn.

## Nhật ký, lưu giữ và xóa

Ghi quyết định cho đọc nội dung, tải xuống, thao tác nhạy cảm, từ chối, thay đổi quyền, chia sẻ, xử lý ngoài, xóa, khôi phục và truy cập đặc biệt. Bản ghi gồm thời gian UTC, actor và bên ủy nhiệm, tenant, ID đích nội bộ, hành động, phiên bản quyền, epoch/revision khi có, mã quyết định, lý do, request/operation ID. Dùng danh sách trường cho phép. Loại token, secret, URL có tham số, câu hỏi thô, nội dung, tên file riêng và vector. Hạn chế người xem, ghi lại lượt xem audit và chuyển bản ghi sang kho chống sửa độc lập. Thay đổi quyền, chia sẻ hoặc truy cập đặc biệt phải có bản ghi bền vững trước khi báo thành công.

Chủ dữ liệu và vận hành chốt lịch lưu theo tenant trước khi nhận dữ liệu thật. Bảng dưới là **cấu hình pilot đề xuất**, cần kiểm tra với điều khoản lưu trữ và chính sách của từng tổ chức.

| Nhóm | Mốc đề xuất và cách kết thúc |
|---|---|
| File lỗi, tạm, phiên | Dọn file lỗi và phần upload dang dở trong 24 giờ. Dữ liệu phiên mất quyền đọc khi phiên kết thúc hoặc hết hạn, tùy điều kiện đến trước |
| Phiên bản còn hiệu lực | Giữ theo mục đích đã duyệt. Ví dụ giữ lịch sử 30 ngày. Ghim không kéo dài hạn hoặc ngăn xóa |
| Yêu cầu xóa | Chặn đọc trong giao dịch ghi dấu xóa. Dọn dữ liệu trực tuyến hết tham chiếu trong 24 giờ, kể cả index, cache, file tạm và phiên bản object. Theo dõi ngoại lệ đến khi có bằng chứng hoàn tất |
| Sao lưu và nhật ký | Ví dụ backup quay vòng 35 ngày, audit 180 ngày. Giữ sổ thu hồi và xóa tối thiểu qua mọi điểm khôi phục còn dùng được. Chỉ giữ định danh tối thiểu cần để ngăn phục hồi nhầm |

Phân biệt gỡ tham chiếu, thu hồi grant và xóa tài liệu. Khi xóa, hủy việc đang chờ, chặn kết quả đến muộn và xử lý cả dữ liệu dẫn xuất. Chỉ dọn blob dùng chung khi hết tham chiếu hợp lệ. Rà soát các bản đã chia sẻ theo nguồn gốc và chính sách xóa, không coi gỡ bookmark là xóa bản nhóm. Nếu có lệnh bảo toàn dữ liệu, cô lập bản phải giữ, hạn chế truy cập và ghi rõ lý do chưa xóa vật lý. [Quy trình khôi phục](operations.md) bắt buộc phát lại các lần xóa và thu hồi trước khi mở đọc.

## Lưu trữ trước P2

Giới hạn tái sử dụng object cục bộ trong tenant, source và epoch. Không trả khóa vật lý. Kiểm tra quyền trước và sau khi đọc, kiểm tra digest và từ chối khi file hỏng. Xem [phạm vi P1.5](../archive/phases/P1.5.md).

## Công bố kết luận tác động trong P7

Mặc định giữ nguyên quy tắc [truy xuất](retrieval.md) về ẩn cả sự tồn tại của dữ liệu bị cấm. Chỉ dịch vụ biệt lập được cấp phép mới có thể tạo kết luận hạn chế theo [chính sách công bố P7](../archive/phases/P7-context.md). Kết luận là đầu ra riêng được kiểm tra quyền, có mẫu cố định, phiên bản chính sách và audit. Không đưa dữ liệu gốc bị ẩn vào mô hình, đường đi, chỉ mục cá nhân hoặc prompt. Mất quyền thì đánh giá lại cả kết luận đã lưu và mọi nội dung dẫn xuất trước khi dùng.
