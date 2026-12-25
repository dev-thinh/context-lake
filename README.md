# Context Lake

Context Lake nhập tài liệu và metadata ServiceNow, lập đồ thị quan hệ và trả kết quả kèm bằng chứng theo [chính sách đọc chung](docs/security.md#đọc-chung-trong-tenant). Repo có API, Worker, giao diện web và tích hợp Copilot. Việc nghiệm thu production vẫn cần bằng chứng riêng.

| Bạn muốn | Bắt đầu ở đây |
|---|---|
| Nhận bàn giao | [Sổ tay kỹ thuật và các giới hạn](docs/engineering.md) · [Mục lục theo công việc](docs/README.md) |
| Chạy ứng dụng | [Linux, SSH và Windows](docs/native.md) với `pnpm native` · [Docker cá nhân](docs/phases/P6-run.md) với `pnpm local` |
| Dùng dữ liệu | [ServiceNow](docs/connectors/servicenow.md) · [Graph và hỏi đáp](docs/phases/P8-P17-run.md) · [GitHub Copilot](docs/copilot-graph.md) |
| Xem tệp ngoại tuyến | Mở [explorer/index.html](explorer/index.html) rồi chọn Markdown, TXT hoặc JSON. [Giới hạn của trình xem](docs/content-graph.md) |
| Kiểm tra thay đổi | `pnpm typecheck`, `pnpm regression`, [Vitest và E2E trên môi trường thử](docs/engineering.md#kiểm-thử) |

Lần đầu dùng, tải một tệp trong **Tài liệu riêng** hoặc kết nối một nguồn đã được phép đọc. Sau khi xuất bản, mở **Đồ thị** để đối chiếu trích dẫn với nội dung gốc. Nếu cần sinh câu trả lời, xem [AI trong Docker](docs/phases/P6-run.md#hỏi-đáp-trong-docker) hoặc [AI trên devbox](docs/native.md).
