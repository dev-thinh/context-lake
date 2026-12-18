# Context Lake

**[P4 · Đồ thị và bằng chứng](docs/phases/P4-run.md)** · Worker dựng đồ thị khi publish. Dùng `pnpm graph` để xem snapshot, duyệt, tìm đường đi, phân tích tác động và dựng lại. G4 còn chờ nghiệm thu độc lập.

**[P3 · Nhập File và metadata ServiceNow](docs/phases/P3-run.md)** · Đã kiểm thử File trên PostgreSQL và đọc metadata giới hạn trên PDI. G3 còn chờ kiểm chứng đầy đủ và duyệt độc lập. Graph Explorer vẫn đọc tệp cục bộ.

**[P2 · Kết nối và điều phối đồng bộ](docs/phases/P2-run.md)** · Đã có luồng quản trị, hàng đợi và worker mô phỏng. G2 còn chờ duyệt độc lập.

[Lưu trữ và vòng đời trước P2](docs/phases/P1.5.md) · P1.5 đã có kho object cục bộ, chống trùng phiên bản và lịch sử quyền theo revision. [Kết quả kiểm tra](docs/phases/P1-run.md)

**[Kiểm chứng P0 và P1](docs/phases/P1-run.md)** · Đã có API quản trị tối thiểu, worker kiểm tra trạng thái, xác thực bearer, mô hình tài nguyên và SDK chỉ đọc. Kiểm thử tự động đã chạy trên PostgreSQL 17. G0 và G1 còn chờ duyệt độc lập.

**[Bắt đầu với bộ tài liệu](docs/README.md)** · [Mở Graph Explorer bản một tệp](Graph-Explorer.html) · [Kế hoạch P0–P8](docs/phases/README.md)

Đây là thiết kế cho một hệ thống mới. Pilot đầu tiên gồm File và ServiceNow chỉ đọc. Xem [hành trình kết nối](docs/connectors/management.md), [hồ sơ ServiceNow](docs/connectors/servicenow.md), [OpenAPI](docs/contracts/openapi.json) và [sổ tay triển khai](docs/engineering.md). Thư mục gồm tài liệu sản phẩm, kế hoạch kỹ thuật, một trình xem đồ thị dữ liệu chạy cục bộ và các bài kiểm tra trình xem. Backend production chưa được triển khai.

Mở `explorer/index.html` trực tiếp bằng trình duyệt. Ban đầu có **0 nguồn, 0 nút, 0 cạnh**. Chọn tệp Markdown, TXT hoặc JSON để xem cấu trúc và các tham chiếu rõ ràng giữa dữ liệu đã nhập. File và ghi chú chỉ giữ trong tab. Xem [hướng dẫn và giới hạn](docs/content-graph.md) trước khi xuất nội dung.

Dùng Node để chạy `node tests/graph.test.cjs` và `node tests/docs.test.cjs` từ thư mục này. Kiểm tra schema và các ví dụ bằng `python3 tests/contracts_test.py` với Python 3.10+ và jsonschema 4.x hỗ trợ Draft 2020-12. Kiểm thử DOM ở `tests/explorer.test.cjs` cần linkedom 0.18.15 trong đường dẫn module. Giao diện không phụ thuộc vào gói đó. Không cần cài dịch vụ, đăng nhập hay nạp dữ liệu mẫu để mở giao diện.
