# Context Lake

**[Chạy Phase 1 và xem bằng chứng G1](docs/phases/P1-run.md)** · Backend TypeScript hiện có mô hình nguồn, tài nguyên, phiên bản, quyền từng trường, SDK chỉ đọc và bộ thử connector giả. Chạy `pnpm install --frozen-lockfile`, `pnpm typecheck` và `pnpm exec vitest run tests/p0 tests/p1` với Node.js 24.19.0. Chưa nghiệm thu G0 và G1.

**[Bắt đầu với bộ tài liệu](docs/README.md)** · [Mở Graph Explorer bản một tệp](Graph-Explorer.html) · [Kế hoạch P0–P8](docs/phases/README.md)

Đây là thiết kế cho một hệ thống mới. Pilot đầu tiên gồm File và ServiceNow chỉ đọc. Xem [hành trình kết nối](docs/connectors/management.md), [hồ sơ ServiceNow](docs/connectors/servicenow.md), [OpenAPI](docs/contracts/openapi.json) và [sổ tay triển khai](docs/engineering.md). Thư mục gồm tài liệu sản phẩm, kế hoạch kỹ thuật, một trình xem đồ thị dữ liệu chạy cục bộ và các bài kiểm tra trình xem. Backend production chưa được triển khai.

Mở `explorer/index.html` trực tiếp bằng trình duyệt. Ban đầu có **0 nguồn, 0 nút, 0 cạnh**. Chọn tệp Markdown, TXT hoặc JSON để xem cấu trúc và các tham chiếu rõ ràng giữa dữ liệu đã nhập. File và ghi chú chỉ giữ trong tab. Xem [hướng dẫn và giới hạn](docs/content-graph.md) trước khi xuất nội dung.

Dùng Node để chạy `node tests/graph.test.cjs` và `node tests/docs.test.cjs` từ thư mục này. Kiểm tra schema và các ví dụ bằng `python tests/contracts_test.py` với Python 3.10+ và jsonschema 4.x hỗ trợ Draft 2020-12. Kiểm thử DOM ở `tests/explorer.test.cjs` cần linkedom 0.18.15 trong đường dẫn module. Giao diện không phụ thuộc vào gói đó. Không cần cài dịch vụ, đăng nhập hay nạp dữ liệu mẫu để mở giao diện.
