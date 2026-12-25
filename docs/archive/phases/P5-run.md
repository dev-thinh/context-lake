# P5 · Chia đoạn và truy xuất bằng chứng

[Tiêu chí G5](P5.md) · [Vận hành P4](P4-run.md) · [Chia đoạn](../../engineering/processing.md) · [Truy vấn](../../engineering/retrieval.md)

## Kiểm thử từ máy Windows

Chạy Docker Desktop với Linux containers. Từ thư mục gốc, đặt POSTGRES_PASSWORD trong .env thành mật khẩu riêng cho DB dùng một lần. Nếu chưa có .env, sao chép .env.example. Giữ nguyên file nếu đã có cấu hình. Lệnh sau dùng PostgreSQL 17 và pgvector 0.8.1, chạy Node 24.19.0 trong Linux để kiểm tra UID, quyền 0700 và liên kết file. Không cần cài PostgreSQL vào Windows.

```powershell
docker compose -p context-lake-p5 -f compose.yaml -f compose.verify.yaml run --rm verify
```

Lệnh cài theo lockfile, kiểm tra kiểu, chạy migration hai lần, kiểm tra runtime bằng hai login riêng và chạy Vitest P0–P7 cùng tests/local-answer.test.ts. Container chỉ mount mã và tài liệu ở chế độ đọc, ghi kết quả vào artifacts. DB lake_test lắng nghe trên 127.0.0.1:55432. **Dữ liệu thử nằm trong tmpfs và mất khi dừng PostgreSQL.** Dừng bằng `docker compose -p context-lake-p5 stop postgres`. Không dùng DB này cho dữ liệu làm việc. Chạy riêng các bài hồi quy cũ trên máy có pnpm, Node và Python 3.10+ với jsonschema 4.x.

```powershell
pnpm install --frozen-lockfile
node tests/graph.test.cjs
node tests/docs.test.cjs
node tests/explorer.test.cjs
python tests/contracts_test.py
```

## Dùng thư viện và CLI

Môi trường Linux hiện hữu cần chạy `pnpm db:init` đến 054 và khởi động lại các tiến trình. Nguồn cũ cần `pnpm graph rebuild "$SOURCE" "$EPOCH" "$REVISION"` để thêm manifest và cập nhật bằng chứng P4. Chỉ dùng epoch và head hiện hành. Nhập lại Markdown cũ nếu cần cây heading và ranh giới code fence mới. Publish mới ghi FTS và từng occurrence nguyên tử với graph. Tokenizer E5 chạy cục bộ, kiểm tra SHA-256 khi nạp. Không tải trọng số.

Dùng cùng biến xác thực, vai trò và thư mục riêng như [CLI P4](P4-run.md). Lệnh đọc sau chạy bằng login API. Không đưa nội dung riêng vào lịch sử lệnh hoặc log dùng chung.

```sh
pnpm graph search "$WORKSPACE" "incident.priority"
pnpm graph search "$DOCUMENT_ID" "priority" --personal
pnpm graph inspect "$DOCUMENT_ID" "$OCCURRENCE_ID" --personal
```

Lấy occurrence ID từ items[].id. Mỗi lần gọi CLI mở một giao dịch mới và kiểm tra lại quyền. Inspect nhận tối đa 50 ID phân cách bằng dấu phẩy, mặc định 2.048 token tính cả JSON. Locator tham chiếu đoạn đầy đủ. Khi truncated, start và end chỉ phần đã trả theo khoảng nửa mở UTF-16 trong trường chuẩn hóa. JSON có thêm Pointer. Chưa có ánh xạ byte tới tệp thô, tiêu đề bảng lặp hoặc chữ ký hàm tổng hợp.

Trong một giao dịch đã xác thực, gọi `openRetrieval(db, workspace, options)` từ src/retrieval/search.ts. Dùng search để xếp hạng, list để duyệt occurrence theo kind hoặc source với cursor, inspect để mở bằng chứng và similar để xem tối đa 20 gợi ý có cosine từ 0,8. Gợi ý tách khỏi impact. Mỗi phiên giữ cursor trong bộ nhớ tối đa 60 giây, kiểm tra lại dấu vân tay của tập đọc được. Nếu nhận snapshot_changed, tạo phiên mới. complete của list chỉ xác nhận đã duyệt hết tập occurrence nhìn thấy. Snapshot liên yêu cầu và giao diện REST/MCP thuộc P6.

## Tạo vector E5

Ứng dụng một người dùng chạy worker trong app theo [hướng dẫn P6](../../guides/docker.md#tìm-kiếm-ngữ-nghĩa). Với CLI, cấu hình login worker và DOCUMENT_ACTOR cho tenant. Tải và kiểm tra model một lần. Ví dụ này duyệt trường body với ngân sách 30.900 token trong epoch.

```sh
node scripts/model.ts
pnpm graph enrich "$SOURCE" "$EPOCH" e5-small-int8-v1 body 30900
pnpm graph enrich "$SOURCE" "$EPOCH"
```

Đặt LAKE_QUERY_PROFILE=e5-small-int8-v1 cho truy vấn CLI. ONNX Runtime tạo vector 384 chiều bằng CPU. PostgreSQL tính cosine trong tập được phép đọc. Lệnh `pnpm graph enrich "$SOURCE" "$EPOCH" off` dừng tác vụ của CLI. Với app một người dùng, chỉnh lựa chọn E5 trong bước duyệt nguồn ServiceNow.

## Bằng chứng và phạm vi

Xem artifacts/p5/results.json, usage.json và quality.json sau khi chạy. Bộ 100 đoạn cho 50 người đọc dùng 30.000 token giả lần đầu và 900 khi sửa ba đoạn. Bộ ba câu hỏi tổng hợp đo Recall@10, p95, token đầu ra, độ chính xác cạnh và chi phí. Recall@10 lần lượt là 0,75 với FTS, 0,75 khi thêm vector giả và 1,0 khi thêm graph. Mẫu này chỉ kiểm tra luồng. Chưa đủ căn cứ bật vector mặc định, đánh giá ngữ nghĩa thực hoặc kết luận về tải lớn. Việc quét và kiểm tra lại tập quyền còn phụ thuộc kích thước corpus. G4 và G5 chờ duyệt độc lập.
