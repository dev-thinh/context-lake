# Kế hoạch triển khai Context Lake

Sau P7, xem [hướng dẫn P8–P17](../../guides/graph-ai.md).

[Bộ tài liệu](../../README.md) · [Đặc tả sản phẩm](../specification.md) · [Kiến trúc](../../engineering/architecture.md) · [Hợp đồng API](../../contracts/api.md)

Đây là kế hoạch xây hệ thống mới từ cơ sở dữ liệu trống. Không có bước chuyển dữ liệu, khóa, tài khoản, chỉ mục hoặc trạng thái đồng bộ từ sản phẩm cũ. Các tệp mã, câu lệnh, kiểm thử và báo cáo bên dưới là **đầu ra dự kiến**. Các checkbox ghi tiến độ nhiệm vụ tại từng thời điểm. Việc đóng cổng cần biên bản nghiệm thu riêng. [P8](P8.md) là kế hoạch vận hành và phát hành G8. Nhãn [P8–P17](../../guides/graph-ai.md) trong bản nâng cấp Graph đánh số các nhóm thay đổi độc lập với G8.

**Hồ sơ chạy theo mốc** · [P0–P1](P1-run.md) · [P2](P2-run.md) · [P3](P3-run.md) · [P4](P4-run.md) · [P5](P5-run.md) · [P6](../../guides/docker.md) · [P7](../../guides/sharing.md). Xem [sổ tay kỹ thuật](../../engineering/README.md) để chọn lệnh hiện hành.

## Lộ trình và mốc dùng được

Có thêm [P1.5](P1.5.md) bên cạnh **9 giai đoạn, 57 nhiệm vụ và 34 ca nghiệm thu chính**. Mỗi nhiệm vụ có mã riêng, chủ trì, phụ thuộc, tệp dự kiến và kết quả cần quan sát. Cột cuối dẫn tới [ma trận kiểm thử](../../engineering/testing.md). Đối chiếu [hành trình sản phẩm](../product.md), [quy ước triển khai](../../engineering/README.md) và [OpenAPI](../../contracts/openapi.json) khi chốt từng cổng.

| Giai đoạn | Đầu vào | Chủ trì | Đầu ra phải kiểm chứng | Cổng và phạm vi |
|---|---|---|---|---|
| [P0 · Nền tảng](P0.md) | Đặc tả | Nền tảng, bảo mật | DB và CI dựng được từ trống. Bootstrap tenant, xác thực, phân quyền và thu hồi bằng vai trò thật | G0 · FR01 · G0.1–G0.3 |
| [P1 · Tài nguyên và SDK](P1.md) | G0 | Kiến trúc, dữ liệu | Khóa tài nguyên, phiên bản, quyền, bằng chứng và bộ thử connector | G1 · FR14 · G1.1–G1.3 |
| [P1.5 · Lưu trữ](P1.5.md) | P1 | Dữ liệu, bảo mật | Kho cục bộ, chống trùng, lịch sử quyền và retention | Bổ sung G1 |
| [P2 · Kết nối và đồng bộ](P2.md) | G1 gồm P1.5 | Tích hợp, chủ nguồn | Test, discovery, duyệt phạm vi, điều phối, checkpoint và quota với adapter thử | G2 · FR15 · G2.1–G2.4 |
| [P3 · File và ServiceNow](P3.md) | G2 | Backend, tích hợp | Nhập file độc lập, đồng bộ metadata chỉ đọc từ nhiều instance, xuất bản nguyên tử | G3 · FR02–FR05 · G3.1–G3.5 |
| [P4 · Đồ thị cấu trúc](P4.md) | G3 | Dữ liệu, bảo mật | Phân tích AST, phân giải thực thể, kiểm tra từng cạnh và cập nhật theo thay đổi | G4 · FR16 · G4.1–G4.4 |
| [P5 · Chia đoạn và tìm kiếm](P5.md) | G4 | Truy vấn | Truy xuất có trích dẫn, tái sử dụng embedding theo quyền, vẫn tìm được khi model tắt | G5 · FR17 · G5.1–G5.3 |
| [P6 · REST, MCP và UI](P6.md) | G5 | Backend, frontend | Đọc đa nguồn, Graph Explorer, quản trị, Data Sources, Jobs và tài liệu qua API thật | G6 · FR06–FR10, FR18 · G6.1–G6.8 |
| [P7 · Cá nhân hóa và chi phí](P7.md) | G6 | Dữ liệu, sản phẩm, bảo mật | [Ngữ cảnh developer, Update Set và tác động theo quyền](P7-context.md), duyệt chia sẻ, hạn mức, sổ sử dụng, đối soát | G7 · FR11–FR12 · G7.1–G7.2 |
| [P8 · Vận hành và phát hành](P8.md) | G7 | Vận hành, chủ sản phẩm | Đo tải, diễn tập phục hồi, pilot thực và quyết định mở rộng | G8 · FR13 · G8.1–G8.2 |

## Bản đồ phụ thuộc

```mermaid
flowchart LR
  G0 --> P15[P1 và P1.5] --> G1 --> G2
  G2 --> File[P3-01/02 File] --> Publish[P3-05 Publish]
  G2 --> SN[P3-03/04 ServiceNow] --> Publish
  Publish --> G3 --> G4 --> G5 --> API[P6-01 đến P6-05]
  API --> Graph[Explorer] --> G6
  API --> Admin[Quản trị và nguồn] --> G6
  Admin --> Docs[Tài liệu] --> G6
  G6 --> G7 --> Pilot[P8-02 đến P8-06] --> G8
  G0 -.-> Ops[P8-01 Đo lường]
  Ops --> Pilot
```

Hai nhánh adapter dùng chung SDK và bộ thử, tích hợp trước G3. G3 giao chỉ mục văn bản và quan hệ khai báo. P4 mở rộng bộ ghi bằng trích xuất cấu trúc, P5 bổ sung chia đoạn và vector. Giữ trước quota bắt đầu ở P2. Nhà cung cấp giả được dùng để đo P5 trước khi P7 hoàn tất đối soát. Có thể chuẩn bị đo lường từ P0. Chỉ mở pilot sau điều kiện P8-04 và chỉ mở rộng sau quyết định G8.

S1 đi từ file riêng ở P3 tới duyệt chia sẻ ở P7. S2 chạy từ nhập dữ liệu P3 qua cạnh P4 tới trình duyệt P6. S3 và S4 kiểm tra quyền, snapshot và mất kết nối tại P6. S5 và S6 bắt đầu ở P0–P3 và chạy lại trên giao diện P6. P8 lặp S1–S6 với phạm vi được duyệt. Git và wiki là ví dụ mở rộng sau pilot.

## Cách thực hiện một nhiệm vụ

1. Đọc đặc tả và hợp đồng API liên quan. Đường dẫn mã tính từ gốc `context-lake/`. Mỗi mục có mã riêng, người phụ trách, tiền đề và tệp kiểm thử riêng. `db/migrations/` chỉ chứa thay đổi schema của hệ thống mới.
2. Viết ca thử nêu trong mục trước. Chạy riêng tệp bằng `pnpm exec vitest run tests/p3/publish.test.ts` hoặc thay bằng đường dẫn ghi trong nhiệm vụ. Ghi lại lỗi đúng hành vi cần bổ sung. Lỗi thiếu môi trường phải được xử lý riêng.
3. Triển khai phần nhỏ nhất đủ cho ca thử, chạy lại tệp, sau đó chạy cả giai đoạn cùng các ca hồi quy liên quan. Dùng PostgreSQL có RLS và kho đối tượng thử nghiệm cho các ca lưu trữ. Không thay phép kiểm tra quyền DB bằng mock.
4. Mỗi thay đổi cần một người khác xem lại hợp đồng và bằng chứng. Chỉ đánh dấu hoàn tất khi tất cả điều kiện trong mục đều đạt. Ca chưa chạy, bị bỏ qua hoặc chỉ chạy trên bản minh họa vẫn để trống.
5. Trước cổng nghiệm thu, lưu kết quả ở `artifacts/pN/` của hệ thống CI với mã bản dựng, phiên bản schema, bộ dữ liệu, lệnh chạy, thời điểm, kết quả, sai lệch, liên kết báo cáo và người duyệt. Chỉ lưu ID giả, số đo và log đã lọc. Không đưa dữ liệu riêng, token hay bí mật kết nối vào báo cáo.

P0 thiết lập bộ lệnh chung. Các giai đoạn sau dùng `pnpm typecheck`, `pnpm exec vitest run tests/pN` và các lệnh riêng ghi ở cổng tương ứng. Thay `N` bằng số giai đoạn, ví dụ `tests/p2`. Khi công cụ hoặc cấu trúc thư mục thay đổi, cập nhật cả lệnh trong kế hoạch và CI trong cùng lần sửa.

## Bộ dữ liệu xuyên suốt

Tạo bằng `tests/fixtures/payments.ts`, dùng dữ liệu giả và đồng hồ điều khiển được. Mỗi bài thử bắt đầu từ trạng thái đã biết và hủy dữ liệu sau khi chạy.

| Thành phần | Cấu hình | Câu hỏi kiểm chứng |
|---|---|---|
| Tenant T1, Payments và Support | A và B thuộc Payments, C chỉ thuộc Support. Hai workspace tham chiếu cùng một nguồn DEV qua hai grant | Sau khi rút grant Support, C có bị chặn trong khi A và B vẫn đọc được? |
| Tenant T2, tài khoản D | Dùng lại tên, đường dẫn và sys_id giống T1 | Khi D sửa hoặc xóa, T1 có giữ nguyên tài nguyên, chỉ mục và cạnh? |
| ServiceNow DEV, TEST và hướng dẫn nhóm | Hai connection riêng, cùng có trường incident.priority. DEV cập nhật rule từ r1 lên r2. TEST và tài liệu v8 vẫn giữ logic cũ | B có thấy đúng hai bằng chứng độc lập, cảnh báo đúng phạm vi và không suy diễn trạng thái TEST? |
| Tài liệu riêng của A | Nội dung chứa chuỗi kiểm tra `PRIVATE_A_731`. Một cạnh giữa hai nút chung chỉ có bằng chứng trong tài liệu này | B có suy ra tài liệu hoặc cạnh qua tổng số, đường đi, gợi ý, trích dẫn hay cache? |
| Nguồn giả lập và worker | Trang ngắn chưa kết thúc, mất quyền, sự kiện trùng, worker hết lease, model tắt, quota sát trần | Có bỏ sót thay đổi, xóa nhầm, ghi nợ hai lần hoặc phục vụ bản cũ sau xác nhận không? |

## Quy tắc chặn phát hành

- Bất kỳ dữ liệu trái quyền nào, kể cả thống kê dẫn xuất, đều chặn phát hành. Khoanh vùng và chặn đường đọc liên quan trước khi điều tra.
- Với yêu cầu đọc mới theo phiên bản hiện hành, một lần đọc cũ sau khi đã xác nhận publish là lỗi chặn. Đọc ghim chỉ được trả đúng phiên bản còn lưu và còn quyền.
- Phạm vi chưa biết hoặc chưa đủ không chứng minh sự vắng mặt. Cấm suy ra xóa hàng loạt từ một lần quét lỗi.
- Không mở rộng triển khai khi không giải trình được chi phí, còn nguy cơ mất việc đã nhận hoặc chưa chứng minh được cách khôi phục an toàn.
- Quay lui ưu tiên tắt tính năng và giữ trạng thái đã ghi bền vững. Không phục hồi quyền cũ, không giảm revision đã công bố, không phát lại thao tác tính phí khi chưa đối soát.
