# Chạy Context Lake bằng Docker

[Phạm vi P6](../archive/phases/P6.md) · [Thử nghiệm P5](../archive/phases/P5-run.md) · [Hợp đồng API](../contracts/api.md) · [Tiêu chí G6](../engineering/testing.md)

Xem thêm [cách dùng Graph, hỏi AI và nâng cấp P8–P17](graph-ai.md).

## Mở ứng dụng

Cần Docker Desktop chạy Linux containers, Node 24.19.0 và pnpm 10.33.4. Đặt POSTGRES_PASSWORD đủ mạnh trong .env tại gốc dự án. Giữ nguyên giá trị nếu đã khởi tạo DB. Khi đổi LAKE_PORT, sửa cổng trong link do scripts/login.ts in ra cho khớp cổng host, giữ nguyên fragment. Không cần cài PostgreSQL trên Windows.

```powershell
pnpm local
```

Mở liên kết cuối trong terminal. Máy chủ chỉ lắng nghe trên máy cá nhân tại http://127.0.0.1:8787. Liên kết chứa token quản trị, có hiệu lực tối đa tám giờ hoặc tới khi khởi động lại ứng dụng. Không chia sẻ, đưa vào log hay chụp màn hình liên kết. Trang xóa phần sau dấu # khi mở và giữ token trong bộ nhớ tab. Sau khi tải lại trang hoặc đăng xuất, dùng `pnpm local:login` để nhận liên kết mới. Kiểm tra máy chủ với `curl.exe http://127.0.0.1:8787/ready`.

1. Chọn **Tài liệu riêng → Tải tệp lên**. Thử Markdown có nhiều tiêu đề, TXT hoặc JSON UTF-8. Tổng dung lượng mặc định 10 MiB. Tệp lỗi khi thay thế vẫn giữ bản đã xuất bản trước đó.
2. Sau khi thấy **Đã xuất bản**, chọn **Đồ thị**. Tìm theo tên hoặc nội dung, mở nút, xem vị trí trích dẫn và revision. Trong **Phạm vi** có thể chọn bản mới nhất hoặc ghim theo epoch và revision.
3. Chọn hướng, số bước và loại cạnh nếu cần. **Mở rộng** thêm hàng xóm. **Tìm đường** chờ chọn nút đích hoặc kết quả tìm kiếm. **Tác động** chỉ duyệt nhóm quan hệ phụ thuộc. Kiểm tra cảnh báo khi phạm vi bị cắt.
4. Thêm ghi chú, đánh dấu hoặc liên kết riêng. **Lưu góc nhìn** lưu ID, bố cục, phiên bản và bộ lọc quan hệ. **Góc nhìn đã lưu** kiểm tra quyền và tạo snapshot mới khi mở lại.

| Phím | Tác dụng |
| --- | --- |
| Tab, Shift+Tab | Chuyển giữa các điều khiển, nút và cạnh |
| Enter trong ô tìm kiếm | Tìm trong snapshot hiện tại |
| Enter hoặc Space trên nút | Mở chi tiết, thực hiện thao tác hoặc chuyển sang danh sách |
| Esc | Thoát hộp thoại, đóng chi tiết khi focus ở trong bảng, hoặc hủy chọn đích |

Máy chủ kiểm tra quyền trên từng truy vấn. Tab kiểm tra lại phiên và snapshot khoảng bốn giây một lần khi hoạt động. Tab nền có thể bị trình duyệt trì hoãn. Snapshot hết hạn sau 15 phút. Chọn lại phạm vi khi hết hạn. Thông báo có bản mới cho phép tải lại chủ động.

## Tìm kiếm ngữ nghĩa

`pnpm local` kiểm tra tệp `artifacts/models/e5.onnx` và chỉ tải lại khi thiếu hoặc sai SHA-256. Mô hình [multilingual-e5-small ONNX](https://huggingface.co/Xenova/multilingual-e5-small/tree/761b726dd34fb83930e26aab4e9ac3899aa1fa78/onnx) chạy bằng CPU trong ứng dụng. Tệp riêng được lập chỉ mục tự động. Với ServiceNow, giữ chọn **Tìm kiếm ngữ nghĩa bằng E5 trên máy này** khi duyệt phạm vi. Chỉ lập chỉ mục trường được phép đọc. Các trường sys_id, sys_updated_on và sys_mod_count không tạo vector.

Đợi **E5 · Sẵn sàng** rồi mở **Đồ thị** để tìm theo ý nghĩa. Kết quả kết hợp ID, bí danh, từ khóa và độ tương đồng cosine. Câu hỏi trên 416 token chỉ dùng các nhánh tra cứu văn bản. Xem trạng thái xử lý ở thư viện hoặc mục Công việc. Không có dịch vụ embedding bên ngoài.

## Hỏi đáp trong Docker

Chọn **Tài liệu riêng → Tải tệp lên**. Đợi tài liệu được xuất bản, chọn **Đồ thị** ở dòng tài liệu rồi bấm **Hỏi AI** ở góc trên bên phải. Chat tra cứu trong phạm vi được chọn. Khi chưa có nguồn, ô nhập bị khóa. Câu trả lời được đối chiếu với một trích đoạn và có thể vẫn thiếu ngữ cảnh. Bấm trích dẫn để kiểm tra.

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

## Dữ liệu và vòng đời

`pnpm local:stop` dừng project lake-personal. `pnpm local` mở lại. PostgreSQL 17 với pgvector 0.8.1 lưu DB lake_local trong volume database. Volume objects chứa dữ liệu tệp. Sao lưu đồng bộ cả hai trước khi di chuyển máy. Không dùng down -v hoặc xóa volume cho lake-personal. PostgreSQL không công bố cổng ra máy chủ. Khi mã backend thay đổi, dùng `docker compose -p lake-personal -f compose.local.yaml restart app` rồi `pnpm local`. Mỗi lần khởi động kiểm tra checksum migration và tạo khóa đăng nhập mới.

Đây là cấu hình một người dùng cục bộ. Người có quyền Docker có thể đăng nhập quản trị. API và worker dùng login PostgreSQL riêng, nằm chung container để phát triển. Triển khai nhiều người cần issuer OIDC, cấu hình tenant, tài khoản dịch vụ và worker riêng theo [sổ tay](../engineering/README.md). Không đưa cổng này ra mạng ngoài.

## Nguồn ngoài

**Từ migration 090**, nguồn đã duyệt và gắn vào workspace chung được [đọc chung trong tenant](../engineering/security.md#đọc-chung-trong-tenant). Xác minh PDI cá nhân vẫn dùng cho các chức năng riêng và có thể cần cho Worker E5.

### ITSM Core

Sau khi lưu kết nối ServiceNow, chọn **ITSM Core** trên dòng kết nối để dùng phạm vi cấu hình và cho phép đọc điều kiện, mã nguồn. Sau đó kiểm tra, khám phá và duyệt đồng bộ. Nếu đã có nguồn, duyệt lại phạm vi nguồn đó. Khi cập nhật thông tin đăng nhập, kết nối giữ phạm vi ITSM Core.

Phạm vi gồm `task`, `incident`, `incident_task`, `problem`, `problem_task`, `change_request`, `change_task`, `sc_request`, `sc_req_item` và `sc_task`. Hệ thống đọc định nghĩa, trường và các rule liên quan qua [18 nhóm cấu hình](../contracts/connectors/servicenow.md), gồm sys_choice. Nội dung phiếu nằm ngoài phạm vi. Mã và điều kiện được phân tích tĩnh trên máy này. Quyền đọc trên instance, bộ lọc dữ liệu nhạy cảm và tên được tạo lúc chạy có thể giới hạn các quan hệ tìm được.

Ở **Nguồn dữ liệu**, theo dõi số nhóm đã xuất bản, đối tượng, đoạn dữ liệu và lượt tạo vector E5. Nhiều đoạn có thể dùng chung một vector. Đồ thị dùng được khi dữ liệu được xuất bản. Chọn tên bảng, ví dụ **incident**, rồi chọn **Mở rộng** hoặc **Tác động**. Tìm kiếm ngữ nghĩa cần đợi chỉ mục hoàn tất.

### Thiết lập kết nối

Chủ ứng dụng có thể thêm trực tiếp từng kết nối DEV và TEST. Không cần nhập UUID, tạo tệp Vault hoặc sửa Docker. Ứng dụng không tự đọc tài khoản PDI trên máy.

1. Vào **Nguồn dữ liệu → Thêm kết nối**. Đặt tên DEV hoặc TEST và nhập địa chỉ gốc HTTPS của instance, bỏ đường dẫn sau tên miền.
2. Chọn **Basic Auth** cho PDI dạng `https://dev12345.service-now.com` và nhập tài khoản có quyền đọc Table API. Với **OAuth 2.0 · Client Credentials**, nhập Client ID và Client Secret của ứng dụng đã được cấp quyền trên instance. Chỉ hỗ trợ tên miền một cấp dưới service-now.com với IPv4 công khai.
3. Bắt đầu với `sys_db_object` để lấy danh sách bảng. Chọn thêm `sys_dictionary` nếu cần metadata trường. Mặc định không đọc mã nguồn hoặc điều kiện. **Kiểm tra và lưu** đọc thử tối đa một dòng mỗi bảng. Bảng rỗng, thiếu trường bắt buộc hoặc không được cấp quyền sẽ bị bỏ qua. Cần ít nhất một bảng đọc được.
4. Trên dòng kết nối, chọn **Kiểm tra → Khám phá**. Chọn không gian, các bảng và trường cần đồng bộ, sau đó **Xem dự toán**. Kiểm tra dữ liệu có thể chia sẻ cho mọi tài khoản trong tenant. Chọn **Duyệt và đồng bộ** để bắt đầu.
5. Xem tiến độ ở **Công việc**. Khi đã xuất bản, chọn đúng không gian rồi mở **Nguồn dữ liệu → Đồ thị** trên dòng nguồn. Lặp lại với instance còn lại.

Thông tin đăng nhập được mã hóa bằng AES-256-GCM trong PostgreSQL. Khóa nằm tại `/private/servicenow.key` trong volume objects. Bảo vệ cả hai bản sao lưu. Người kiểm soát Docker có thể đọc cả khóa và dữ liệu. Cấu hình đọc có hiệu lực 30 ngày. Khi gần hết hạn, đổi thông tin đăng nhập hoặc đổi IP máy chủ, chọn **Cập nhật**, nhập lại thông tin và kiểm tra, duyệt lại phạm vi. **Ngắt kết nối** xóa cấu hình đăng nhập đang dùng và dừng đồng bộ, giữ dữ liệu đã xuất bản.

Cấu hình thủ công có sẵn trong `/private/servicenow.json` và `/private/vault` vẫn được nạp khi mở ứng dụng. Xem [hồ sơ ServiceNow](../contracts/connectors/servicenow.md) nếu vận hành theo cách này.

- Chế độ cached đọc bản đã xuất bản khi quyền còn hợp lệ. bounded từ chối dữ liệu quá tuổi và có thể xếp việc làm mới nếu có quyền sync. verify_source chỉ xác minh trực tiếp phạm vi tệp cục bộ. Adapter ServiceNow hiện khai báo verify=false.

### Khi không xác minh được quyền đọc PDI

1. Mở **Nguồn dữ liệu**. Nếu kết nối hết hạn, chọn **Kiểm tra** ở dòng kết nối tương ứng, đợi thành công rồi tải lại danh sách. Kết nối được xác minh trong một ngày. Khi cấu hình và phạm vi giữ nguyên, không cần tạo nguồn mới.
2. Chọn **Xác minh quyền đọc** ở dòng nguồn đã xuất bản. Kiểm tra đúng địa chỉ instance và nhập tài khoản PDI ngay trong biểu mẫu. Mật khẩu cá nhân chỉ dùng cho lần kiểm tra này. Quyền cá nhân có hiệu lực tối đa 30 phút, có thể kết thúc sớm hơn khi phiên hoặc xác minh kết nối hết hạn.
3. Nếu nguồn đang đồng bộ, giữ biểu mẫu mở và đợi nút **Xác minh** bật lại. Khi phát sinh xung đột phiên bản, kiểm tra địa chỉ PDI và nhập lại mật khẩu trên biểu mẫu. Không cần chạy lại đồng bộ. Nếu địa chỉ đã đổi, đóng biểu mẫu và mở lại để kiểm tra địa chỉ mới.
4. Nếu biểu mẫu vẫn không mở, kiểm tra nguồn đang hoạt động, đồng bộ không bị tạm dừng, phạm vi kết nối còn khớp và quyền đọc còn hạn. Nếu xác minh trả về 0 bản ghi, kiểm tra quyền tài khoản với các trường đã chọn và phiên bản đã đồng bộ. Mở **Công việc** để xem lỗi đồng bộ gần nhất.

Khi số phiên bản nguồn thay đổi trong lúc xác minh, máy chủ đối chiếu lại bản xuất bản mới nhất. Chỉ các bản ghi giữ nguyên ID, phiên bản và mã phiên bản từ ServiceNow mới được giữ quyền đã xác minh. Thay đổi cấu hình, phạm vi hay epoch yêu cầu xác minh lại.

## API và kiểm chứng

REST dùng /v1, MCP dùng POST /mcp với JSON-RPC. Cả hai cần Authorization Bearer và X-Tenant-Id. Năm công cụ chỉ đọc là lake_overview, lake_search, lake_inspect, lake_impact và lake_evidence. Xem [schema công cụ](../contracts/mcp-tools.json). Mở rộng đồ thị và tìm đường dùng REST. Nội dung nguồn chỉ là dữ liệu trích dẫn. Không đưa token vào URL truy vấn.

```powershell
pnpm install --frozen-lockfile
docker compose -p context-lake-p5 -f compose.yaml -f compose.verify.yaml run --rm verify
pnpm e2e
```

Lệnh Docker chạy kiểm tra kiểu, migration hai lần, runtime và Vitest P0–P7 cùng tests/local-answer.test.ts với lake_test dùng tmpfs. Lệnh e2e tạo project Docker ngẫu nhiên ở cổng 8788. Cấu hình compose.e2e.yaml đặt PostgreSQL thử, thư viện tệp thử và cache cài gói trên tmpfs. Không dùng cấu hình này cho dữ liệu cá nhân. Playwright dùng Chrome trên Windows hoặc Chromium trên Linux rồi dọn môi trường thử. Trên Linux cài trình duyệt bằng `pnpm exec playwright install --with-deps chromium`.

Xem artifacts/p6/results.json, parity.json, trace.json và ảnh PNG. Trace chỉ lưu actor giả, đường dẫn, phương thức và trạng thái HTTP. Bộ thử dùng PostgreSQL, worker, API và trình duyệt thật với dữ liệu mẫu, hai người dùng và một quản trị viên. Nguồn ServiceNow thử dùng adapter ngoại tuyến đi qua bước publish. Chưa nghiệm thu độc lập trên DEV và TEST thật, chưa đo tải production hoặc bật embedding có phí. Những thao tác ngoài phạm vi P6 trong OpenAPI như collections, submissions và ngân sách không thuộc bản này.
