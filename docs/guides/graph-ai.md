# Đồ thị và hỏi đáp với AI

[Chỉ mục](../README.md) · [Khởi động cục bộ](docker.md) · [Đánh giá kỹ thuật](../archive/graph-retrieval-review.md)

Áp dụng cho ứng dụng web chạy cùng PostgreSQL. Bản HTML ngoại tuyến có [hướng dẫn riêng](content-graph.md). P8–P17 là các nhóm thay đổi sau P7. Kết quả kiểm thử bên dưới chỉ xác nhận phạm vi đã chạy.

## Duyệt Graph

1. Khi có dữ liệu, Graph mở ở **Tổng quan đồ thị**. Mở từ một nguồn sẽ bắt đầu trong phạm vi nguồn đó. Xem số nút có quyền đọc, loại đối tượng, các bảng và nhóm quan hệ phổ biến trong từng nguồn. Chọn loại để duyệt 12 mục mỗi trang.
2. Chọn nút để xem chi tiết, phiên bản và bằng chứng. Mỗi lần duyệt lân cận yêu cầu tối đa 40 cạnh. Giới hạn token có thể khiến trang ngắn hơn. Dùng **Trang tiếp** và **Quay lại** để đổi vùng xem.
3. Giữ Shift, Ctrl hoặc Command khi chọn nhiều nút. Chọn **Ghim** để cố định hoặc **Ẩn** để bỏ khỏi vùng xem. Ẩn vẫn giữ dữ liệu gốc. Esc bỏ lựa chọn. Dùng Ctrl+Z để quay lại và Ctrl+Shift+Z để làm lại khi tiêu điểm ở Graph. Trên macOS dùng Command thay Ctrl.
4. Ghim chỉ có hiệu lực trong phiên. Lưu góc nhìn hỗ trợ tối đa 100 nút đang hiển thị. Thu hẹp vùng xem trước khi lưu nếu vượt giới hạn.
5. Khi có hơn 100 nút hoặc hơn 200 cạnh, chế độ sơ đồ chuyển sang WebGL2 nếu khả dụng, dự phòng bằng Canvas. Phóng to để xem nhãn bị ẩn khi thu nhỏ. Chế độ danh sách vẫn dùng được để duyệt từng đối tượng.

Nếu kết quả bị cắt, thử giới hạn nguồn, loại quan hệ hoặc số bước. Không thể kết luận hai nút không liên quan khi đã chạm giới hạn duyệt hoặc nguồn chưa bao phủ đầy đủ.

### Từ Incident đến trường được đọc hoặc ghi

1. Trong **Khám phá theo bảng**, chọn **incident**. Nếu bảng chưa xuất hiện trong danh sách nhanh, chọn **Tất cả bảng** hoặc loại **Bảng**. Nút bảng ITSM trong **Nguồn dữ liệu** cũng mở trang phân tích.
2. Xem riêng rule gắn trực tiếp, rule của bảng cha trực tiếp và rule tham chiếu tới bảng. Một rule có thể thuộc nhiều nhóm. Tổng số Business Rule tính theo ID duy nhất trong phần trả về. Bộ lọc trạng thái giúp thu hẹp danh sách. Số đang bật trên thẻ bảng chỉ tính rule trực tiếp trước khi lọc.
3. Chọn một rule để xem các trường **Đọc** và **Ghi**. Mở **Bằng chứng** để đối chiếu vị trí trong mã khi có. Đây là quan hệ phát hiện từ mã nguồn. Rule có thực thi và thay đổi giá trị hay không còn phụ thuộc vào điều kiện và dữ liệu lúc chạy.
4. Chọn tên trường hoặc **Xem chi tiết rule** để mở sơ đồ. Dùng **Về bảng** để tiếp tục với rule và bộ lọc cũ.

Khi nhóm `sys_db_object` chưa đồng bộ đủ, mở **Công việc** để xem lỗi. Kiểm tra kết nối trước khi thử lại. Sau khi đồng bộ, tải lại phạm vi và [xác minh quyền cá nhân](docker.md) nếu cần. Việc thiếu bảng, quyền đọc mã hay định nghĩa trường có thể khiến đồ thị thiếu liên kết.

## Hỏi đáp và kiểm tra bằng chứng

### Hỏi tác động của thay đổi trường

Trong **Toàn đồ thị**, thử “Thay đổi assignment group trên Incident thì có ảnh hưởng gì?” hoặc “Impact of changing incident.assignment_group”. Để tránh nhầm với tài liệu chứa từ “assignment”, giao diện tra cứu bảng trong các nguồn ServiceNow đã chọn, tìm định nghĩa trường tại bảng đó hoặc bảng cha trực tiếp rồi đối chiếu quan hệ đọc và ghi với danh sách Business Rule áp dụng. Nếu có nhiều nguồn cùng tên bảng, chọn nguồn trước khi phân tích.

Giao diện duyệt tối đa 12 trang cạnh liên quan và kiểm tra mã cùng điều kiện của tối đa 6 rule đang bật. Chọn tên rule để mở nút hoặc **Xem mã và điều kiện** để đối chiếu trích đoạn. Các câu diễn giải tự động chỉ áp dụng cho một số mẫu mã nhận diện được. Rule khác vẫn hiển thị quan hệ đọc, ghi và bằng chứng khả dụng. Cảnh báo thiếu liên kết vẫn có thể xuất hiện khi đồng bộ đã xong. Phân tích này chưa bao quát Flow Designer, thông báo, mọi UI Action hay tác động động lúc chạy.

### Phạm vi và nguồn trích dẫn

- **Hỏi AI** mặc định tìm trên toàn đồ thị trong các nguồn đã chọn, kể cả nút chưa mở trên màn hình. Chọn **Chọn nguồn** để thay đổi phạm vi. Nếu cần tài liệu riêng, bật **Thư viện riêng** trước khi chọn tất cả. **Hỏi AI về nút này** giới hạn trích đoạn theo nút. Chọn **Toàn đồ thị** để bỏ giới hạn. Nút **Tổng quan** trong chat đếm theo nguồn mà không gọi mô hình.

- Từ **Hỏi AI**, thử “Có bao nhiêu bảng?” hoặc “Có bao nhiêu Business Rule đang bật?”. Với mẫu được nhận diện trong phạm vi chung, máy chủ đếm trực tiếp trên snapshot. Đọc riêng số bản ghi thiếu trạng thái. Câu hỏi có thêm điều kiện tên bảng hoặc nguồn không được tự rút gọn thành phép đếm toàn cục.
- Để hỏi về một nút, mở chi tiết nút trước. Xem đoạn trích dưới câu trả lời, chọn số trích dẫn để đi tới nguồn. Nếu AI cục bộ tắt hoặc chưa sẵn sàng, vẫn có thể xem các đoạn đã tìm được.
- Máy chủ chọn tối đa bốn đoạn, ưu tiên độ liên quan và sự đa dạng nguồn bằng chứng. Mỗi đoạn tối đa 1.200 ký tự. Khi đoạn dài hơn, hệ thống tìm câu phù hợp trong giới hạn. Khi chọn tài liệu, bước tìm mục con xét tối đa 32 mục. Đọc cảnh báo thiếu dữ liệu trước khi kết luận.
- Client tích hợp cần cập nhật theo [hợp đồng bằng chứng](../contracts/api.md). Máy chủ kiểm tra chữ ký trước khi gọi mô hình và kiểm tra lại quyền trước khi trả kết quả. Chữ ký không đảm bảo mô hình hiểu đúng nghĩa. Khi bằng chứng thiếu hoặc xung đột, mở nguồn để đối chiếu.

## Đối chiếu triển khai

| Nhóm | Thay đổi chính | Mã hoặc bài kiểm thử |
| --- | --- | --- |
| P8 | Tạo dữ liệu tổng hợp có phiên bản, quyền và quan hệ trong PostgreSQL riêng | [Kịch bản đo](../../tests/perf/browse.perf.ts) |
| P9 | Lọc trường theo quyền gốc và hiện tại, tính thống kê theo nguồn, dùng lại thống kê nếu cùng phạm vi | [Phân giải](../../src/context/resolve.ts) |
| P10 | Lưu cặp cạnh theo phiên bản, duyệt nhánh trước khi lấy chi tiết, kiểm tra quyền hai đầu và bằng chứng | [Duyệt Graph](../../src/retrieval/browse.ts) |
| P11 | Tìm ID, bí danh, từ khóa và vector, hợp nhất thứ hạng và kiểm tra tính ổn định của trang | [Tìm kiếm](../../src/retrieval/pinned.ts) |
| P12 | Chọn đoạn theo ngân sách, xác minh thứ tự bằng chứng, hỗ trợ mở rộng một bước với quan hệ chỉ định | [Bằng chứng](../../src/context/evidence.ts) |
| P13 | Đếm bằng SQL, kiểm tra trích dẫn, câu phủ định và số liệu | [Trả lời](../../src/http/localAnswer.ts) |
| P14 | Dựng Graph theo kích thước, chọn nhiều nút, ẩn, ghim và lịch sử | [Trình vẽ](../../apps/web/graph-renderer.js) · [Tương tác](../../apps/web/graph.js) |
| P15 | Xuất bản theo lô, tính quota, xử lý tác vụ mất quyền, gom lô E5 và dựng lại chỉ mục | [Xuất bản](../../src/publish/commit.ts) · [E5](../../src/enrichment/e5.ts) |
| P16 | Đo lượt đầu và p50, p95, p99, kiểm tra timeout và khả năng lọc dữ liệu ẩn | [Kết quả và cách chạy](../engineering/benchmark.md) |
| P17 | Kiểm thử tích hợp và đối chiếu giới hạn | [Đánh giá](../archive/graph-retrieval-review.md) |

## Nâng cấp từ migration 077

1. Trước lần khởi động áp dụng thay đổi, sao lưu PostgreSQL cùng kho tệp và cấu hình tương ứng. Giữ nguyên mật khẩu DB. Dự trù thời gian tạo chỉ mục và điền dữ liệu hiện có. Khởi động lại sẽ làm hết hiệu lực liên kết đăng nhập cũ.
2. Khi sẵn sàng, chạy `pnpm local` theo [hướng dẫn P6](docker.md). Trình khởi chạy áp dụng migration theo thứ tự trong giao dịch. Nếu gặp `migration_drift`, đối chiếu phiên bản và checksum với bản đã triển khai trước khi thử lại. Giữ nguyên lịch sử migration.
3. Kiểm tra `curl.exe http://127.0.0.1:8787/ready`. Mở liên kết đăng nhập mới, phân giải lại ngữ cảnh, thử tìm một ID đã biết, mở một cạnh và đối chiếu trích dẫn. Không ghi liên kết đăng nhập vào nhật ký.
4. Nếu cần quay lui sau khi đã nâng cấp, phục hồi bản sao đồng bộ với mã ứng dụng cũ. Các kiểm thử bên dưới chạy trên dữ liệu cách ly. Kiểm tra [phiên bản schema](../engineering/data-model.md) trên từng DB cá nhân.

| Migration | Tác dụng |
| --- | --- |
| [078](../../db/migrations/078_visibility.sql) | Tối ưu kiểm tra quyền, tổng hợp số lượng và mã băm tập dữ liệu được đọc |
| [079](../../db/migrations/079_snapshot_guard.sql) | Ghi dấu thay đổi nguồn và ánh xạ bằng trigger |
| [080](../../db/migrations/080_local_edges.sql) | Điền bảng cạnh nội bộ và duy trì theo phiên bản |
| [081](../../db/migrations/081_semantic_search.sql) | Bổ sung chỉ mục HNSW và nhánh tìm kiếm ngữ nghĩa |
| [082](../../db/migrations/082_targeted_reads.sql) | Thu hẹp ứng viên từ khóa và đọc theo ID |
| [083](../../db/migrations/083_graph_window.sql) | Thu hẹp phạm vi duyệt theo các nút đang xét |
| [084](../../db/migrations/084_search_windows.sql) | Lập chỉ mục nhãn và phân trang theo UUID |
| [085](../../db/migrations/085_graph_focus.sql) | Bổ sung project_slice và thu hẹp graph_window |
| [086](../../db/migrations/086_table_analysis.sql) | Phân tích theo bảng bằng table_analysis |
| [087](../../db/migrations/087_focused_analysis.sql) | Thêm graph_effects, focused_analysis và cập nhật table_analysis |
| [088](../../db/migrations/088_pinned_window.sql) | Cập nhật graph_window theo phiên bản đã chốt |
| [089](../../db/migrations/089_mapping_management.sql) | Giới hạn quyền quản lý mapping trên tài liệu của quản trị viên sở hữu |
| [090](../../db/migrations/090_shared_graph.sql) | Đọc Graph đã xuất bản trong tenant mà không cần xác minh PDI cá nhân |

Ngày 25/12/2026, [hợp đồng](../contracts/README.md) có 98 thao tác HTTP, 5 tool MCP qua HTTP và 11 tool Copilot qua stdio. Xem [hướng dẫn nâng cấp structure-v6](../engineering/graph.md) và [phân tích độ phủ](../archive/graph-analysis-review.md). Các số đo dưới đây thuộc lần chạy trước.

## Kết quả xác minh ngày 21/12/2026

Bộ kiểm thử Linux qua Docker đạt 248/248 trên 44 tệp. Kiểm thử trình duyệt đạt 9/9 khi bật Qwen cục bộ. Hợp đồng tại thời điểm đó gồm 95 thao tác HTTP và 5 công cụ MCP. [Báo cáo đo](../engineering/benchmark.md) tách thời gian tạo ngữ cảnh lần đầu khỏi lần phân giải lại. Chưa đo tải đồng thời ở quy mô lớn, độ chính xác trên bộ câu hỏi doanh nghiệp, FPS thực tế hoặc đồng bộ trực tiếp với ServiceNow trong đợt này.

Chạy các kiểm tra sau từ thư mục gốc khi có đủ phụ thuộc. Hai dòng cuối bật kiểm thử trình duyệt với mô hình cục bộ trong môi trường thử nghiệm.

```powershell
node node_modules/typescript/bin/tsc --noEmit
python tests/contracts_test.py
node --test tests/graph.test.cjs tests/docs.test.cjs tests/explorer.test.cjs
$env:TEST_LOCAL_CHAT='1'
node scripts/e2e.ts
```
