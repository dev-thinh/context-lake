# Hợp đồng tích hợp và quy tắc tương thích

[Chỉ mục](../README.md) · [Sổ tay](../engineering/README.md) · [API](api.md)

[ServiceNow](connectors/servicenow.md) · [Quản lý kết nối](connectors/management.md) · [SDK](connectors/sdk.md)

## Phạm vi sử dụng

Inspect hỗ trợ allow_partial trên cả REST và MCP. [Tài liệu API](api.md) ghi mặc định từng kênh và giới hạn khi gọi qua snapshot.

[API và các ngoại lệ](api.md) đối chiếu 98 operationId với runtime. Hợp đồng HTTP MCP có 5 tool trên `POST /mcp`. [Copilot qua stdio](../../src/mcp/copilot.ts) có [11 tool riêng](../guides/copilot-graph.md), nhận snapshot từ lake_open. lake_evidence thuộc HTTP. Stdio có lake_catalog, lake_open, lake_analyze_impact, lake_expand, lake_path, lake_rules và lake_field_impact. Kiểm tra schema của đúng transport, kể cả tham số lake_overview. Bộ test schema job kiểm tra hình dạng dữ liệu. Đường xử lý [Worker](../../src/runtime/server.ts) dùng dispatcher và các hàng đợi trong DB.

| Tệp | Bên tạo và bên nhận | Cách kiểm chứng |
|---|---|---|
| [openapi.json](openapi.json) | HTTP server và client web | OpenAPI 3.1.1, đường dẫn tương đối dưới /v1. DTO được tham chiếu bằng tên schema |
| [mcp-tools.json](mcp-tools.json) | MCP server và agent chỉ đọc | Danh mục năm tool, inputSchema và outputSchema độc lập, endpoint /mcp |
| [jobs.schema.json](jobs.schema.json) | Hợp đồng dự kiến và [test](../../tests/p1/jobs.test.ts) | Draft 2020-12, schema_version dạng chuỗi. Năm biến thể có phân biệt kiểu. Không chuyển credential qua payload |
| [Migration PostgreSQL](../../db/migrations) | Người thiết kế DB và tác giả migration | Lịch sử thay đổi cấu trúc DB. Xem [mô hình dữ liệu](../engineering/data-model.md) |

Xem [thay đổi về bằng chứng và ticket](api.md) khi nâng cấp client hỏi đáp. Ví dụ ID rút gọn chỉ minh họa wire format. Dữ liệu đầu vào sau parse cần kiểm tra nghiệp vụ và quyền phía server. OpenAPI không mô tả hết tính hợp lệ của token, quan hệ chéo trường, xác minh nội dung tệp, quota, SSRF hay khả năng thực tế của từng connector.

## 1. Tương thích giữa các lớp

- API prefix /v1 được khai báo một lần ở servers. GET danh sách theo quyền. Tham số path và body cùng mô tả một workspace phải khớp. Mọi ID phải được resolve trong tenant hiện tại. Không nhận bất kỳ giá trị actor hoặc tenant do body yêu cầu.
- Cùng người dùng, snapshot, tham số, policy và ngân sách phải cho cùng tập bằng chứng qua REST và MCP. lake_overview nhận đúng một trong hai trường snapshot_id hoặc context theo schema Resolve. Với context, server resolve trước khi gọi overview. Bốn công cụ còn lại cần snapshot_id. Công cụ khai báo chỉ đọc không cho phép enqueue thao tác viết thay người dùng. Khi kiểm chứng cần refresh tốn phí hoặc cần xác thực bổ sung, trả trạng thái yêu cầu xử lý qua đường được cấp quyền.
- Manifest MCP mô tả danh mục tool, không phải toàn bộ giao thức bắt tay. Khi tích hợp, thương lượng phiên bản theo client đã kiểm thử, xác thực riêng cho mỗi request, cô lập session theo actor, xác minh origin, kiểm tra cả structuredContent trả về, không cho text trích dẫn phát lệnh. Xem [đặc tả tools của MCP](https://modelcontextprotocol.io/specification/2025-11-25/server/tools).
- Đối với mutation có cookie, header CSRF là bắt buộc khi dùng cơ chế xác thực cookie. Bearer và event signature có cơ chế khác. Webhook bắt buộc chữ ký trên byte gốc theo [ingestion](../engineering/ingestion.md), không chấp nhận bearer thay chữ ký. Không dùng mã thao tác người dùng để định danh event.
- POST /sources chỉ cho provider ngoài đã qua discovery. Với File, tạo thư viện cá nhân khi nhận lần upload đầu tiên. Không yêu cầu người dùng tạo connection cho tệp. Một source đang dựng baseline chưa có publication được phân biệt với source rỗng đã quét đủ.
- Thao tác phạm vi rộng không được suy ra từ yêu cầu hẹp. Refresh theo partition phải áp danh sách duyệt và điều phối một delta theo partition, không nhét request đó vào job refresh theo ID. Khi nguồn không đủ capability, trả lỗi rõ ràng.
- Bộ đếm epoch, revision và config_version truyền bằng chuỗi số. Tại storage, kiểm tra bigint hợp lệ. Phân biệt field `version` của resource, revision của nguồn, enrichment_revision và ETag của object điều khiển. Pin không thay thế quyền hiện tại.
- Phân biệt JSON cục bộ với REST. File trình xem dùng a, b, type và proof. Dịch vụ dùng from_id, to_id, relation và evidence có cấu trúc. Không chuyển payload UI thành fact có thẩm quyền. Web production phải dùng adapter ánh xạ đã kiểm tra quyền.

## 2. Luồng kiểm tra tương thích

**Ánh xạ trạng thái.** Giá trị paused trong SourceUpdate tạm dừng lịch, không làm nguồn đã duyệt bị xóa. Lưu cờ tạm dừng trong cấu hình scheduler có phiên bản. Trạng thái vòng đời của nguồn trong DDL vẫn là pending, active, blocked hoặc retired. Khi hiển thị, blocked và retired có ưu tiên cao hơn paused. Không nhận lệnh active để vượt qua trạng thái blocked. Chỉ mở sau khi kiểm tra lại quyền và lịch. Trạng thái embedding mặc định off trên API tương ứng với profile bị vô hiệu hóa. Tắt model khác với trạng thái lỗi khi chạy model đã bật.

1. Trên repo tài liệu, chạy `node tests/docs.test.cjs`, `python tests/contracts_test.py` và `node tests/graph.test.cjs` từ gốc context-lake. Python cần jsonschema 4.x hỗ trợ Draft 2020-12. Kiểm tra các example đã viết và ca phủ định cùng schema. Đây chưa phải kiểm thử server.
2. P0 thêm công cụ lint OpenAPI đầy đủ và xác thực JSON Schema vào CI, khóa phiên bản công cụ. P1 kiểm tra SDK bằng provider giả. P2 thử request lặp, job sai schema và quyền bị thu hồi. P3 thử endpoint ngoài trong sandbox được cấp quyền.
3. P6 sinh kiểu client từ schema đã duyệt. So DTO trên wire với schema cho cả lỗi và thành công, kiểm tra quyền độc lập với validator. Chạy lại contract giữa REST và MCP. Không suy ra từ schema rằng dữ liệu đã an toàn để ghi log.
4. Khi thay đổi, chạy cả client cũ theo ma trận tương thích. Vì input đóng bằng additionalProperties, phải phát hành server chấp nhận trước khi client gửi thuộc tính mới. Nếu client cũ kiểm tra output đóng thì mở phiên bản mới hoặc thương lượng schema trước. Không phát producer job mới trước khi consumer hỗ trợ. Giữ bộ giải mã cũ cho tới khi đã xử lý hết việc còn lại.
5. Kiểm tra migration trên PostgreSQL biệt lập bằng `pnpm db:init`. Chạy lần thứ hai để kiểm tra khả năng chạy lại. Dùng role riêng cho đường đọc.

## 3. Những quyết định cần môi trường thực

Tên tenant, issuer, danh tính quản trị viên đầu tiên, domain đọc, endpoint đã duyệt, danh sách trường cho phép, profile embedding được duyệt, giới hạn chi phí, vùng lưu dữ liệu và SLA thực tế do đơn vị triển khai quyết định. Không có giá trị bí mật hay nguồn nghiệp vụ mặc định trong gói này.

## 4. Mẫu xuyên suốt cho người triển khai

[Fixture 15 trao đổi HTTP](../../tests/fixtures/connection-flow.json) minh họa S2, S3 và S5. Mỗi phần tử chứa actor giả, operationId từ OpenAPI, request body nếu có, HTTP status và response body. Đây là dữ liệu cho test contract, không phải lệnh chạy trực tiếp, fixture seed hay bằng chứng kết nối thật. Path parameter, header xác thực và ETag do harness tích hợp bổ sung khi xây backend.

| Bước tính từ 1 | Trạng thái và tiền đề |
|---|---|
| 1–6 | A có quyền quản trị nguồn trong workspace rỗng. Test và discovery thành công nhưng không tạo nội dung. Hai snapshot rỗng bao quanh quy trình. |
| 7–8 | A duyệt ba bảng cho DEV, kể cả quyền trường script đã được phê duyệt riêng trong môi trường thử. Sau khi baseline xuất bản revision 1, cấp quyền đọc hợp lệ cho B. |
| 9–10 | Harness chuẩn bị thêm hướng dẫn nhóm đã duyệt ở revision 8, kèm liên kết đã xác nhận tới field. B đọc được rule và mục hướng dẫn cùng chỉ giá trị 2. |
| 11–12 | Giả lập thay đổi có thật tại nguồn từ giá trị 2 sang 1 bằng provider thử. A chỉ gửi yêu cầu đọc lại ID, không gửi code tới connector để ghi. Việc cập nhật không đẩy watermark toàn bảng. |
| 13–14 | B resolve snapshot mới. DEV lên revision 2, field giữ version, bằng chứng writes đổi sang rule mới, hướng dẫn còn version 8, model vẫn tắt. Hai đoạn trích cho phép đối chiếu. Fixture không giả định hệ thống đã tự hiểu mâu thuẫn nghiệp vụ. |
| 15 | Harness thu hồi quyền của B, sau đó gọi graph với snapshot cũ. Request phải bị chặn. Không trả dữ liệu từ cache cũ. |

Script kiểm tra cấu trúc từng body và các ràng buộc phiên bản trong ví dụ. Để tính là đạt G6, thay các phản hồi fixture bằng phản hồi service thật trong test, dùng DB và hai danh tính tách biệt, chạy lại cùng quan sát trên UI. Dùng thêm nguồn TEST trùng tên tài nguyên khi thử cách ly, hụt quyền và đối soát.
