# Đo tốc độ duyệt Context Lake

## Kiểm tra riêng bước chọn trích đoạn inspect

Ngày 25/12/2026, đo trên dữ liệu tổng hợp gồm 20 node Business Rule và 60 trích đoạn ngắn, phân phối luân phiên, ngân sách 6.000 token E5. Cả hai cách chọn cùng 31 trích đoạn trong bốn lượt đo. Duyệt tuần tự gọi bộ đếm 32 lần, [fittingPrefix](../../src/retrieval/service.ts) gọi 8 lần. Phép đo chỉ tính bước chọn số trích đoạn vừa ngân sách. Chưa đo thời gian SQL, truyền MCP hoặc độ chính xác trên câu hỏi thực tế.

## Chạy lại bằng PowerShell

Cần Docker, Node.js và các gói của dự án. Script tạo PostgreSQL riêng trên cổng loopback ngẫu nhiên, sau đó dọn container thử nghiệm.

```powershell
$env:BENCH_SIZE='100000'
$env:BENCH_RUNS='10'
$env:BENCH_TIMEOUT_MS='20000'
node scripts/bench-browse.ts
Get-Content artifacts/bench/browse-100000.json
```

Mỗi lần chạy ghi đè báo cáo cùng kích thước. Giới hạn thời gian áp dụng cho từng câu SQL. Khi gặp timeout, xem tên thao tác và mẫu đã chạy trong JSON. Bài đo thất bại nếu truy vấn hết giờ, sai đường đi, sai tổng số, trả sai bằng chứng hoặc lộ bản ghi ẩn trong các trường hợp kiểm tra.

## Kết quả tại 100.000 tài nguyên

Máy Ryzen 7 5800H, Docker 16 CPU logic, khoảng 11,4 GiB RAM, PostgreSQL 17 với pgvector 0.8.1. Mỗi tài nguyên có phiên bản, ACL, chunk và bản ghi Graph. Cây nhị phân có 99.999 cạnh, 10% tài nguyên bị ẩn. Dữ liệu tổng hợp, một người đọc, không gửi dữ liệu cá nhân. Đo từ hàm truy vấn Node.js đến PostgreSQL trong giao dịch thử nghiệm. Tắt ép kế hoạch truy vấn sau khi tạo dữ liệu và chạy ANALYZE trước khi đo.

Đơn vị ms. Cột trước tối ưu lấy p95 của ba lượt sau lượt đầu. Cột sau dùng mười lượt sau lượt đầu. Trong mẫu nhỏ này, p95 và p99 đều là giá trị lớn nhất. Bộ kiểm thử Docker khác chạy đồng thời trên máy nên số liệu chỉ có tính định hướng.

| Thao tác | p95 trước | Lượt đầu sau | p50 sau | p95 và p99 sau |
| --- | ---: | ---: | ---: | ---: |
| Phân giải lại cùng phạm vi | — | 12 | 14 | 25 |
| Tìm bằng ID | — | 57 | 50 | 65 |
| Tổng quan | 4.155 | 25 | 18 | 26 |
| Danh sách 12 mục | 4.002 | 71 | 53 | 93 |
| Từ khóa hiếm | 9.997 | 440 | 378 | 453 |
| Mở rộng từ gốc | Quá 20 giây | 38 | 32 | 44 |
| Tìm đường hai bước | Quá 20 giây | 36 | 38 | 41 |

Tạo dữ liệu mất 54.628 ms. Phân giải ngữ cảnh lần đầu mất 4.291 ms so với 4.215 ms trong lần đo ban đầu. Phép đo một lần này chưa cho thấy cải thiện. Lần phân giải lại chỉ tận dụng thống kê đã tính khi còn snapshot hợp lệ cùng phạm vi và dấu thay đổi khớp. Lượt đầu của từng thao tác không đảm bảo bộ nhớ đệm hệ điều hành trống.

Phép đo chưa bao gồm HTTP, dựng hình, E5, sinh câu trả lời, đồng bộ nguồn ngoài hay tải đồng thời của nhiều người đọc. Cần đo riêng trường hợp nút nhiều cạnh, dữ liệu có ánh xạ chéo nguồn, truy vấn phổ biến và tập câu hỏi có đáp án được người phụ trách xác nhận. Xem [đánh giá và hướng áp dụng](../archive/graph-retrieval-review.md).
