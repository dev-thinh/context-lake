# Tiếp nhận tài liệu và đồng bộ nguồn

**Phạm vi đang chạy.** [Worker](../../src/runtime/server.ts) xử lý hàng đợi đồng bộ, tệp và chia sẻ theo cấu hình. [Scan](../../src/sync/scan.ts) gom trang trong bộ nhớ và xuất bản theo partition. Khi một phần thất bại, kiểm tra từng checkpoint trước khi suy ra độ phủ toàn nguồn. Các mô tả staging bền vững và webhook bên dưới là yêu cầu thiết kế.

[Chỉ mục](../README.md) · [SDK](../contracts/connectors/sdk.md) · [Quản lý kết nối](../contracts/connectors/management.md) · [ServiceNow](../contracts/connectors/servicenow.md) · [Schema job](../contracts/jobs.schema.json) · [API](../contracts/api.md)

Hệ thống khởi tạo với 0 source nội dung, tài liệu, node và cạnh. Không chạy seed hoặc nhập từ kho cũ. P1 định nghĩa resource và SDK. P2 triển khai điều phối bằng nguồn giả trong test. P3 nhận File và metadata ServiceNow chỉ đọc. P4 phân giải đồ thị, P5 truy vấn, P6 tích hợp REST, MCP và UI, P7 kiểm soát chi phí nâng cao, P8 nghiệm thu phát hành. Git và wiki thuộc phạm vi mở rộng sau này.

## 1. Từ yêu cầu tới publication

Connection giữ cấu hình xác thực. Discovery chỉ mô tả tập có thể chọn và dự toán. Source là tập đã phê duyệt, có lịch, miền quyền và lịch sử riêng. Partition là đơn vị kiểm tra độ phủ, như một bảng. Nhiều workspace dùng grant tới cùng source khi phạm vi và miền quyền trùng khớp. Chạy một lịch cho mỗi source. File đi thẳng từ upload được phép tới xử lý tệp.

```mermaid
flowchart LR
  A[Đăng ký và test] --> B[Discovery và dự toán]
  B --> C[Duyệt bảng, trường và lịch]
  C --> D[Operation và outbox]
  F[Upload riêng và cách ly] --> D
  D --> E[Worker lấy lease]
  E --> G[Đọc và chuẩn hóa trong staging]
  G --> H{Đủ bằng chứng và quyền?}
  H -->|Có| I[Commit publication và checkpoint]
  H -->|Thiếu| J[Chặn phần rủi ro, giữ mốc]
  I --> K[Outbox cho việc hậu xử lý]
```

Tách **cách kích hoạt** gồm lần đầu, lịch định kỳ, yêu cầu theo nhu cầu và webhook khỏi **chế độ quét** dưới đây. Đối soát độc lập bù xóa hoặc tín hiệu thất lạc. Event và refresh không thay thế lịch. Giới hạn đồng thời theo tenant, connection và endpoint, thêm jitter, ưu tiên thu hồi quyền trước làm mới dữ liệu rồi mới enrichment.

## 2. Chế độ quét và checkpoint

| Chế độ | Điều kiện và phần đọc | Mốc được thay đổi khi thành công |
|---|---|---|
| `initial` | Tự phát sau khi tạo source hoặc dựng epoch trống. Quét toàn bộ lựa chọn đã duyệt, lập manifest nền và quét bù. Từ chối chạy initial trên nền hợp lệ | Lập checkpoint đầu tiên theo partition và publication đầu khi có dữ liệu. Trước đó hiển thị đang nhập |
| `delta` | Cần checkpoint tương thích và capability delta. Đọc cửa sổ thay đổi, kể cả inactive và xóa có chứng cứ. Cursor hỏng thì dừng và lập full có dự toán | Chỉ tiến qua cửa sổ hoàn tất. Không suy ra xóa từ khóa không xuất hiện |
| `full` | Đọc lại nội dung toàn bộ phạm vi và so với manifest đã công bố. Giữ nguyên danh tính nếu cùng nguồn và epoch. Không xóa trước khi quét | Thay checkpoint sau khi kiểm tra đủ và quét bù. Cùng nội dung giữ revision, ghi thời điểm kiểm chứng |
| `reconcile` | Cần inventory. So ID, phiên bản, quyền và digest nếu có với tập đã công bố. Đọc lại phần mới, lệch, nghi mất hoặc chưa xác định. Quét sâu định kỳ để tìm thay đổi không cập nhật timestamp | Cập nhật mốc đối soát riêng và publish thay đổi đã xác minh. Không tăng cursor nội dung từ kiểm kê ID |
| `refresh` qua endpoint riêng | Đọc lại tối đa 100 ID được phép, chia theo partition. Nếu chọn partition thì lập lượt quét được hỗ trợ cho đúng tập đó. Khi có cả hai, ID phải thuộc partition đã chọn | Refresh ID chỉ cập nhật xác minh từng ID. Chỉ lượt quét đủ chứng cứ mới được tăng mốc partition |

**Thuật toán cửa sổ**

1. Chụp source, epoch, partition, filter_version, config_version, scope_digest, revision nền, lease_token và requested_seq. Khóa trạng thái theo tenant và các khóa trên theo [mô hình dữ liệu](data-model.md). Phân biệt native_version, cursor đã commit, tiến độ trang của run và published_revision.
2. Ưu tiên snapshot hoặc cursor do provider bảo đảm. Với nguồn chỉ có timestamp, chọn H bằng thời gian nguồn đáng tin đã trừ độ trễ quan sát, làm tròn theo độ phân giải nguồn. Chốt H trước I/O khối lượng lớn. Delta từ C đọc [C − overlap, H). Ví dụ C là 08:00 UTC, overlap 120 giây và H là 08:15 thì đọc từ 07:58 đến trước 08:15. Cả khoảng chồng và độ trễ phải được kiểm thử. Nếu đồng hồ lùi, H không tiến hoặc không chứng minh được giới hạn trễ, không đẩy C.
3. Với baseline không có snapshot, bật inbox nếu hỗ trợ, ghi H0 trước quét, đọc các bản trước H0, chốt H1 sau quét rồi đọc bù [H0 − overlap, H1). Giữ các tín hiệu muộn cho lượt kế. Kiểm tra biến động bằng inventory và đối chiếu ID nghi thiếu. Không gọi đây là ảnh chụp đồng thời của provider. Nếu không chứng minh đủ phạm vi hoặc có thay đổi đến muộn ngoài giới hạn thì báo partial và chạy đối soát.
4. Với mỗi trang lưu staging idempotent theo run, partition và khóa, kèm digest, mốc trên, số trang và resume token trong cùng giao dịch. Chỉ tiếp tục nếu cửa sổ, version và khả năng phân trang vẫn hợp lệ. Lặp token, thiếu trang hoặc vượt ngân sách giữ nguyên committed_cursor. [Quy tắc ServiceNow](../contracts/connectors/servicenow.md) xử lý trang trống do ACL.
5. Kiểm chứng đủ tập cam kết, tính hash riêng cho nội dung, alias, quan hệ, quyền và đầu vào semantic. Đổi cạnh vẫn có hiệu lực khi văn bản không đổi. Thực hiện [giao dịch xuất bản](data-model.md) sau khi kiểm tra lại lease, quyền, epoch, cấu hình và revision nền. Commit phiên bản, manifest, FTS, cạnh có bằng chứng, cursor, operation, outbox và con trỏ cùng lúc. Không chờ model. Nếu chỉ thay đổi tiến độ, cập nhật mốc và kết thúc succeeded.
6. Mặc định đợi đủ các partition của run trước publish. Nếu khai báo nhóm độc lập, mỗi nhóm cần manifest trọn vẹn và publication riêng, báo partial cho toàn nguồn khi còn thiếu, không lấy mốc mới nhất thay cho vùng thiếu. Chỉ báo complete cho đúng phạm vi đã chứng minh. Mốc nguồn đủ là mốc nhỏ nhất trong các partition bắt buộc có thể so sánh, thiếu bất kỳ mốc nào thì trả unknown hoặc partial kèm chi tiết.

## 3. Tải, thay thế và xóa tệp

P3 hỗ trợ **Markdown, TXT và JSON**. Chỉ nhận UTF-8 hợp lệ, kiểm tra cả đuôi, MIME và nội dung. Từ chối binary, archive, PDF và Office trong phiên bản này. Không gửi dữ liệu sang dịch vụ OCR. File là nguồn nội bộ, không cần OAuth, discovery hoặc cài thêm adapter ngoài.

| Định dạng | Phân tích và định vị |
|---|---|
| Markdown | Phân cấp heading, đoạn, khối code và liên kết tĩnh. Ghi đường dẫn heading, lần xuất hiện và khoảng dòng. Không thực thi HTML hay tải liên kết |
| TXT | Chia theo đoạn và dòng, giữ ánh xạ giữa offset gốc và văn bản chuẩn hóa, kể cả CRLF |
| JSON | Nhận object, array, mảng result hoặc cấu trúc nodes/edges. Giữ JSON Pointer với escape ~0 và ~1, khóa bản ghi trong phạm vi document. Kiểm tra depth, kích thước, số phần tử và khóa trùng trước khi dựng cây. Từ chối ID khai báo trùng. Thiếu đích thì lưu tham chiếu chưa phân giải, không tạo cạnh hoặc node giả |

Thuộc tính tenant, owner, ACL hay URL trong file là nội dung không tin cậy. Một JSON xuất từ ServiceNow vẫn thuộc source File. Chỉ nối với dữ liệu ngoài khi có bằng chứng về đích và quyền hai phía. Với JSON không có ID ổn định, không coi chỉ số mảng là danh tính sau khi chèn hoặc đổi thứ tự.

Tạo thư viện riêng theo tenant và owner từ phiên đăng nhập. Cho phép tải một lần theo phiên với TTL riêng. Không đẩy tệp tạm vào thư viện lâu dài, đồ thị chung hoặc model ngoài nếu chưa được phép.

1. Kiểm tra quyền và khóa chống lặp kèm digest yêu cầu. Giữ trước hạn mức dung lượng và xử lý. Cấp vị trí cách ly giới hạn đối tượng, thế hệ, kích thước và thời hạn. Chỉ xác nhận đã nhận sau khi kiểm tra đủ byte và checksum từ kho.
2. Kiểm tra loại thật, malware, bí mật và dữ liệu nhạy cảm. Chặn đường dẫn thoát thư mục, liên kết tượng trưng nguy hiểm và tệp nén vượt giới hạn số mục, độ sâu hoặc tổng byte. Parser cách ly mạng, giới hạn CPU, RAM, trang, thời gian và văn bản đầu ra. Không chạy macro hay tải liên kết nhúng.
3. Trích văn bản chuẩn hóa theo heading, đoạn, bảng hoặc cấu trúc code. Giữ locator gốc. Tạo manifest gồm section_key, occurrence_id, thứ tự, hash, số token và profile parser. Ghép theo ID cấu trúc rồi theo hash và ngữ cảnh lân cận trong section. Với văn bản trùng không xác định được vị trí, tạo occurrence mới thay vì gắn nhầm trích dẫn.
4. Tải mới tạo document_id riêng. Thay thế yêu cầu document_id và phiên bản nền. Kiểm tra điều kiện lần nữa khi publish. Nếu hai người cùng thay, chỉ một phiên bản nền thắng. Yêu cầu còn lại nhận xung đột và giữ bản đã công bố. Lỗi parse hay hết hạn mức không thay con trỏ.
5. So manifest, dựng lại chỉ mục và cạnh cho phần thay đổi. Công bố manifest, FTS, alias và quan hệ xác định cùng revision. Worker ngữ nghĩa nhận phần đủ điều kiện qua outbox. Tách trạng thái đã nhận, bị từ chối, đã xuất bản, đang chờ ngữ nghĩa và đã hoàn tất. Xem [chi phí](cost.md) cho giữ trước và đối soát.
6. Khi xóa, chặn đọc ngay, gồm cả bản ghim, thu hồi upload còn mở, ghi tombstone, hủy việc đang chờ và gỡ tham chiếu. Worker đang chạy phải kiểm tra lại trước khi gắn kết quả. Blob và vector dùng chung chỉ được thu gom khi hết tham chiếu hợp lệ. Xóa ghi chú riêng không xóa bản nhóm đã được duyệt độc lập.

| Thay đổi | Phần phải làm lại |
|---|---|
| Đổi tên tệp | Metadata, alias, FTS tiêu đề và liên kết phụ thuộc tên. Chỉ embed lại nếu đầu vào model có tên |
| Thêm đoạn đầu | Cập nhật thứ tự và locator. Dùng lại nội dung còn khớp, tính cả phần overlap thực sự đổi |
| Sửa ba trong một trăm đoạn | Tính lại ba đầu vào nếu đúng ba hash thay đổi. Với 300 token mỗi đầu vào và chưa có cache, phát sinh 900 token |
| Chỉ đổi ACL | Chặn và cập nhật quyền, phiên bản quyền, cache và miền tái sử dụng. Không tự sao chép vector sang miền chưa được duyệt |
| Đề nghị chia sẻ | Chốt bản ứng viên, rà soát, phê duyệt và tạo phiên bản nhóm riêng có nguồn gốc. Không công khai lịch sử cá nhân |

## 4. Đồng bộ tăng dần và phục hồi

```mermaid
sequenceDiagram
    participant P as Nguồn
    participant I as Cổng sự kiện
    participant D as PostgreSQL
    participant W as Worker
    P->>I: Tín hiệu đã ký
    I->>D: Ghi inbox duy nhất và tăng requested_seq
    D-->>I: Commit
    I-->>P: Xác nhận
    W->>D: Nhận lease, chụp mốc và cursor
    W->>P: Đọc lại bản thực tế và quyền
    P-->>W: Trang dữ liệu và bằng chứng
    W->>D: Lưu staging và kiểm tra độ phủ
    W->>D: Kiểm tra lease, publish và ghi outbox
    D-->>W: Revision đã công bố hoặc xung đột
```

- Kiểm tra chữ ký trên byte gốc, cửa sổ chống phát lại, đường dẫn đăng ký và giới hạn tải trước khi giải mã. Ánh xạ sự kiện vào source bằng đăng ký tin cậy. Chỉ tăng requested_seq nếu insert inbox thành công. Gộp danh sách khóa của những sự kiện chưa xử lý. Khi quá nhiều ID, chuyển sang quét phân đoạn.
- Mỗi lượt chụp requested_seq = n. Chỉ đánh dấu processed_seq tới n khi đã xử lý đủ các tín hiệu tương ứng. Nếu sự kiện n+1 tới giữa lượt, worker đặt lượt tiếp theo cùng transaction. Nếu tới sau commit, chính giao dịch tiếp nhận đặt việc. Không xóa một cờ bận đơn lẻ rồi bỏ mất tín hiệu.
- Ưu tiên cursor gốc. Với mốc thời gian, sắp ổn định theo (updated_at, external_id), quét lại cửa sổ chồng lấn có giới hạn và giữ trần quan sát cố định. Khử trùng theo phiên bản bản ghi và digest. Khi phiên bản không có thứ tự tin cậy, đọc lại trạng thái hiện tại. Không dùng thứ tự webhook hoặc đồng hồ client để quyết định thắng thua.
- Trang ngắn, trống, lỗi lọc ACL hoặc mất token phân trang đều chưa chứng minh đã hết. Kiểm tra tín hiệu kết thúc theo hợp đồng provider, phát hiện cursor lặp, không vượt trần trang. Lỗi trang giữa giữ nguyên committed_cursor. Tiếp tục đúng mốc nếu còn hiệu lực hoặc quét lại từ checkpoint. Refresh vài ID chỉ cập nhật thời điểm kiểm tra của các ID đó.
- Chỉ tạo tombstone từ bằng chứng xóa có thẩm quyền đã xác minh hoặc inventory hoàn chỉnh cùng selector, quyền và bộ lọc, có xử lý thay đổi đồng thời. Với 403, 404 mơ hồ hoặc thiếu quyền, chặn phần có rủi ro và đối soát. Trạng thái đóng, lưu trữ hoặc inactive là thuộc tính nghiệp vụ riêng.
- Tôn trọng thời gian chờ do nguồn trả, retry lỗi tạm với backoff, jitter và trần số lần. Lỗi quyền dừng phân đoạn liên quan. Dữ liệu hỏng đưa vào vùng cách ly và đánh dấu thiếu. Khi hết lượt thử, lưu tham chiếu việc lỗi để điều tra và phát lại có kiểm soát. Không tăng watermark qua lỗi chưa giải quyết.

## 5. Nhận sự kiện và phát lại công việc

**Chưa dùng webhook cho nguồn thật.** [API](../../src/http/management.ts) loại action events khỏi đường quản lý. [Worker](../../src/runtime/server.ts) có đường nội bộ `POST /connections/{id}/events` khi có dispatcher. [Inbox](../../src/sync/inbox.ts) nhận tối đa 8 KiB, x-signature, x-timestamp theo mili giây và đọc source, partition, event từ body rồi kiểm tra quan hệ với connection trong DB. Chỉ mô phỏng P2 cung cấp khóa. Worker ServiceNow và bản cá nhân trả unsupported khi lấy khóa.

**Hợp đồng đích.** Ví dụ sau phục vụ kiểm thử schema.

`POST /v1/connections/{id}/events` chỉ mở khi có đăng ký sự kiện được duyệt. File và cấu hình ServiceNow mặc định đều tắt. Không cài webhook lên instance. Đây là hợp đồng của cổng nhận trong lake với bên phát đã đăng ký.

```json
{"event_id":"ev_1","partition":"sys_db_object","external_id":"0123456789abcdef0123456789abcdef","action":"update"}
```

Dùng HTTPS, JSON UTF-8 không nén, giới hạn đề xuất 64 KiB. Xác định key từ connection và `X-Event-Key-Id` đã đăng ký. `X-Event-Timestamp` là giây Unix dạng thập phân, chấp nhận lệch tối đa 300 giây trong profile thử. `X-Event-Signature` là `sha256=` kèm hex chữ thường của HMAC-SHA256 với khóa riêng cho webhook. Chuỗi ký là các byte UTF-8 của phương thức POST, path chuẩn gồm connection ID, key ID và timestamp, mỗi phần kết thúc bằng một LF, nối trực tiếp byte body gốc. Cấm query, header lặp, đường dẫn không chuẩn và ký tự xuống dòng trong giá trị. So sánh constant-time trước khi parse. Xoay key có thời hạn giao nhau, thu hồi ngay key lộ.

Chỉ nhận insert, update, delete và acl_change. Ánh xạ connection vào tenant và các binding đang có hiệu lực, không cho payload chọn source hoặc URL. Với mỗi đích hợp lệ ghi inbox duy nhất theo tenant, source, epoch, namespace đăng ký và event_id, lưu digest để phát hiện cùng ID khác nội dung. Giữ khóa chống lặp ít nhất bằng thời gian phát lại đã thỏa thuận. Cùng ID và digest trả lại 202 với `{"accepted":true}` sau commit, không tăng bộ đếm. Chữ ký sai hoặc quá hạn từ chối trước ghi. Lỗi DB trả lỗi tạm để bên phát thử lại. acl_change chặn đọc ngay vùng nghi ngờ, kể cả khi hàng đợi đang tắc.

## 6. Phục hồi và nghiệm thu

| Điểm lỗi | Xử lý và bằng chứng cần thu |
|---|---|
| Chết trước commit hoặc lease hết hạn | Worker mới nhận token tăng dần, tiếp tục staging hợp lệ hoặc đọc lại từ mốc đã commit. Worker cũ không thể đổi con trỏ |
| Chết sau commit trước khi ACK | Tra operation và outbox. Relay khóa hàng chờ, tạo job theo khóa duy nhất và đánh dấu đã chuyển trong cùng transaction. Phát lại không nhân phí hay revision |
| 429, timeout, 5xx | Tôn trọng Retry-After, giãn cách lũy thừa có jitter. Profile thử tối đa 5 lần trong deadline. Hết lượt chuyển hàng chờ điều tra, giữ mã lỗi sạch và ID để đối soát trước khi phát lại |
| 400, schema sai, cursor hết hạn | Không lặp vô hạn. Cách ly trang, kiểm tra cấu hình hoặc discovery, duyệt lại full nếu cần. Không bỏ qua bảng lỗi |
| Mất quyền hoặc không xác minh được ACL | Ghi chặn độc lập với rollback nội dung, tăng phiên bản quyền, vô hiệu cache và kiểm tra lại trước khi mở |
| Đã gọi model nhưng chưa biết kết quả | Đối soát theo ID công việc và sổ chi phí, kiểm tra lại manifest, quyền và trạng thái xóa trước khi gắn kết quả |

Chạy thử 100 refresh trùng, một event mới giữa commit và kết thúc, một lần giao lại sai thứ tự, một lượt đổi quyền khi đang parse và một worker cũ cố publish sau takeover. Đối chiếu ID, digest, số revision, bộ đếm và sổ phí với kết quả độc lập. Ghi nhận tuổi cursor, độ trễ, coverage, số trang, byte, retry và lỗi quyền theo phạm vi cho phép. Xem [kiểm thử](testing.md), [vận hành](operations.md) và [bộ thử SDK](../contracts/connectors/sdk.md).

## Lưu trữ trước P2

Sau khi xác minh phạm vi, khóa ghi theo tenant, source và epoch rồi đối chiếu hash nội dung, alias, link, semantic input. Quét lại không tạo phiên bản nếu các hash giữ nguyên. Vẫn xử lý quyền và ghi nhận revision đã xét. Bằng chứng phiên bản thuộc lần tạo nội dung. Xem [phạm vi P1.5](../archive/phases/P1.5.md).

Các giao dịch ghi cùng nguồn và epoch chờ nhau đến khi giao dịch hiện tại kết thúc. Số khóa advisory trong một đợt nhập phụ thuộc số nguồn và epoch, không tăng theo số record. P2 nên xử lý song song ở bước tải và chuẩn hóa trước khi vào giao dịch ghi. Nếu một giao dịch ghi nhiều nguồn, lấy khóa theo cùng thứ tự để tránh deadlock.
