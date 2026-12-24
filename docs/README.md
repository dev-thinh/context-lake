# Universal Context Lake · Bộ tài liệu sản phẩm và kỹ thuật

[Dùng Graph đã lưu trong GitHub Copilot](copilot-graph.md)

Thiết kế ban đầu ngày 18/12/2026 · Cập nhật triển khai ngày 21/12/2026

**[Bản nâng cấp P8–P17](phases/P8-P17-run.md)** · [Chạy ứng dụng](phases/P6-run.md) · [Đánh giá kỹ thuật](graph-retrieval-review.md) · [Đo hiệu năng](benchmark.md)

**[Mở Graph Explorer](../explorer/index.html)** · [Đồ thị nội dung](content-graph.md) · [Lộ trình và 57 nhiệm vụ](phases/README.md)

## Bắt đầu

Hệ thống mới có **0 nguồn nội dung, 0 tài liệu, 0 node và 0 cạnh**. Chỉ dữ liệu thực sự được nhập mới tạo graph. Mục tiêu là cho người dùng và agent xem được bên trong tài liệu, bản ghi, schema và những nguồn được cấp quyền, rồi lần theo bằng chứng liên kết chúng. Một người có thể bắt đầu từ một file riêng. Nhóm có thể chia sẻ cùng một tập dữ liệu và nhận bản mới sau khi publish.

Các chương thiết kế và kế hoạch mô tả mục tiêu. Đọc các hướng dẫn chạy từng giai đoạn để biết chức năng hiện có. Các tên tổ chức, record và tài liệu trong ví dụ dành cho thiết kế và kiểm thử. Chưa có dịch vụ production, số liệu tải thực hoặc dữ liệu khách hàng. Bản HTML ngoại tuyến giữ dữ liệu trong tab. Ứng dụng Docker lưu dữ liệu trong volume, hỗ trợ ServiceNow, Graph và hỏi đáp cục bộ.

## Lần đầu đọc tài liệu

- **Muốn kết nối ServiceNow** — Đọc [quy trình vận hành kết nối](connectors/management.md) rồi tới [OAuth, bảng, phân trang và xử lý ACL](connectors/servicenow.md). Trên ứng dụng cục bộ, xem [hướng dẫn thêm kết nối](phases/P6-run.md#nguồn-ngoài).
- **Muốn agent bắt đầu build** — Đọc [sổ tay kỹ thuật](engineering.md), [hợp đồng truyền dữ liệu](contracts/README.md) và [P0](phases/P0.md). Khởi tạo rỗng. Đối chiếu từng task với ca nghiệm thu theo cổng.
- **Muốn xem graph ngay** — Mở [Graph Explorer](../explorer/index.html), chọn file của bạn. Để tạo bản một tệp, chạy `node scripts/explorer-html.ts` từ gốc repo và mở `artifacts/Graph-Explorer.html`. Tách heading và tham chiếu rõ ràng tại trình duyệt. Không chạy mô hình, không truyền file đi.
- **Muốn biết sản phẩm khi hoàn thiện có những màn hình gì** — Xem [quy trình và giao diện](product.md) và [Graph Explorer](content-graph.md).

## Đọc theo công việc

| Bạn cần quyết định | Đọc trước | Kết quả cần có |
|---|---|---|
| Sản phẩm giải quyết vấn đề gì? | [Rà soát thiết kế](review.md) và [đặc tả FR01–FR18](specification.md) | Phạm vi pilot, rủi ro, nhu cầu người dùng và kết quả mong đợi |
| Graph hiển thị dữ liệu nào? | [Đồ thị nội dung và UI](content-graph.md) | Phân biệt tài nguyên, mục tài liệu, trường, quan hệ có bằng chứng và lớp riêng |
| Thêm một tích hợp mới thế nào? | [SDK](connectors/sdk.md), [Connection Manager](connectors/management.md) và [ServiceNow](connectors/servicenow.md) | Capability, giới hạn egress, credential, khám phá, phê duyệt và adapter |
| Khi nào sinh quan hệ và vector? | [Dựng đồ thị](graph.md) và [chia đoạn, embedding](processing.md) | Phân giải thực thể, bằng chứng, cập nhật tối thiểu, chi phí |
| Có thể kiểm tra interface nào? | [Hợp đồng](contracts/README.md), [REST](contracts/openapi.json), [MCP](contracts/mcp-tools.json), [job](contracts/jobs.schema.json), [DDL](contracts/schema.sql) | Dữ liệu trao đổi, lỗi và các ràng buộc DB có thể kiểm tra |
| Xây các thành phần nào? | [Kiến trúc và ADR](architecture.md), [mô hình dữ liệu](data-model.md) | Ranh giới module, bảng, khóa, version, chỉ mục và transaction |
| Cập nhật nhiều nguồn thế nào? | [Connector và đồng bộ](ingestion.md) | Giao diện adapter, checkpoint, webhook, quét bù, xóa và phục hồi |
| Truy vấn đúng phiên bản ra sao? | [Retrieval và graph](retrieval.md), [API và MCP](api.md) | Chọn snapshot, coverage, tìm kiếm, impact, bằng chứng và lỗi |
| Bảo vệ dữ liệu và chi phí thế nào? | [Bảo mật](security.md), [hạn mức và chi phí](cost.md) | Quyền, tuổi thọ dữ liệu, chống lạm dụng, giữ trước và đối soát |
| Làm sao biết sẵn sàng? | [Kiểm thử](testing.md), [vận hành](operations.md) | Bộ dữ liệu thử, hồi quy, SLO đề xuất, backup và xử lý sự cố |
| Bắt đầu lập trình từ đâu? | [Kế hoạch thực thi](phases/README.md) | Nhiệm vụ, phụ thuộc, người chịu trách nhiệm, bằng chứng, cổng và cách quay lui |

## Mốc bàn giao

| Phase | Bản có thể nghiệm thu |
|---|---|
| [P0](phases/P0.md) | Khởi tạo rỗng, xác thực, tenant và quyền DB |
| [P1](phases/P1.md) | Tài nguyên, định danh, quyền và SDK chung |
| [P2](phases/P2.md) | Kết nối, test, discovery, duyệt và sync engine |
| [P3](phases/P3.md) | Nhập File và ServiceNow chỉ đọc, publication và kiểm tra đồng bộ |
| [P4](phases/P4.md) | Entity resolution, liên kết cấu hình với tài liệu và bảo trì graph |
| [P5](phases/P5.md) | Chunk, embedding tùy chọn, retrieval có trích dẫn |
| [P6](phases/P6.md) | REST, MCP, Graph Explorer, quản trị, tài liệu, nguồn và jobs |
| [P7](phases/P7.md) | [Chạy thử P7](phases/P7-run.md), [ngữ cảnh developer và tác động theo quyền](phases/P7-context.md), cá nhân hóa, duyệt chia sẻ, hạn mức và đối soát chi phí |
| [P8](phases/P8.md) | Diễn tập khôi phục, pilot thực và quyết định phát hành |

Chín giai đoạn gồm 57 nhiệm vụ và 34 ca nghiệm thu chính. File nội bộ hoạt động độc lập. ServiceNow là adapter ngoài đầu tiên, phạm vi mặc định không có bảng nào được chọn. Git và wiki là các ví dụ mở rộng. Quota tối thiểu, quyền và audit được đặt trước xử lý dữ liệu tốn kém.

## Cách quản lý thay đổi

Đặc tả xác định hành vi sản phẩm. Tài liệu chuyên môn xác định cách thực hiện và điều kiện an toàn. Kế hoạch xác định bằng chứng phải nộp. Khi đổi một quy tắc, cập nhật cùng lúc hành vi, API hoặc mô hình liên quan, ca thử và cổng tương ứng. Không đánh dấu phase hoàn tất dựa trên UI cục bộ. Nếu quyền hoặc nguồn chứng cứ không rõ, chặn kết luận vượt phạm vi xác minh.
