# Chạy Native trên devbox Linux

Dùng `pnpm local` trên máy cá nhân chạy Docker. Trên devbox, `pnpm native` chạy cùng ứng dụng trong [scripts/local.ts](../../scripts/local.ts), gồm Web UI, REST, MCP, Worker và E5. Mỗi máy có database, kho object và thông tin đăng nhập riêng. Hai chế độ cùng dùng cổng 8787 mặc định.

## Từ Windows qua máy SSH

Trên Windows, mở `%USERPROFILE%\.ssh\config`, thêm dòng sau vào khối `Host` đang dùng cho devbox rồi kết nối lại SSH một lần.

```sshconfig
    LocalForward 127.0.0.1:18787 127.0.0.1:20107
```

Trong terminal trên máy SSH, vào `~/work/context-lake` và chạy `pnpm native`. Mở liên kết đăng nhập in ra trong trình duyệt Windows. Giữ kết nối SSH khi sử dụng. URL chứa token cá nhân, chỉ hiện khi chạy lệnh trong terminal tương tác. Dùng `pnpm native:login` để lấy phiên mới.

Lệnh khởi động container Podman `devbox` nếu cần, chạy Native trong `/work/context-lake` và kiểm tra proxy qua `/ready`. Cổng Windows 18787 chuyển qua SSH đến `127.0.0.1:20107` trên máy chủ. Podman đã ánh xạ cổng này vào container, nơi proxy kết nối tới API ở `127.0.0.1:8787`. Máy SSH cần có pnpm và Podman với cấu hình này. Chạy lại lệnh sẽ dùng lại proxy. Dùng `pnpm native:status` để kiểm tra và `pnpm native:stop` để dừng cả proxy và ứng dụng.

Kiểm tra trên Windows bằng `curl.exe http://127.0.0.1:18787/ready`. Nếu máy SSH báo sẵn sàng nhưng Windows chưa kết nối được, kiểm tra đúng khối `Host`, cổng 18787 còn trống trước khi kết nối và phiên SSH đã được mở lại.

## Khởi động trực tiếp trong devbox

Sau khi cập nhật mã, chờ đồng bộ hoàn tất rồi chạy `pnpm native:stop` và `pnpm native`. Mở liên kết đăng nhập mới vì API tạo khóa phiên khi khởi động. Chạy riêng `pnpm native` khi API đang hoạt động sẽ dùng lại tiến trình cũ. Từ [migration 090](../../db/migrations/090_shared_graph.sql), Graph chung không yêu cầu xác minh PDI cá nhân. Khi đổi extractor, xem [cách dựng lại chỉ mục Native](../engineering/graph.md#dựng-lại-chỉ-mục).

Khi nâng cấp, kiểm tra [phiên bản DB](../engineering/data-model.md) trước và sau khi khởi động lại. Lệnh status xác nhận dịch vụ đang chạy, chưa xác nhận đã áp mọi migration. [Các bước bàn giao](../engineering/README.md) nêu cách kiểm tra chỉ mục.

Devbox hiện tại đã có runtime trong `.itsm/runtime`. Với máy Linux mới, chuẩn bị Node.js 24.19.0, pnpm 10.33.4, PostgreSQL 17 có pgvector và các extension của migration, bash, curl, flock và setsid. Đặt pg_ctl và initdb trong PATH. Chạy `pnpm install --frozen-lockfile` sau khi clone. Lần đầu cần tải model E5 nếu chưa có file đúng checksum.

```bash
cd /work/context-lake
pnpm native
pnpm native:status
pnpm native:login
```

Chuyển tiếp cổng 8787 trong VS Code Remote SSH và mở URL từ terminal trên máy cá nhân. URL chứa token cá nhân, giữ kín và tránh lưu trong log. Phiên có hạn 8 giờ. Chạy lại `pnpm native:login` để cấp phiên mới mà không khởi động lại ứng dụng. API lắng nghe trên 127.0.0.1 cổng 8787, Worker trên 127.0.0.1 cổng 8789. PostgreSQL dùng Unix socket.

Dùng `pnpm native:stop` để dừng ứng dụng và PostgreSQL. Chờ job đang chạy kết thúc trước khi dừng. Xem log ở `.itsm/private/api.log` và `.itsm/pg/log`. Sau khi reboot, chạy lại `pnpm native`.

## ServiceNow

- Trên database mới, mở **Nguồn dữ liệu → Thêm kết nối** để cấu hình nguồn và duyệt phạm vi đọc. Quản lý nguồn và đồng bộ qua UI. Chọn **Đồ thị** trên dòng nguồn đã xuất bản để mở trực tiếp.
- Trên devbox đã có `.itsm/private/identity.json`, ứng dụng dùng lại chủ sở hữu, nguồn ITSM Core và các bộ lọc đã duyệt. Giữ nguyên thư mục `.itsm/` và file `.env` riêng của máy. Không đưa dữ liệu này vào Git.
- Với nguồn ITSM Core có sẵn, `pnpm native:sync` yêu cầu Worker chạy đồng bộ delta qua API. Kiểm tra kết nối trên UI nếu xác minh kết nối đã hết hạn. Dùng `pnpm native:verify` khi cần xác minh PDI cho chức năng cá nhân. [Đọc graph chung](../engineering/security.md#đọc-chung-trong-tenant) trên web và qua Copilot từ migration 090 không yêu cầu bước này. Hai lệnh này dùng cấu hình PDI_DEV trong `.env`. Quyền đọc cá nhân tối đa 30 phút, độc lập với phiên web.
- Mặc định Worker xử lý hàng đợi và yêu cầu từ UI. Để bật lịch định kỳ, dừng rồi dùng `LAKE_NATIVE_SCHEDULE=1 pnpm native`. Docker vẫn dùng lịch mặc định. Tránh chạy CLI ITSM trực tiếp đồng thời với Worker.

## GitHub Copilot

Trên devbox, mở riêng `/work/copilot-context-lake` trong VS Code Remote SSH. Cấu hình MCP của workspace chạy `node /work/context-lake/scripts/copilot-mcp.ts --itsm-local --socket` từ workspace SSH dùng chung thư mục với container và đọc phiên đăng nhập mới khi gọi công cụ. Mở `/work/copilot-native` trong cửa sổ khác để so sánh, tắt Context Lake nếu có cấu hình MCP toàn cục. Dùng cùng model và chat mới cho mỗi lần thử. Xem [câu hỏi kiểm tra](copilot-graph.md).

## Thành phần Native

[Trình khởi động](../../scripts/native.sh) quản lý tiến trình và các cổng. [Native AI](../../scripts/native-ai.sh) quản lý llama.cpp. [Lệnh trên host](../../scripts/native-host.sh) và [proxy TCP](../../scripts/native-proxy.ts) dành riêng cho bố cục Podman nêu trên. Proxy lắng nghe trên mọi giao diện bên trong container. Lệnh trên host kiểm tra ánh xạ loopback, cần kiểm tra thêm khả năng truy cập từ các container cùng mạng. [Tích hợp ITSM](../../scripts/itsm-local.ts) khôi phục cấu hình nguồn đã duyệt và cấp phiên web. [Lệnh xác minh](../../scripts/itsm-verify.ts) dùng API xác minh cá nhân. [Client Native](../../scripts/native-client.ts) đọc trạng thái và gửi yêu cầu đồng bộ qua API.

Mật khẩu PostgreSQL nằm trong `.itsm/private/key`. Khóa mã hóa kết nối ServiceNow nằm riêng trong `.itsm/private/servicenow.key`. Giữ các tệp này trong phạm vi tài khoản devbox. Bản sao lưu cần bảo vệ cả database, kho object và cấu hình riêng.

Khi IDE chạy MCP trên máy SSH và API chạy trong Podman, tùy chọn `--socket` kết nối qua `.itsm/private/ui.sock`. Cả hai phải truy cập được cùng thư mục dự án với quyền của chủ sở hữu. Sau khi đổi cấu hình, khởi động lại server MCP trong IDE và gọi `lake_catalog` rồi `lake_open`. Nếu gặp `LAKE_SOCKET_UNAVAILABLE`, kiểm tra `pnpm native:status` trong container và quyền truy cập socket từ terminal SSH.

## Bật AI cho Web UI

Chạy `pnpm native:ai` để bật Qwen3 0.6B và khởi động ứng dụng nếu cần. Sau đó `pnpm native` tự bật lại AI theo lựa chọn đã lưu. Kiểm tra bằng `pnpm native:status`. Dùng `pnpm native:ai:stop` để tắt riêng LLM và xóa lựa chọn tự bật. Lệnh `pnpm native:stop` dừng cả ứng dụng, LLM và PostgreSQL.

Trên devbox, [llama.cpp b13683](https://github.com/ggml-org/llama.cpp/releases/tag/b13683) chạy với 4 luồng CPU, 1 yêu cầu đồng thời và cửa sổ 4096 token. API dùng Unix socket riêng `.itsm/private/llama.sock`. Xem log ở `.itsm/private/llama.log`. Sau khi khởi động lại API, lấy URL mới qua `pnpm native:login`.

Khi chuyển sang devbox Linux x86-64 mới, đặt llama-server và thư viện tương ứng trong `.itsm/llama/`, cài libgomp1 và đặt [Qwen3-0.6B-Q8_0.gguf](https://huggingface.co/Qwen/Qwen3-0.6B-GGUF/blob/23749fefcc72300e3a2ad315e1317431b06b590a/Qwen3-0.6B-Q8_0.gguf) trong `artifacts/models/`. SHA-256 của model là `9465e63a22add5354d9bb4b99e90117043c7124007664907259bd16d043bb031`. Các file này nằm ngoài Git.

Khi hỏi bằng ngôn ngữ tự nhiên, web tìm trích đoạn trong phạm vi được phép đọc. LLM chọn một câu có bằng chứng. API kiểm tra trích dẫn trước khi hiển thị câu gốc. Nếu bằng chứng mâu thuẫn hoặc trích dẫn không khớp, người dùng vẫn có thể đọc các đoạn đã tìm được. Phân tích rule và đếm node có thể chạy trực tiếp, không gọi LLM.
