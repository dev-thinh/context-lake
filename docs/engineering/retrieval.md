# Truy vấn, đồ thị và đóng gói ngữ cảnh

## Xếp hạng và kiểm tra bằng chứng từ 090

[Đường tìm kiếm](../../src/retrieval/pinned.ts) ưu tiên ID, tên khớp toàn bộ (ưu tiên bảng và trường), alias, tên trường sau dấu chấm, tiền tố rồi các ứng viên còn lại. Giữ thứ tự hợp nhất RRF trong từng nhóm. Một sys_id duy nhất đã xác nhận qua trường sys_id của snapshot có thể đi thẳng tới context_lookup khi không lọc tag. Nhiều kết quả trùng ID ngoài cần thu hẹp nguồn. Bộ lọc loại vẫn áp dụng.

[Inspect](../../src/retrieval/service.ts) dành chỗ cho metadata rồi lấy lần lượt một trích đoạn mỗi node. Thử số lượng trích đoạn tăng theo cấp số nhân rồi tìm nhị phân trong khoảng vừa xác định. Khi cạnh đầu tiên quá dài, ưu tiên trả đầu mút và locator đầu tiên, đánh dấu token_limit. Không kết luận đủ bằng chứng khi truncated. [Cách gọi MCP](../guides/copilot-graph.md) nêu giới hạn và cách thử lại.

[Chỉ mục](../README.md) · [API](../contracts/api.md) · [Dữ liệu](data-model.md) · [Phân giải thực thể](graph.md) · [Chia đoạn](processing.md) · [Bảo mật](security.md)

Một request cần trả lời được ba câu hỏi. Người đọc được dùng những bằng chứng nào? Mỗi bằng chứng thuộc phiên bản nào? Phạm vi đã kiểm tra có đủ để kết luận hay chưa? REST, MCP và giao diện web dùng chung dịch vụ đọc trong ứng dụng TypeScript. Explorer ngoại tuyến đọc dữ liệu trong trình duyệt.

## Cách ứng dụng hiện tại truy xuất

[HTTP và MCP](../../src/retrieval/service.ts) dùng [tìm kiếm theo snapshot](../../src/retrieval/pinned.ts) với ID, alias và FTS. Nhánh E5 chỉ xét truy vấn ranked đủ điều kiện, tối đa 416 token, bỏ qua khi đã khớp ID, alias hoặc tên chính xác. Trigram và duyệt láng giềng không phải nhánh xếp hạng của đường này. [Tìm kiếm P5](../../src/retrieval/search.ts) có phạm vi riêng.

[Hiệu lực](../../src/documents/validity.ts) được tính theo section, với ngày địa phương Asia/Ho_Chi_Minh và ngày kết thúc loại trừ. [Phân tích bảng](../../src/retrieval/tableAnalysis.ts) qua POST /v1/graph/analyze dùng snapshot, trường và bằng chứng. Đọc [giới hạn phân tích](../archive/graph-analysis-review.md) trước khi kết luận từ quan hệ tĩnh. Các phần sau ghi cả mục tiêu thiết kế.

Với nhánh tìm kiếm vector E5, SQL có thể xét tối đa 100 ứng viên gần nhất khi có ít nhất 1.000 mục đủ quyền. Khi thiếu ứng viên, dùng nhánh tính chính xác. Việc có chỉ mục HNSW chưa chứng minh PostgreSQL luôn chọn chỉ mục đó. Khi thứ hạng hoặc tập kết quả thay đổi, bắt đầu lại từ trang đầu.

Xem [giới hạn duyệt và chọn trích đoạn](../guides/graph-ai.md), [hợp đồng bằng chứng](../contracts/api.md) và [số đo thực nghiệm](benchmark.md).

## 1. Chọn mục tiêu và chốt phiên bản

1. Xác thực actor và quyền ủy nhiệm. Xác định tenant ở server. Phân giải workspace, collection, nguồn được yêu cầu, lớp cá nhân và phiên tạm. Bộ sưu tập chỉ mở rộng danh sách mục tiêu đề nghị. Nếu yêu cầu đích cụ thể bị từ chối, dừng theo hợp đồng lỗi. Không thay bằng nguồn có tên tương tự.
2. Chọn loại truy vấn. Tra cứu ID dùng khóa chính xác. Liệt kê cần bộ lọc có cấu trúc và thứ tự ổn định. Tìm kiếm khám phá dùng nhiều nhánh xếp hạng. Impact duyệt quan hệ theo hướng và loại được chỉ định. Inspect đọc nội dung của phiên bản đã chọn. Nếu cần chọn giữa hai môi trường có thể cho câu trả lời trái ngược, yêu cầu xác định đích trong tập được phép.
3. Đánh giá độ mới trên đúng phân đoạn và tập ID. Thực hiện refresh hoặc xác minh cần thiết trước khi chốt snapshot mới. Không giữ transaction PostgreSQL trong khi gọi nguồn ngoài.
4. Trong một transaction nhất quán trên primary, chốt danh sách **(tenant_id, source_id, epoch, published_revision, enrichment_revision)** cùng native_ref, độ phủ, thời điểm quan sát, phiên bản quyền, policy, cấu hình ranking và lớp riêng. Kiểm tra lại điều kiện độ mới ở các mốc vừa chốt. Trả snapshot_id có hạn, ràng buộc actor và phạm vi. Khi chưa có nguồn khả dụng, snapshot có 0 pin, không gọi model hoặc mở rộng ra toàn tenant. Một thư viện file cá nhân đủ để truy vấn.
5. Với snapshot đã cấp, dùng nguyên danh sách và cấu hình đã ghi. Kiểm tra lại quyền hiện tại, hiệu lực pin và điều kiện freshness mỗi lần gọi, gồm cả phân trang, mở cạnh, xem trích dẫn, export và cache hit. Khi mốc cũ không còn đáp ứng yêu cầu, yêu cầu tạo snapshot mới hoặc báo thiếu. Không tự di chuyển pin.

### Độ mới theo từng nguồn

| Chế độ | Bằng chứng cần có | Khi không đạt |
|---|---|---|
| cached | Bản đã publish, quyền còn xác nhận được, coverage và thời điểm quan sát | Cho xem phần hợp lệ kèm cảnh báo thiếu hoặc cũ. Chặn phần không chứng minh được quyền |
| bounded | Coverage complete và tuổi covered_through trong giới hạn | [Kiểm tra độ mới](../../src/context/freshness.ts) có thể xếp refresh nếu đủ quyền, trả FRESHNESS_UNMET ngay khi chưa đạt. Resolve lại sau khi Worker cập nhật |
| verify_source | [Xác minh](../../src/context/verify.ts) chỉ hỗ trợ file cục bộ ở revision mới nhất với coverage complete | Chỉ định ID hoặc partition. Nguồn ngoài có thể trả UNSUPPORTED_CAPABILITY |

Tính tuổi từ thời điểm nguồn đã được kiểm tra đầy đủ cho phạm vi yêu cầu, có xét mốc trên an toàn. Thời điểm xuất bản và ngày sửa nội dung không chứng minh độ mới. Đồng hồ bất thường hoặc thiếu mốc là chưa biết. Đối với file nội bộ, kiểm tra manifest gốc đang được công bố và generation trong kho khi cần. Ghi phạm vi, thời điểm, native_ref đã kiểm tra và phiên bản ACL vào chứng cứ xác minh. Kiểm tra một trường không làm mới cả instance.

Ví dụ lúc 10:00 UTC, thư viện file đã kiểm tra đến 09:59:40, metadata ServiceNow đến 09:55 và giới hạn yêu cầu là 60 giây. Thư viện đạt 20 giây, metadata trễ 300 giây. Chỉ làm mới metadata. Nếu thiếu một phân đoạn bắt buộc, không lấy trung bình hai tuổi để báo thành công. Nếu đang đọc bản release đã ghim, kiểm tra đúng bản gốc của release khi provider hỗ trợ. Muốn biết trạng thái hiện tại thì cần snapshot latest độc lập để so sánh.

Snapshot đa nguồn chỉ chứng minh tổ hợp đã chọn. Với connector Git và wiki mở rộng sau pilot, muốn tái hiện một release, dùng manifest đã duyệt ghim commit, trang hướng dẫn, policy và bằng chứng triển khai. Commit ở đầu nhánh chưa chứng minh bản đang chạy. Không dùng thứ tự revision giữa hai nguồn để phân xử xung đột.

## 2. Điều kiện hiển thị

Một resource hợp lệ nếu khớp tenant, source, epoch, phiên bản trong snapshot, chưa bị chặn hoặc hết hạn, thỏa quyền lake, grant, miền kết nối, ACL nguồn hiện tại và các giới hạn lịch sử. Chỉ dùng trường, đoạn và biểu diễn có chứng cứ quyền phù hợp. Thiếu thông tin thì loại. Áp dụng điều kiện ngay tại từng nhánh truy vấn trước xếp hạng, đếm, tính facet, tạo snippet hoặc chuyển dữ liệu sang model.

Một cạnh hoặc nhận định cần đồng thời thỏa các điều kiện sau.

- Hai đầu nằm trong snapshot, đọc được và còn khớp các điều kiện phiên bản hay fingerprint mà quan hệ phụ thuộc.
- Người đọc có quyền với chủ cạnh và **mọi bằng chứng bắt buộc**, kể cả đối tượng thứ ba, đoạn riêng tư, trang đính kèm hoặc trường nhạy cảm. Bằng chứng nằm ngoài phạm vi đã chọn làm khẳng định đó không đủ điều kiện.
- Với cạnh làm giàu, phiên bản xử lý được ghim phải thuộc khoảng hiệu lực của cạnh và các đầu vào phải còn khớp. Với lớp cá nhân, owner và điều kiện áp dụng cũng phải khớp.
- Nếu nhiều khẳng định độc lập cùng nêu một quan hệ, chỉ gộp các khẳng định hợp lệ sau kiểm tra. Tính lại điểm, số bằng chứng và đường đi từ tập đó. Không hiển thị cạnh mờ, nút khuyết, số lượng bị ẩn hoặc thông báo để suy ra dữ liệu bị cấm.

Ví dụ B có thể xem hai API nhưng thiếu quyền với bình luận riêng nêu rằng hai API phụ thuộc nhau. B không thấy quan hệ hay cảnh báo dựa trên bình luận đó. Nếu đồng thời có một import được phép và độc lập, B chỉ thấy đường dẫn và trích dẫn của import. Kiểm tra tương tự khi duyệt ngược, tải view đã lưu hoặc mở ID đoán được.

## 3. Từ điển quan hệ

Hướng lưu là **chủ thể → đối tượng**. Đọc ngược bằng chỉ mục đích, không cần nhân đôi cạnh. Tên trong bảng là loại quan hệ logic. Độ tin cậy và phương pháp tạo là thuộc tính riêng. Một trích dẫn nguyên văn xác nhận rằng có tham chiếu, chưa đủ để chứng minh hành vi khi chạy.

| Loại | Hướng và ví dụ | Bằng chứng | Dùng cho tác động |
|---|---|---|---|
| contains | Tệp → symbol, trang → section | Manifest hoặc cây cú pháp | Giới hạn phạm vi, cho phép mở con có kiểm soát |
| defines | Schema → trường, module → API | Khai báo có locator | Tìm nơi định nghĩa hoặc phần tử thuộc định nghĩa |
| imports, calls, depends_on | Thành phần sử dụng → thành phần được dùng | Import đã resolve, lời gọi tĩnh chắc chắn, manifest dependency | Duyệt ngược từ đối tượng thay đổi để tìm bên dùng |
| writes | Thành phần ghi → đối tượng dữ liệu | Lệnh ghi xác định được đích | Tìm tác nhân có thể ghi vào đối tượng |
| reads | Rule hoặc biểu thức → trường được đọc | Biểu thức hoặc tham chiếu đã phân giải trong schema của nguồn | Tìm quy tắc cần đánh giá lại khi đổi kiểu hoặc giá trị trường |
| documents | Tài liệu → API hoặc thành phần | Khai báo liên kết tài liệu đã xác nhận | Tìm hướng dẫn cần rà soát sau thay đổi |
| governs | Chính sách → đối tượng áp dụng | Phạm vi chính sách đã duyệt | Xác định ràng buộc áp dụng, không suy ra từ tương đồng |
| references | Trang → API, issue → tài liệu | ID hoặc URL gốc phân giải duy nhất trong phạm vi đã duyệt | Liệt kê tham chiếu cần xem lại, phân biệt với phụ thuộc thực thi |
| supersedes | Bản phát hành mới → bản cũ | Quan hệ phiên bản do cơ quan phát hành khai báo | Truy lịch sử theo yêu cầu, không tự nâng pin |
| deployed_as | Artifact → bản triển khai | Biên nhận deploy có môi trường, version và thời điểm | Chỉ kết luận cho môi trường được chứng minh |
| related | Đoạn → ứng viên có tên gần hoặc nội dung gần | Phương pháp mentions hoặc similar_to, kèm profile và điểm | Gợi ý tùy chọn, loại khỏi kết luận phụ thuộc bắt buộc |
| my_link, bookmark | Ghi chú hoặc tham chiếu cá nhân → tài nguyên được phép | Hành động chủ sở hữu, thời gian, phiên bản overlay. my_link biểu diễn manual_edge trong kho | Chỉ hiện cho đúng chủ sở hữu khi bật lớp riêng |

Các cạnh xác định được trích từ cấu trúc hoặc khai báo có thể kiểm tra lại. Nếu lời gọi động có nhiều đích, giữ tham chiếu chưa giải được trong phạm vi tài liệu gốc. Không tạo cạnh chắc chắn từ tên trùng. Liên kết chéo nguồn cần định danh đầy đủ và bằng chứng rõ ràng, chẳng hạn một liên kết trong tài liệu tới đúng instance, bảng metadata và sys_id. Hai môi trường có cùng tên bảng hoặc hash không tự liên kết.

Quy tắc cho extends, has_choice, applies_to, represents và các đích tài liệu nằm trong [đặc tả dựng đồ thị](graph.md). Chỉ dùng phép duyệt đã đăng ký cho từng loại.

## 4. Xây và cập nhật đồ thị theo thay đổi

1. Khi nhập, tính riêng hash bản ghi, hash quan hệ gồm phiên bản extractor, và hash chuỗi thực gửi model gồm chuẩn hóa, profile, version cùng số chiều. Quyền và trạng thái xóa được kiểm tra riêng. Đổi ACL không bị bỏ qua chỉ vì hash giữ nguyên.
2. So manifest. Trích lại cấu trúc cho phần thay đổi. Lưu locator của khai báo, phiên bản nguồn và fingerprint phụ thuộc. Công bố cạnh xác định, FTS, alias, tombstone và revision trong cùng giao dịch. Khi một đích không còn khớp, điều kiện đọc loại cạnh cũ ngay cả khi worker đối soát chưa chạy.
3. Dùng chỉ mục ngược từ dependency và evidence tới cạnh để lập danh sách bị ảnh hưởng. Alias mới chỉ mở lại các đoạn có token phù hợp trong miền đã duyệt. Giới hạn số ứng viên mỗi khóa. Alias quá phổ biến chuyển sang trạng thái mơ hồ. Không nối mọi cặp cùng tên.
4. Ở P5, chỉ làm giàu các đầu vào đủ điều kiện và còn ngân sách. Gom việc theo miền tái sử dụng, input_hash và profile. Tìm láng giềng trong tập được phép, giữ tối đa K ứng viên vượt ngưỡng đã hiệu chỉnh theo từng loại dữ liệu. Giới hạn cạnh mỗi node, tổng cạnh mỗi nguồn, lượt gọi, thời gian và token mỗi lô. Không quét tích Descartes giữa các nguồn.
5. Kiểm tra lại phiên bản, quyền xử lý ngoài, ngân sách và cờ xóa trước khi gửi, rồi kiểm tra lại trước khi gắn. Với kết quả còn hợp lệ, commit binding, cạnh suy luận và enrichment_revision mới cùng nhau. Worker đến muộn không được hồi sinh dữ liệu. Giữ binding cũ cho pin còn hạn nếu chính sách cho phép. Hết ngân sách thì hoãn phần tùy chọn và báo trạng thái tương ứng.

**Ví dụ mở rộng sau pilot khi đổi trường API.** G ở revision 41 định nghĩa `customerId`. W ở revision 19 nhắc tên đó. G xuất bản 42 với `payerId`. Tra ngược fingerprint cũ tìm trang cần kiểm tra, ẩn cạnh không còn đúng ở G42 và giữ nguyên văn W19. Nếu có bằng chứng đổi tên như diff đã duyệt và cả hai trích dẫn đều được phép, hiển thị cảnh báo có nguồn gốc. Nếu chỉ trùng tên, báo tham chiếu cần xem lại. Không tăng revision W hoặc embed lại trang chưa đổi. Khi người dùng ghim G41, cạnh lịch sử có thể vẫn hợp lệ.

## 5. Xếp hạng hỗn hợp và liệt kê

### Tìm kiếm khám phá

Chuẩn hóa truy vấn nhưng giữ bản gốc cho mã, đường dẫn và chữ có dấu. Tách token theo cấu trúc định danh để tìm được cả `createPayment` và các thành phần. Mỗi nhánh nhận cùng bộ lọc snapshot và quyền, có trần ứng viên và deadline riêng.

| Nhánh | Tín hiệu |
|---|---|
| Chính xác | ID, tên đầy đủ, alias theo namespace và đường dẫn. ID chính xác trong source rõ ràng được ưu tiên trực tiếp |
| FTS | PostgreSQL tsvector có trọng số cho tiêu đề, heading, symbol và thân bài. Dùng cấu hình phù hợp ngôn ngữ, giữ khóa kỹ thuật |
| Gần đúng | Trigram trên alias cho lỗi gõ khi truy vấn đủ dài. Hạn chế từ quá ngắn và alias có quá nhiều kết quả |
| Ngữ nghĩa | pgvector với đúng profile đã ghim, chỉ dùng binding hợp lệ. Nếu thiếu vector hoặc hết ngân sách, vẫn có nhánh chính xác và FTS |
| Lân cận | Từ hạt giống đã được phép, lấy ứng viên theo cạnh có chứng cứ, giới hạn số bước và bậc. Không cộng điểm vì cạnh bí mật |

Khử trùng theo phiên bản tài nguyên và vị trí đoạn trong từng nhánh. Dùng **Reciprocal Rank Fusion** để cộng điểm theo thứ hạng, tránh cộng trực tiếp các thang điểm khác đơn vị.

```text
RRF(d) = tổng theo nhánh b có d của w_b / (k + rank_b(d))
```

Rank bắt đầu từ 1. Nhánh thiếu d đóng góp 0. Ví dụ thử nghiệm với k = 60 và trọng số bằng 1, một đoạn đứng thứ 2 ở FTS và thứ 4 ở vector đạt 1/62 + 1/64 ≈ 0,03175. Một đoạn chỉ đứng đầu ở vector đạt 1/61 ≈ 0,01639. Đây là điểm sắp xếp, không phải xác suất đúng. Ghim k, trọng số và profile theo phiên bản cấu hình, hiệu chỉnh trên bộ đánh giá trong [kiểm thử](testing.md).

Trước khi chọn top-K cuối, gộp các đoạn trùng trong cùng tài liệu, giữ nhiều locator khi cần, giới hạn số đoạn lặp từ một nguồn và ưu tiên bằng chứng trực tiếp cho câu hỏi sự kiện. Hòa điểm thì sắp theo source_id, resource_id, version_id và occurrence_id. Không dùng điểm tương đồng để quyết định quyền hoặc xóa bỏ mâu thuẫn. Với tập ACL hẹp, dùng khoảng cách chính xác trên tập được phép hoặc chỉ mục phân miền đã kiểm chứng. Không lấy top-K toàn tenant rồi lọc quyền ở client.

### Cấu hình thử nghiệm P5

Ưu tiên ID có phạm vi rõ ràng. Với truy vấn khám phá, lấy tối đa 50 ứng viên FTS, 20 alias, 50 vector nếu đã bật và 20 lân cận một bước từ tối đa 5 seed xác định. Trigram chỉ dùng từ 4 ký tự. Dùng k = 60, trọng số 1 cho mỗi nhánh, giữ 10 kết quả đầu và tối đa 3 occurrence mỗi tài liệu trước khi đóng gói. Tôn trọng trần thấp hơn của request và API. Ghim cấu hình theo snapshot. Khi embedding tắt theo cấu hình, chỉ chạy các nhánh còn lại. Khi profile dự kiến bật nhưng gặp lỗi, báo suy giảm. So chất lượng theo [quy trình đánh giá](processing.md).

### Liệt kê và phân trang

“Tất cả trang tham chiếu API X” cần truy vấn có cấu trúc theo loại cạnh, hướng, nguồn, trạng thái và snapshot. Dùng keyset với khóa duy nhất cuối cùng. Khi chưa duyệt hết, trả cursor và trạng thái chưa hoàn tất. Chỉ kết luận vắng mặt trong phạm vi được phép nếu đủ coverage, trình trích xuất hỗ trợ quan hệ cần tìm và đã duyệt hết tập. Top-K hoặc một lần tra theo ID không đủ căn cứ.

Với tìm kiếm xếp hạng, lưu danh sách ID và thứ tự đã chọn có TTL hoặc tái hiện từ cấu hình và tập ứng viên đã cố định. Cursor mờ, ràng buộc actor, snapshot, digest bộ lọc, chế độ, thứ tự và hạn dùng. Khi quyền đổi, loại bỏ phiên phân trang không còn an toàn và yêu cầu bắt đầu lại. Không dùng offset trên bảng đang thay đổi.

## 6. Impact và mở rộng đồ thị

Chọn seed đã được kiểm tra quyền và hướng. Với A calls B và B imports C, thay đổi C cho đường tác động C ← B ← A. Mỗi bước trả loại cạnh, hướng, locator và phiên bản. Quan hệ references từ tài liệu nằm trong nhóm tài liệu cần kiểm tra. Cạnh suy luận và lớp cá nhân mặc định tắt cho phân tích tác động bắt buộc.

Một lần mở rộng trả tối đa 100 node, 200 cạnh và sâu 3 bước. Truy vấn tìm đường giới hạn 6 bước và 1.000 node đã thăm. Nếu chạm trần trước khi tìm thấy đường, kết quả chỉ xác nhận chưa tìm thấy trong phạm vi đã duyệt.

- Dùng duyệt theo chiều rộng theo lô, ưu tiên cạnh xác định. Tập đã thăm dùng đầy đủ tenant, source, epoch, ID, version và trạng thái hướng khi cần. Giữ cạnh quay lại để thể hiện chu trình nhưng không mở lại vô hạn. Với nhiều đường tới một node, giữ số đường có bằng chứng theo giới hạn.
- Kiểm tra quyền trước khi thêm node vào hàng đợi. Không dùng node ẩn làm cầu nối tới node công khai. Áp trần độ sâu, nhánh mỗi node, số node, cạnh, số lần đọc DB, thời gian và byte theo [API](../contracts/api.md). Chặn hub lớn bằng truy vấn có giới hạn ở mỗi bước, không tải toàn bộ adjacency vào RAM.
- Khi hết ngân sách, trả phần hợp lệ đã duyệt, lý do dừng công khai và cursor nếu còn có thể tiếp tục. Lưu frontier, tập đã thăm và thứ tự trong trạng thái server có hạn. Ràng buộc cursor với seed, loại cạnh, hướng và snapshot. Áp giới hạn tổng qua các trang để chống lách quota. Không báo phần trăm dựa trên node người đọc không thấy.

## 7. Đóng gói bằng chứng cho người và agent

Tính ngân sách bằng tokenizer của model đích hoặc bộ ước lượng bảo thủ có giới hạn byte. Xác định phần được dùng cho bằng chứng bằng giá trị nhỏ hơn giữa trần API và cửa sổ còn lại sau khi trừ chỉ dẫn hệ thống, câu hỏi, lịch sử, định dạng công cụ và phần dành cho trả lời. Đếm lại sau khi serialize, gồm ID, trích dẫn, escape và cảnh báo.

1. Giữ chỗ cho phiên bản, quyền áp dụng, cảnh báo độ mới, giới hạn và mâu thuẫn quan trọng. Nếu ngay cả thông tin bắt buộc cũng không vừa, trả lỗi giới hạn theo API hoặc bản tóm lược an toàn có liên kết inspect.
2. Chọn bằng chứng trực tiếp từ từng nguồn cần thiết. Với kết quả đối chiếu, giữ cả hai phía và locator. Tiếp theo thêm đường phụ thuộc có căn cứ, đoạn gần nhất và ghi chú cá nhân được phép. Ghi chú không ghi đè quy định hay bản gốc.
3. Gộp đoạn chồng lấn trong cùng phiên bản. Cắt tại ranh giới câu, heading, hàm hoặc hàng bảng. Giữ trích dẫn đi cùng phần văn bản và đánh dấu rút gọn. Loại ứng viên ít hữu ích trước khi giảm phần bắt buộc. Cho phép inspect theo ID để lấy thêm.
4. Gắn mỗi bằng chứng với source, epoch, revision, native_ref, resource/version, locator, thời điểm quan sát và phương pháp. Tách nội dung nguồn khỏi chỉ dẫn điều khiển. Không chạy lệnh, tải URL hay bật công cụ theo văn bản trong tài liệu.

Ví dụ ngân sách còn 2.000 token. Dành 300 cho cảnh báo và trích dẫn, 700 cho dictionary ServiceNow, 600 cho mục Markdown và 250 cho đường phụ thuộc. Còn 150 token. Nếu ghi chú riêng cần 240 token và không thể trích gọn có nghĩa, bỏ ghi chú và cung cấp cách mở thêm trong phạm vi được phép. Không cắt mất cảnh báo về nguồn chưa được kiểm tra đủ.

## 8. Cache, suy giảm và đánh giá

Khóa cache gồm tenant, actor và phạm vi ủy nhiệm, workspace, danh sách mốc dữ liệu và enrichment, authz_version, policy, cấu hình ranking, bộ lọc, truy vấn chuẩn hóa, chế độ freshness, lớp cá nhân và giới hạn đầu ra. Request latest phải lấy con trỏ hiện tại trước khi tra cache. Mọi cache hit vẫn kiểm tra tuổi, quyền nguồn và hiệu lực các bằng chứng. Cache không thay cho lần xác minh trực tiếp được yêu cầu.

Khi dịch vụ vector lỗi, trả kết quả từ nhánh còn dùng được, nêu phần ngữ nghĩa chưa sẵn sàng và loại binding sai phiên bản. Khi nguồn không phản hồi và quyền cũng không xác minh được, chặn dữ liệu liên quan. Nếu thiếu bằng chứng bắt buộc, không trình bày kết luận đầy đủ. Ghi số đo độ trễ từng nhánh, tỷ lệ cắt vì ngân sách, recall@K, nDCG, độ chính xác đường tác động và tỷ lệ trích dẫn mở đúng phiên bản. Kiểm tra riêng rò rỉ qua thứ hạng, đường đi, cache và số đếm theo [bộ nghiệm thu](testing.md).
