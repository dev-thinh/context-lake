# Context Lake

[Chạy Native trên devbox Linux](docs/native.md) · Dùng `pnpm native` trên devbox hoặc `pnpm local` với Docker trên máy cá nhân.

[Dùng Graph đã lưu trong GitHub Copilot](docs/copilot-graph.md)

**[P8–P17 · Graph, truy xuất và AI](docs/phases/P8-P17-run.md)** · [Đo hiệu năng trên 100.000 tài nguyên](docs/benchmark.md)

**[P7 · Ngữ cảnh riêng, duyệt nhóm và hạn mức](docs/phases/P7-run.md)** · Chọn phần tài liệu để duyệt, xem hạn mức và đối chiếu khác biệt theo quyền. G7 còn chờ kiểm chứng với hai tài khoản ServiceNow thật và duyệt độc lập.

**[P6 · Ứng dụng web, REST và MCP](docs/phases/P6-run.md)** · Bật Docker Desktop và chạy `pnpm local` để mở thư viện riêng, Graph Explorer và quản trị trên máy cá nhân. Thêm ServiceNow từ **Nguồn dữ liệu → Thêm kết nối** theo [hướng dẫn](docs/phases/P6-run.md#nguồn-ngoài). Dữ liệu lưu trong volume riêng. G6 còn chờ nghiệm thu độc lập trên nguồn thật.

**[P5 · Chia đoạn và tìm kiếm kết hợp](docs/phases/P5-run.md)** · Tìm theo ID, alias và FTS sau publish. Ứng dụng một người dùng chạy multilingual-e5-small cục bộ trên CPU và lưu vector 384 chiều trong pgvector. G5 còn chờ duyệt độc lập.

**[P4 · Đồ thị và bằng chứng](docs/phases/P4-run.md)** · Worker dựng đồ thị khi publish. Dùng `pnpm graph` để xem snapshot, duyệt, tìm đường đi, phân tích tác động và dựng lại. G4 còn chờ nghiệm thu độc lập.

**[P3 · Nhập File và metadata ServiceNow](docs/phases/P3-run.md)** · Đã kiểm thử File trên PostgreSQL và đọc metadata giới hạn trên PDI. G3 còn chờ kiểm chứng đầy đủ và duyệt độc lập. Graph Explorer vẫn đọc tệp cục bộ.

**[P2 · Kết nối và điều phối đồng bộ](docs/phases/P2-run.md)** · Đã có luồng quản trị, hàng đợi và worker mô phỏng. G2 còn chờ duyệt độc lập.

[Lưu trữ và vòng đời trước P2](docs/phases/P1.5.md) · P1.5 đã có kho object cục bộ, chống trùng phiên bản và lịch sử quyền theo revision. [Kết quả kiểm tra](docs/phases/P1-run.md)

**[Kiểm chứng P0 và P1](docs/phases/P1-run.md)** · Đã có API quản trị tối thiểu, worker kiểm tra trạng thái, xác thực bearer, mô hình tài nguyên và SDK chỉ đọc. Kiểm thử tự động đã chạy trên PostgreSQL 17. G0 và G1 còn chờ duyệt độc lập.

**[Bắt đầu với bộ tài liệu](docs/README.md)** · [Mở Graph Explorer](explorer/index.html) · [Kế hoạch P0–P8](docs/phases/README.md)

Đây là thiết kế cho một hệ thống mới. Pilot đầu tiên gồm File và ServiceNow chỉ đọc. Xem [hành trình kết nối](docs/connectors/management.md), [hồ sơ ServiceNow](docs/connectors/servicenow.md), [OpenAPI](docs/contracts/openapi.json) và [sổ tay triển khai](docs/engineering.md). Thư mục gồm tài liệu sản phẩm, kế hoạch kỹ thuật, một trình xem đồ thị dữ liệu chạy cục bộ và các bài kiểm tra trình xem. Backend production chưa được triển khai.

Với bản ngoại tuyến một tệp, mở `explorer/index.html` trực tiếp bằng trình duyệt. Ban đầu có **0 nguồn, 0 nút, 0 cạnh**. Chọn tệp Markdown, TXT hoặc JSON để xem cấu trúc và các tham chiếu rõ ràng giữa dữ liệu đã nhập. File và ghi chú chỉ giữ trong tab. Xem [hướng dẫn và giới hạn](docs/content-graph.md) trước khi xuất nội dung.

Dùng Node để chạy `node tests/graph.test.cjs` và `node tests/docs.test.cjs` từ thư mục này. Kiểm tra schema và các ví dụ bằng `python3 tests/contracts_test.py` với Python 3.10+ và jsonschema 4.x hỗ trợ Draft 2020-12. Kiểm thử DOM ở `tests/explorer.test.cjs` cần linkedom 0.18.15 trong đường dẫn module. Giao diện không phụ thuộc vào gói đó. Không cần cài dịch vụ, đăng nhập hay nạp dữ liệu mẫu để mở giao diện.
## Graph và hỏi đáp trên máy cá nhân

### Duyệt đồ thị lớn

Graph mặc định mở **Tổng quan đồ thị** khi có nguồn. Trong **Khám phá theo bảng**, chọn **incident** rồi chọn một Business Rule để xem trường được đọc hoặc ghi và mở bằng chứng. Nút **Về bảng** giữ lựa chọn khi trở về từ sơ đồ. Xem [hướng dẫn duyệt theo bảng và xử lý thiếu dữ liệu](docs/phases/P8-P17-run.md).

Phần tổng quan, danh sách, tra cứu nút và mở rộng một bước lọc trong PostgreSQL trước khi trả dữ liệu về ứng dụng. Mỗi nhánh tìm kiếm lấy tối đa 5.000 ứng viên trước khi kết hợp kết quả. Tìm đường, phân tích tác động và mở rộng nhiều bước vẫn có giới hạn 20.000 dòng đầu vào. Cảnh báo vượt giới hạn có nghĩa là chưa đủ dữ liệu để kết luận.

Chạy `node scripts/bench-browse.ts` với Docker để đo trên PostgreSQL cách ly. Có thể đặt `BENCH_SIZE` và `BENCH_RUNS`. Xem [hướng dẫn benchmark](docs/benchmark.md) và [đánh giá Graph, truy xuất và AI](docs/graph-retrieval-review.md).

### Hỏi đáp

Với cấu hình CPU trên máy này, chọn **Tài liệu riêng → Tải tệp lên**. Đợi tài liệu được xuất bản, chọn **Đồ thị** ở dòng tài liệu rồi bấm **Hỏi AI** ở góc trên bên phải. Chat tra cứu trong phạm vi được chọn. Khi chưa có nguồn, ô nhập bị khóa. Câu trả lời được đối chiếu với một trích đoạn và có thể vẫn thiếu ngữ cảnh. Bấm trích dẫn để kiểm tra.

Để dùng llama.cpp, đặt [Qwen3-0.6B-Q8_0.gguf](https://huggingface.co/Qwen/Qwen3-0.6B-GGUF/tree/main) trong `artifacts/models/`, đặt `COMPOSE_PROFILES=llama` và `LAKE_CHAT=llama` trong `.env` rồi chạy `pnpm local`. Dịch vụ mô hình chỉ có trong mạng Docker của dự án. Kiểm tra bằng `docker compose -p lake-personal -f compose.local.yaml exec app node scripts/compare-chat.ts`. Để đổi sang Ollama, bỏ `COMPOSE_PROFILES=llama` và dùng cấu hình phía dưới.

Trong **Khám phá**, chọn **Xếp theo hướng liên kết** để xếp lại quanh nút đang chọn. **Hỏi AI** tìm trong phạm vi hiện tại. **Hỏi AI về nút này** chỉ lấy trích đoạn từ nút đó. **Quan hệ trực tiếp** đọc graph một bước, dùng được cả khi tắt mô hình. Chọn tên nguồn trong câu trả lời để mở nút. Lịch sử chat chỉ tồn tại trong màn hình hiện tại.

Mặc định phần sinh câu trả lời tắt. Chỉ chủ môi trường cá nhân có thể bật Qwen3 0.6B. Kiểm tra trước dung lượng đĩa cho cả image Ollama, mô hình, cache và cơ sở dữ liệu. Nếu đủ chỗ, đặt `LAKE_CHAT=ollama` trong `.env` rồi chạy từ thư mục dự án đã thiết lập theo hướng dẫn P6.

```sh
docker compose -p lake-personal -f compose.local.yaml --profile ai up -d --wait
docker compose -p lake-personal -f compose.local.yaml exec ollama ollama pull qwen3:0.6b
docker compose -p lake-personal -f compose.local.yaml exec app node scripts/compare-chat.ts
pnpm local:login
```

Phép thử dùng câu hỏi giả lập với và không có bằng chứng để kiểm tra riêng bước tổng hợp. Lần đầu có thể gồm thời gian nạp mô hình. Phép thử chưa đo chất lượng tìm kiếm trên dữ liệu công ty. Hệ thống kiểm tra đoạn trích có trong nguồn được gửi lên, nhưng AI vẫn có thể diễn giải sai. Đối chiếu nguồn trước khi sử dụng câu trả lời.

Trên devbox cá nhân, giữ cổng web ở loopback và dùng chuyển tiếp cổng được công ty cho phép. Cấu hình này không mở cổng Ollama ra host và không dành cho máy chủ dùng chung nhiều người. Để tắt, đặt `LAKE_CHAT=off`, chạy lại `pnpm local` và dừng dịch vụ `ollama` trong cùng dự án Docker.
