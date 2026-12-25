# Xử lý nội dung, chia đoạn và embedding

Trong [bản triển khai P15](../guides/graph-ai.md), bước xuất bản chia nhóm tối đa 128 mục. Các mục đủ điều kiện đi qua đường xử lý theo lô. E5 nhận tối đa 8 đầu vào mỗi lô trong cùng phạm vi tái sử dụng. Worker tiếp tục tìm việc hợp lệ khi trang đầu chứa toàn tác vụ đã mất quyền.

[Chỉ mục](../README.md) · [Nhập dữ liệu](ingestion.md) · [Đồ thị](graph.md) · [Mô hình lưu](data-model.md) · [Truy vấn](retrieval.md)

P3 nhận file Markdown, TXT, JSON và metadata ServiceNow chỉ đọc. P4 tạo thực thể, quan hệ và locator. P5 chia đoạn, FTS, vector tùy chọn và truy vấn. Sau khi tích hợp, một lần publish phải làm cho phiên bản, alias, cạnh xác định và FTS cùng đọc được. Vector có thể đến sau. Các thông số dưới đây là cấu hình khởi điểm cần đo, không phải kết quả benchmark.

## 1. Chuỗi xử lý

1. Kiểm tra loại thực, dung lượng, checksum, quyền và hạn mức theo [quy trình nhập](ingestion.md). Tách file cách ly khỏi kho đã duyệt. Chặn macro, truy cập mạng, include, script, tải font và truy xuất URL ngoài. Ghi parser, phiên bản, cấu hình và digest đầu vào.
2. Giải mã đúng định dạng. Chuẩn hóa văn xuôi về Unicode NFC và LF, giữ ánh xạ byte về bản gốc. Giữ nguyên case, khoảng trắng có nghĩa trong mã và ID. Lọc trường, bí mật và vùng cấm trước FTS, model, tiêu đề và cache. Mỗi miền quyền có biểu diễn riêng. Nếu không tách an toàn thì cách ly.
3. Parse thành khối có cha, loại, thứ tự, ngôn ngữ và locator. Trong [bộ chia đoạn](../../src/chunking/split.ts), offset dùng đơn vị mã UTF-16 của chuỗi JavaScript tính từ 0 theo khoảng [đầu, cuối), dòng hiển thị tính từ 1. JSON thêm Pointer. Metadata ghi tên bảng, sys_id và tên thuộc tính được phép. Văn bản tổng hợp giữ danh sách span nguồn, phân biệt nhãn bổ sung với trích dẫn.
4. Chia trong từng khối cấu trúc, đóng manifest bất biến theo V. Mỗi lần xuất hiện có ordinal, occurrence_id, locator, section_key, chunk_id, token_count và chunker_version. Cho phép nhiều occurrence trỏ cùng nội dung. Không tạo đoạn rỗng. Tệp hợp lệ không có chữ vẫn có thể xem metadata, không tính là lỗi model.
5. Ghi FTS trên biểu diễn cho phép. Giữ tên kỹ thuật đầy đủ và các token tách theo dấu chấm, gạch dưới, camelCase. Dùng cấu hình simple làm mốc so sánh tiếng Việt, lưu alias riêng cho tìm không dấu. Đo tác động trùng tên trước khi mở rộng truy vấn. Sau publish mới phát job tùy chọn qua outbox.

## 2. Quy tắc chia theo loại

Đơn vị trong cột giữa là **mục tiêu / tối đa / chồng lấn tối đa**, tính bằng token thân đoạn với tokenizer đa ngôn ngữ đã ghim theo digest. Dùng tokenizer của profile E5 ngay cả khi tắt suy luận. Đóng gói tokenizer cục bộ khi build, ghi phiên bản và kiểm tra hash khi khởi động. Không tự chuyển sang đếm ký tự khi thiếu tokenizer.

| Định dạng | Token | Ranh giới và locator |
|---|---|---|
| Markdown | 320 / 416 / 48 | Cây heading → đoạn → câu. Giữ danh sách, bảng theo hàng và code fence nguyên nếu vừa. Với bảng dài, lặp header như ngữ cảnh tổng hợp, lưu dòng gốc |
| TXT | 320 / 416 / 48 | Dòng trống, câu, dòng, rồi token. Giữ nguyên thứ tự, số dòng và offset. Với log phân bản ghi, bỏ overlap giữa hai sự kiện |
| JSON | 256 / 384 / 0 | Nhóm theo object hoặc phần tử array. Giữ key cùng value, đường cha và Pointer. Bác key trùng gây mơ hồ. Chuỗi quá dài chia theo câu, thêm offset trong value |
| ServiceNow | 192 / 384 / 0 | Mỗi table, field, choice hoặc rule là đơn vị độc lập. Chiếu tên kỹ thuật, loại, mô tả được phép theo thứ tự cố định. Không nhúng cả record thô. Script đã duyệt theo quy tắc mã |
| PDF sau pilot | 320 / 416 / 48 | Xác định thứ tự đọc theo cột, trang và vùng. Bỏ header/footer lặp khi có bằng chứng. OCR chỉ khi được duyệt, giữ trang, bounding box và độ tin cậy. Không suy luận từ OCR chưa đạt ngưỡng |
| DOCX, HTML hoặc wiki sau pilot | 320 / 416 / 48 | Heading, paragraph, bảng, danh sách và liên kết nội bộ. Lưu phần XML và chỉ số đoạn hoặc DOM path cùng phiên bản. Tách comment, revision ẩn và phụ lục theo quyền |
| Mã nguồn sau pilot | 288 / 416 / 0 | AST theo module, lớp, hàm và statement. Hàm dài tách theo block, thêm chữ ký ngắn vào ngữ cảnh. Lưu đường dẫn, bản cây và byte range. Nếu parser lỗi, FTS văn bản với coverage cú pháp thiếu |
| Skill sau pilot | 256 / 384 / 0 | Tách metadata, điều kiện kích hoạt, từng bước, giới hạn và tham chiếu. Lưu package version, file và anchor. Tài nguyên đính kèm có manifest riêng. Không kích hoạt skill khi lập chỉ mục hoặc truy vấn |
| CSV, bảng tính, ticket sau pilot | 256 / 384 / 0 | Hàng có header và khóa, sheet hoặc comment riêng theo ACL. Lưu số hàng, cột hoặc ID bình luận. Không tính công thức, không ghép tác giả có quyền khác nhau |
| Ảnh, audio, video sau pilot | 256 / 384 / 32 | Chỉ lập chỉ mục OCR, transcript hoặc mô tả được duyệt. Neo vào vùng ảnh hoặc khoảng thời gian và track. Tách lời người nói, gắn chất lượng và nguồn bản chép. Không đưa byte thô vào model văn bản |

**Thuật toán mục tiêu.** Việc ghép heading và nối đuôi ngắn dưới 64 token chưa được bảo đảm trong mã hiện tại. Ghép đơn vị kế tiếp tới mục tiêu, cho kéo dài đến giới hạn cứng để trọn câu. Nếu vượt, đóng đoạn trước rồi đệ quy xuống cấp nhỏ hơn. Nếu vẫn quá dài, cắt tại biên ký tự Unicode phù hợp với tokenizer và đánh dấu continuation. Mỗi vòng phải tiêu thụ ít nhất một token mới. Chỉ lặp phần cuối trọn câu vừa ngân sách trong cùng section và ACL. Overlap tính trong trần thân. Đuôi dưới 64 token nối về trước nếu còn chỗ. Không ghép qua tài nguyên, bảng hoặc miền quyền. Giữ mọi span gốc để loại lặp khi đóng gói.

## 3. Profile mô hình và khử trùng

**Mặc định disabled.** Không tải trọng số, không gửi nội dung ra ngoài, không xếp hàng embedding. ID, alias, FTS và graph vẫn hoạt động. Khi được phê duyệt, thử [intfloat/multilingual-e5-small](https://huggingface.co/intfloat/multilingual-e5-small) cục bộ với 384 chiều, mean pooling loại padding, chuẩn hóa L2 và cosine. Dùng tiền tố `query: ` cho câu hỏi và `passage: ` cho tài liệu, kể cả tiếng Việt. Khóa commit bất biến, checksum trọng số, tokenizer, runtime, quy tắc chuẩn hóa, pooling, chiều và template vào profile. Thiếu checksum đã duyệt thì giữ disabled.

- Tối đa 64 token tiêu đề, đường heading hoặc chữ ký được phép, 416 token thân, dự trữ 32 token cho prefix, dấu phân tách và special tokens. Đếm lại toàn chuỗi, tối đa 512. Rút metadata tổng hợp trước, sau đó chia lại thân nếu cần. Không cắt ngầm. Truy vấn dài vẫn dùng FTS, bỏ nhánh vector và báo giới hạn.
- [Worker E5](../../src/enrichment/worker.ts) giới hạn ngân sách dispatch 4.096 token và gửi tối đa 8 đầu vào mỗi lần. Các biện pháp phục hồi sau là đề xuất. Lỗi tạm thời thử lại tối đa hai lần sau 2 và 8 giây có jitter. Hết bộ nhớ giảm nửa batch. Lỗi cấu hình, sai chiều, NaN, vector zero hoặc sai digest thì cách ly, không gắn. Tôn trọng trần thấp hơn do quản trị đặt.
- Băm SHA-256 trên trường có độ dài tường minh. record_hash phục vụ phát hiện thay đổi dữ liệu. content_digest gồm văn bản sạch và phiên bản chuẩn hóa. input_hash tính trên đúng byte gửi model. Khử trùng theo tenant, reuse_domain, profile và input_hash. Miền mặc định tách theo nguồn, chủ sở hữu và chính sách trường. Không tiết lộ cache hit giữa người dùng.
- Đổi vị trí nhưng giữ đầu vào thì tạo occurrence và binding mới trỏ vector cũ. Đổi heading tham gia template thì chỉ nhúng lại phần chịu ảnh hưởng. Đổi tokenizer hay chunker thì dựng manifest mới bằng phiên bản xử lý mới, kiểm tra trước khi publish. Đổi model thì dựng profile song song, đo chất lượng, đổi profile ghim rồi giữ bản cũ tới hết TTL. Không so vector hai profile.

## 4. Vòng đời và kiểm thử

Job đi từ ready tới leased, sau đó done, dead hoặc cancelled. Trước xử lý và trước commit, đối chiếu lease, V, occurrence, digest, quyền, hạn lưu, profile, ngân sách và trạng thái xóa. Công bố binding và tăng enrichment_revision trong cùng transaction. Khi thu hồi, chặn đọc tức thì rồi đóng binding, hủy việc lỗi thời và dọn nội dung chỉ khi hết tham chiếu, pin và lệnh giữ. Model offline không làm lùi publication.

Đo riêng từng định dạng, tiếng Việt có dấu, truy vấn song ngữ, ID kỹ thuật và ACL hẹp. So FTS với hybrid trên cùng snapshot, cùng tập câu hỏi có nhãn độc lập và cùng ngân sách. Thử mục tiêu 192, 256, 320 token với overlap 0 hoặc 48 cho văn xuôi. Ghi recall@10, nDCG@10, tỷ lệ mở đúng span, tỷ lệ lặp, token mới trên mỗi thay đổi, p95 và chi phí. Tách tập hiệu chỉnh khỏi tập nghiệm thu theo tài liệu. Không bật profile khi có rò rỉ, sai phiên bản, suy giảm tra ID hoặc không đạt [cổng chất lượng](testing.md). Không nạp bộ đánh giá vào tenant thật.
