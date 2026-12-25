# Context Lake

Context Lake nhập tài liệu và metadata ServiceNow, lập đồ thị quan hệ và trả kết quả kèm bằng chứng theo [chính sách đọc chung](docs/engineering/security.md#đọc-chung-trong-tenant). Repo có API, Worker, giao diện web và tích hợp Copilot. Việc nghiệm thu production vẫn cần bằng chứng riêng.

| Bạn muốn | Bắt đầu ở đây |
|---|---|
| Nhận bàn giao | [Sổ tay kỹ thuật và các giới hạn](docs/engineering/README.md) · [Mục lục theo công việc](docs/README.md) |
| Chạy ứng dụng | [Linux, SSH và Windows](docs/guides/native.md) với `pnpm native` · [Docker cá nhân](docs/guides/docker.md) với `pnpm local` |
| Dùng dữ liệu | [ServiceNow](docs/contracts/connectors/servicenow.md) · [Graph và hỏi đáp](docs/guides/graph-ai.md) · [GitHub Copilot](docs/guides/copilot-graph.md) |
| Xem tệp ngoại tuyến | Mở [explorer/index.html](explorer/index.html) rồi chọn Markdown, TXT hoặc JSON. [Giới hạn của trình xem](docs/guides/content-graph.md) |
| Kiểm tra thay đổi | `pnpm typecheck`, `pnpm regression`, [Vitest và E2E trên môi trường thử](docs/engineering/README.md#kiểm-thử) |

Lần đầu dùng, tải một tệp trong **Tài liệu riêng** hoặc kết nối một nguồn đã được phép đọc. Sau khi xuất bản, mở **Đồ thị** để đối chiếu trích dẫn với nội dung gốc. Nếu cần sinh câu trả lời, xem [AI trong Docker](docs/guides/docker.md#hỏi-đáp-trong-docker) hoặc [AI trên devbox](docs/guides/native.md).
