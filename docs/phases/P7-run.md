# P7 · Chạy thử lớp cá nhân, duyệt nhóm và hạn mức

[Kế hoạch P7](P7.md) · [Ngữ cảnh developer](P7-context.md) · [Cách mở ứng dụng](P6-run.md) · [Quy tắc sử dụng](../cost.md)

## Giao diện sau P7

1. Mở liên kết mới từ `pnpm local:login`. **Khám phá** hiển thị đồ thị ở giữa. Mở **Ngữ cảnh** để xem nguồn trong snapshot và trạng thái cá nhân hóa. Trên điện thoại dùng trình đơn góc trái và nút biểu tượng các lớp.
2. Khi có quyền, chọn **Mở bảng ITSM** để đổi bảng trên nguồn ITSM Core đang xem. Với nhiều nguồn, vào **Nguồn dữ liệu** và chọn bảng thuộc đúng instance. Di chuột hoặc dùng Tab để làm nổi quan hệ. Chuyển sang **Danh sách** khi sơ đồ quá dày.
3. Chọn đối tượng để mở chi tiết. **Mở rộng** thêm quan hệ. **Tác động** hiển thị riêng các phụ thuộc theo kiểu thay đổi, trong phạm vi được phép. Dùng **Quay lại** để phục hồi đồ thị trước đó.
4. Khi lớp cá nhân được bật, chọn **Update Set → So sánh Update Set** trên đối tượng ServiceNow. Chỉ hiện bản ghi được xác minh. **Riêng tư** dẫn tới ghi chú. **Ngữ cảnh riêng** quản lý bộ sưu tập, tùy chọn và tệp phiên. Chưa có trò chuyện LLM.
5. Nếu thấy **Cần xác minh quyền đọc**, chọn **Kiểm tra nguồn**. Với PDI cục bộ, làm theo hướng dẫn dưới đây. Với instance khác, liên hệ chủ nguồn để xác minh theo quy trình quản trị. Không cần đồng bộ lại để cấp quyền.

### Xác minh quyền đọc trên PDI cá nhân

Trong **Nguồn dữ liệu**, chủ môi trường cá nhân chọn **Xác minh quyền đọc** ở dòng nguồn đã xuất bản. Kiểm tra đúng địa chỉ PDI trước khi nhập tên đăng nhập và mật khẩu ServiceNow vào hộp thoại. Dùng tên đăng nhập chính xác, kể cả chữ hoa và chữ thường. Khi hoàn tất, chọn **Đồ thị → Hỏi AI**.

Tính năng chỉ dùng cho PDI dạng `https://dev12345.service-now.com` cho phép Basic Auth qua HTTPS. Kết nối phải còn hiệu lực và chủ môi trường phải có quyền đọc nguồn trong không gian làm việc. Bộ xác minh dùng tài khoản vừa nhập để đọc danh tính hiện tại qua `sys_user` và đối chiếu bản ghi theo lô 50 ID. Ứng dụng không lưu mật khẩu xác minh. Bản ghi bị ẩn, thiếu trường hoặc khác phiên bản bị bỏ qua. Xác nhận có hiệu lực tối đa 30 phút, giới hạn bởi hạn kết nối và phiên đăng nhập. Không cấp quyền xem lịch sử hay so sánh. Khi nguồn có phiên bản mới, xác minh lại để xem bản ghi thay đổi.

Nếu PDI không cho phép đọc thông tin tài khoản hiện tại hoặc yêu cầu phương thức đăng nhập khác, dùng quy trình xác minh của chủ nguồn. Không tắt MFA hoặc thay đổi ACL để chạy tính năng này.

Khi nghiệm thu UI, thử cả nguồn bị chặn và nguồn có quyết định còn hiệu lực. Nguồn bị chặn không có nút mở bảng. Kiểm tra chuyển bảng, đóng mở khung ngữ cảnh, lưu góc nhìn, quay lại sau phân tích và thu hồi giữa phiên ở cả desktop lẫn điện thoại.

## Phạm vi kiểm chứng

Bản này dùng PostgreSQL, kho tệp và ứng dụng web P6. Chạy `pnpm local` theo hướng dẫn P6. Nếu container ứng dụng đang chạy mã cũ, sao lưu trước khi nâng cấp và khởi động lại ứng dụng theo [quy trình P6](P6-run.md). Migration 070–075 mở rộng schema hiện có. Sổ mới ghi nhận việc phát sinh sau nâng cấp. Không hồi tố lượt gọi P2 hoặc P5.

G7 vẫn cần đối soát độc lập, thẩm định bảo mật và thử nghiệm hai danh tính ServiceNow thật. Chưa bật AI Chat, model trả phí hoặc dịch vụ đọc ACL đặc quyền.

## Thử trên giao diện

1. Chọn **Ngữ cảnh riêng**. Bật hoặc tắt lớp riêng cho không gian đang chọn, lưu rồi mở **Khám phá**. Khi bật, ghi chú, bookmark và liên kết được kiểm tra lại theo quyền hiện tại. **Tạo bộ sưu tập** lưu các tham chiếu. Mở bộ sưu tập để tạo snapshot mới.
2. **Thêm tệp tạm** nhận TXT hoặc Markdown UTF-8 tối đa 64 KiB. Thời hạn tối đa một giờ, giới hạn thêm bởi phiên đăng nhập. Tệp chỉ thuộc phiên và không gian đã chọn. Khi mở chi tiết đối tượng, bằng chứng và cảnh báo được ưu tiên trước nội dung riêng. Tệp tạm không tạo job, vector, cache nội dung hay bản ghi trong thư viện chung. Worker dọn tệp hết hạn theo vòng bảo trì. Tab nền có thể chậm cập nhật.
3. Trong **Tài liệu riêng**, chọn **Gửi duyệt** trên bản đã xuất bản. Chọn không gian đích và từ 1 đến 100 phần. Chỉ phần thân được chọn được chia sẻ. Tiêu đề tệp, heading cha, liên kết riêng và ghi chú không được sao chép. Tệp thay đổi trong lúc chờ cần gửi lại.
4. Quản lý không gian khác tác giả mở **Duyệt tài liệu**, xem bản đóng băng, chọn quyết định và nhập lý do. Duyệt có hiệu lực sau khi worker kiểm tra lại thành viên, quyền quản lý, phiên bản và dấu vân tay. Bản nhóm có nguồn riêng và grant đọc cho thành viên người dùng đang hoạt động tại thời điểm công bố. Thành viên mới không tự nhận quyền trên bản cũ. Xóa bản riêng giữ nguyên bản nhóm. Bản cục bộ một người không thể tự duyệt. Dùng bộ thử Playwright để diễn tập nhiều người.
5. **Hạn mức** hiển thị lượng đã dùng, đang giữ, còn lại và kỳ đặt lại. Quản trị viên có thể đặt trần theo ngày hoặc tháng UTC. Khi chạm trần token, kiểm tra tìm kiếm theo từ khóa và cạnh xác định.

## Hợp đồng và quyền

- POST `/v1/contexts/compose` nhận snapshot và resource đã được cấp quyền. Kết quả tách `shared`, `annotations` và `files`. Tắt lớp riêng trả hai mảng rỗng. Nội dung riêng là văn bản, không được thực thi. MCP hiện có năm công cụ đọc, gồm cả [lake_evidence](../api.md).
- POST `/v1/developer-context` nhận snapshot, nguồn, resource và tùy chọn Update Set. Chỉ so sánh trường văn bản nội tuyến có quyền so sánh ở cả hai phiên bản. Bản ghi nhận và bản nền chỉ được dùng khi có tham chiếu revision đã công bố. Trường vắng hoặc không thể so sánh bị bỏ qua. Không suy ngược lịch sử từ cấu hình hiện hành.
- Nguồn ServiceNow cần quyết định xác minh theo tenant, nguồn, epoch, actor, sys_id, phiên bản kết nối và thời hạn. Vai trò API không được tự ghi quyết định. **Kể cả máy cá nhân**, nguồn P6 chưa có xác minh sẽ bị chặn đọc trong P7. Tệp riêng và các nguồn khác có quyền vẫn hoạt động. Chỉ bộ thử ngoại tuyến của trình khởi chạy cục bộ dùng dữ liệu giả trong lake_test.
- Chủ nguồn dùng `node scripts/developer-access.ts <đường-dẫn-tệp>` với DATABASE_MIGRATION_URL trong môi trường quản trị để nhập một quyết định đã xác minh. Định dạng theo kiểu Decision trong [connector](../../src/connectors/servicenow/decisions.ts). Tệp phải đến từ bên xác minh tin cậy, không nhận từ client. Công cụ kiểm tra nguồn, cấu hình, thời hạn và thứ tự xác minh, không tự xác thực với ServiceNow. Đặt tệp ngoài repo. Thu hồi bằng cách đặt revoked=true trên đúng dòng developer_access qua vai trò quản trị DB.
- Bảng `developer_access` chứa xác nhận của bên xác minh nguồn, `developer_fields` giới hạn trường theo resource và version. Thay quyết định bằng bản mới trong một giao dịch, cấp decision_id mới, không kéo dài quyền cũ. Bảng `developer_work` chỉ nhận mốc và tùy chỉnh đã kiểm chứng. Chưa có kết nối tự động đến dịch vụ xác minh bên ngoài, truy vấn trực tiếp Customer Update XML hoặc nhập preference thật. Không mở rộng 17 nhóm ITSM.
- REST và MCP trả `assessment` cho tác động. Mặc định chỉ phân tích phần nhìn thấy, rủi ro và độ tin cậy chưa xác định. Duyệt xong không chứng minh an toàn. Biến `LAKE_APPROVED_IMPACT` mặc định tắt. Chỉ bật sau phê duyệt của chủ nguồn và kiểm chứng độc lập. Khi bật, hệ thống chỉ tra mã đã duyệt trong `impact_disclosures` theo actor, quyết định, đích, phiên bản, thay đổi và hạn dùng. Không tạo node ẩn hoặc gửi script ra ngoài. Tắt cờ để quay lại cảnh báo mặc định.

## Đơn vị, giới hạn và đối soát

Trần ngày mặc định được tạo khi phát sinh việc. Các giá trị này phục vụ thử nghiệm cục bộ, chưa phải bảng giá thương mại.

| Đơn vị | Mặc định mỗi phạm vi | Ghi nhận |
|---|---:|---|
| tokens | 100.000.000 | Token đầu vào embedding, gồm prefix và token đặc biệt của E5 |
| upload_bytes | 104.857.600 | Giữ theo Content-Length, quyết toán byte tệp thực nhận. Dung lượng thư viện 10 MiB vẫn áp dụng riêng |
| publish_bytes | 104.857.600 | Byte UTF-8 của nội dung được duyệt, tính cho workspace |
| session_bytes | 1.048.576 | Byte UTF-8 nhập vào phiên |

Trần hệ thống mỗi ngày là một tỷ token hoặc 100 GiB cho mỗi đơn vị byte. Mốc cảnh báo là 80% đã dùng cộng đang giữ. Trần theo tháng nếu được cấu hình áp dụng cùng trần ngày. Mỗi khoản giữ có phiên bản định mức local-v1. Chưa quy đổi sang tiền. Không cộng byte với token.

Sử dụng `usage_holds` để truy kỳ và số lượng đã duyệt, `usage_outbox` để truy transaction_id và trạng thái, `postings` để đối chiếu lượng thực tính. Dùng `reconcile` trong giao dịch theo tenant sau khi bên cung cấp xác nhận. Kết quả chưa rõ giữ nguyên khoản giữ. Không phát lại giao dịch đã gửi. Khi phát hiện chênh lệch, dừng việc tùy chọn và làm theo [quy trình vận hành](../operations.md). Chưa có dịch vụ nhận hóa đơn định kỳ hoặc thanh toán ngoài.

Worker mặc định xử lý tenant hiện tại. Biến DOCUMENT_ACTORS có thể cấu hình mảng principal của worker theo tenant. Mỗi vòng xét xóa, công bố, nhập cá nhân rồi dọn dẹp. Thu hồi quyền áp dụng ngay trong giao dịch quản trị. Không coi thử nghiệm luân phiên là chứng nhận năng lực dưới tải production.

## Bằng chứng nội bộ cho G7

Ca kiểm thử dùng PostgreSQL cục bộ và dữ liệu giả. Các số sau là kết quả tham chiếu để đối chiếu khi chạy lại. Chưa có ca nào dùng hai tài khoản ServiceNow thật.

| Phạm vi | Đã kiểm tra | Còn cần xác nhận |
|---|---|---|
| G7.1 · dữ liệu riêng | Hai phiên cùng chủ tách tệp tạm. Tắt lớp riêng ẩn ghi chú, bookmark và tệp. Thu hồi quyền làm mất tham chiếu đọc được | Đổi instance khi trùng sys_id và thu hồi giữa lúc phát câu trả lời trên hệ thống thật |
| G7.1 · developer | Hai actor cùng nguồn có quyết định riêng. B không dùng được snapshot của A. Hết hạn A vẫn giữ quyền hợp lệ của B. Chỉ so sánh title, thiếu baseline trả null | Đối chiếu Update Set và baseline với nguồn thật, bao gồm hai người cùng sửa một đối tượng |
| G7.1 · tác động | Dữ liệu giả kiểm tra kết quả REST và MCP mặc định, hai mã công bố được duyệt và giới hạn truy vấn lặp. Rủi ro và độ tin cậy mặc định chưa xác định | So sánh hai corpus chỉ khác ACL ẩn trên UI, cache và phân bố độ trễ. Cần kiểm chứng wildcard, script động và nguồn thiếu quyền |
| S1 · chia sẻ | Chọn một trong 20 phần văn bản. Chặn bản cũ và tự duyệt. Sau khi xóa bản gốc, người nhận vẫn đọc được đúng một phần đã duyệt | Thẩm định độc lập nội dung nhạy cảm và quyền nhóm |
| G7.2 · đối soát | Hai yêu cầu tranh hạn mức 10.000 token. Kết thúc đã dùng 9.400, giữ 0, còn 600. Trong 50 lượt tải lên, nhận 5 tệp 100 byte và từ chối 45 lượt | Đối soát độc lập với nhà cung cấp trước khi bật tính phí thật |
| Suy giảm | Hết trần model vẫn tìm được văn bản. Kiểm tra thứ tự xử lý thu hồi, công bố và luân phiên tenant bằng hàng đợi giả lập | Thử tải hỗn hợp liên tục với nhiều tenant và worker thật |

## Kiểm tra lại

```powershell
pnpm typecheck
docker compose -p lake-p7-check -f compose.yaml -f compose.verify.yaml run --rm verify
pnpm e2e
```

Project kiểm thử dùng lake_test trên tmpfs, cổng 55432. Playwright dùng project riêng ở cổng 8788. Thư mục `artifacts/p7/` lưu kết quả trong `results.json`, biến động số dư trong `balances.json`, đối soát trong `reconciliation.json`, kết quả chia sẻ trong `s1.json` và ảnh `usage.png`. Khi chạy cùng bộ P5, `quality.json` ghi lại so sánh các chế độ truy xuất trên cùng corpus giả. Kiểm thử nội bộ không chứng nhận phân bố độ trễ của ACL ẩn trên ServiceNow thật. Không ghi token xác thực, văn bản riêng hay payload thô vào báo cáo.
