# P3 · Chạy và kiểm chứng nhập dữ liệu

[Lộ trình P3](P3.md) · [Chuẩn bị PostgreSQL và vai trò](P1-run.md) · [Quản trị kết nối](P2-run.md)

Đã chạy được luồng File từ HTTP đến tìm kiếm. Luồng ServiceNow đã chạy qua adapter và worker với phản hồi mô phỏng. Đã thử đọc metadata qua GET trên PDI trong phạm vi incident. **G3 còn mở** vì còn thiếu kiểm chứng đầy đủ trên hai instance, bằng chứng thay đổi thực và xác nhận của chủ nguồn cùng QA. Graph Explorer vẫn chỉ đọc file trong trình duyệt. P3 ghi các cạnh do nguồn khai báo và gọi [bộ ghi P4](P4-run.md) khi publish.

## Chạy File độc lập

Dùng Node 24.19.0 và pnpm 10.33.4. Cài bằng `pnpm install --frozen-lockfile`, chạy `pnpm db:init` bằng tài khoản migration, chuẩn bị tenant và principal theo P1. Cấp biến môi trường riêng cho từng tiến trình theo [.env.example](../../../.env.example). API và worker cần cùng thư mục tuyệt đối OBJECT_ROOT thuộc người chạy, quyền 0700. Không đưa thông tin đăng nhập vào kho mã.

1. Chạy `pnpm api` với cấu hình OIDC và API_DATABASE_URL. Chạy `pnpm worker` với cùng cấu hình OIDC công khai, WORKER_DATABASE_URL và DOCUMENT_ACTOR là chuỗi JSON `{"tenantId":"<UUID tenant>","actorId":"<UUID principal worker>"}`. Mỗi worker xử lý một tenant. Có thể bỏ DOCUMENT_ACTOR khi dùng actor của manifest ServiceNow.
2. Dùng bearer và X-Tenant-Id ở mọi yêu cầu. Ví dụ dưới đây dùng biến môi trường của phiên thử. Giữ nguyên khóa và nội dung để thử lại cùng yêu cầu. Thay khóa khi tạo yêu cầu mới.

```sh
curl -sS http://127.0.0.1:8080/v1/documents \
  -H "Authorization: Bearer $TOKEN" -H "X-Tenant-Id: $TENANT" \
  -H "Idempotency-Key: demo-guide-01" -F "file=@guide.md" -F "scope=personal"
```

3. Dùng operation_id trong phản hồi 202 để gọi `GET /v1/operations/{id}`. Khi complete, dùng document_id để gọi `GET /v1/documents/{id}` và `GET /v1/documents/{id}/search?q=payments`. Kết quả gồm ID, trường và vị trí bằng chứng. Danh sách riêng ở `GET /v1/documents`.
4. PUT cùng đường dẫn tài liệu với multipart mới hoặc DELETE không có thân. Gửi If-Match bằng ETag hiện tại và Idempotency-Key mới. Xóa chặn đọc ngay khi API commit. Worker ghi dấu xóa. Nếu thay file mà parse lỗi, bản cũ còn đọc được.

[Tiếp nhận](../../../src/documents/upload.ts) giới hạn mỗi chủ sở hữu 10 MiB tính cả bản đang dùng và phần chờ, 100 tài liệu và 8 lượt tải chờ. Cần Content-Length. API đếm byte và giữ multipart trong bộ nhớ với giới hạn 10 MiB cộng 64 KiB trước khi ghi file tạm quyền 0600. [Parser](../../../src/documents/parse.ts) đọc Markdown, TXT và JSON UTF-8 trong worker thread, tối đa 5 giây, heap thế hệ cũ 96 MiB. Không tải URL nhúng. Kiểm tra chuỗi nhạy cảm theo mẫu có thể bỏ sót. Chỉ hỗ trợ phạm vi personal.

## ServiceNow chỉ đọc

1. Chủ nguồn duyệt instance thử, địa chỉ IPv4 công cộng, tài khoản OAuth client_credentials, miền quyền, bảng, trường, bản ghi kiểm chứng và hạn hiệu lực. Giới hạn mạng đi ra ở môi trường triển khai. Client kiểm tra HTTPS, hostname thuộc service-now.com và DNS theo địa chỉ đã duyệt. Chỉ POST tới /oauth_token.do và GET Table API. Không theo redirect.
2. Trên API, đặt CONNECTION_ORIGINS ánh xạ origin sang ID container được duyệt. Tạo connection theo P2. Dùng ID trả về để chuẩn bị [manifest worker](../../../src/connectors/servicenow/runtime.ts) bên ngoài repo. Thay toàn bộ giá trị mẫu trước khi chạy.

```json
{
  "actor": {"tenantId": "<tenant>", "actorId": "<worker>"},
  "vaultRoot": "/run/lake/secrets",
  "instances": [{
    "tenant": "<tenant>", "connection": "<connection>", "version": "1",
    "origin": "https://example.service-now.com", "container": "<instance>",
    "domain": "<access_domain_id>", "ref": "vault://<tenant>/pilot",
    "addresses": ["<IPv4>"], "validUntil": "<UTC ISO 8601>",
    "rules": [{
      "partition": "sys_db_object",
      "fields": ["sys_id", "sys_updated_on", "name", "label"],
      "canary": "<sys_id thử gồm 32 ký tự hex thường>"
    }],
    "readers": {"<principal>": ["sys_db_object.name", "sys_db_object.label"]},
    "delta": false
  }]
}
```

3. Provider bí mật hiện đọc file được mount trong vaultRoot quyền 0700. File `<tenant>-pilot.json` thuộc người chạy, quyền 0600, tối đa 8192 byte. Cần các trường tenant, connection, origin, configVersion khớp manifest, cùng version của bí mật, clientId và clientSecret. Hai phiên bản đều là chuỗi. Khi xoay khóa, cập nhật reference, phiên bản và khởi động lại worker rồi kiểm tra và duyệt lại.
4. Đặt SERVICENOW_MANIFEST là đường dẫn file JSON của worker. Tắt P2_SIMULATION. Chạy test, discover, preview và phê duyệt source theo [P2](P2-run.md). Chọn đúng trường, bỏ filterId. Ngoài readers, cần cấp quyền đọc nguồn trong workspace. Thu hồi grant ngay khi cần ngừng truy cập. Thay đổi file manifest cần nạp lại worker và đồng bộ lại.
5. Theo dõi `GET /sources/{id}/status`. Bắt đầu từ sys_db_object, sys_dictionary và sys_script. Các bảng bổ sung cần extended=true trong rule, trường mã cần allowCode=true và chọn tường minh theo [danh mục](../../../src/connectors/servicenow/tables.ts). Không nhập ticket. Để kiểm tra từ ứng dụng hiện tại, phân giải snapshot và gọi [/v1/search](../../contracts/api.md).

Mỗi cửa sổ quét hai lượt theo thứ tự khác nhau, dùng offset, tối đa 100 hàng mỗi trang và kiểm tra X-Total-Count, ID cùng phiên bản. Cách này phát hiện sai khác giữa hai lượt, vẫn phụ thuộc độ ổn định của nguồn. Chỉ bật delta sau khi kiểm chứng mốc UTC và khoảng chồng 120 giây. Nếu thiếu hàng khi quét toàn bộ, worker chặn đọc partition. Chủ nguồn phải xác minh trước khi khai báo confirmedDeletes trong manifest. Mỗi phần tử cần source, epoch, externalId dạng bảng/sys_id, nativeVersion cũ và proof tham chiếu bằng chứng duyệt. Chạy lại đầy đủ. Một lần 404 không đủ để xóa.

## Xuất bản và lưu giữ

[Bộ ghi chung](../../../src/publish/commit.ts) kiểm tra epoch và revision nền, ghi phiên bản, alias, quan hệ khai báo, chỉ mục văn bản, outbox và con trỏ hiện hành. Với ServiceNow, giao dịch bao gồm checkpoint từng partition. Partition đã commit giữ nguyên nếu bảng kế tiếp lỗi. Các đích chưa phân giải chờ P4. Chưa đo tải instance lớn với thời hạn lease hiện tại.

Mặc định lưu blob cục bộ. Để dùng [S3](../../../src/storage/s3.ts), cấu hình bucket riêng bật versioning, S3_BUCKET, AWS_REGION và vai trò AWS giới hạn cho worker. Giữ OBJECT_ROOT cho vùng tạm. Worker kiểm tra lại phiên bản và SHA-256 trước khi commit. Chưa chạy với bucket thật.

Tài liệu đã xóa mặc định còn giữ blob. Sau khi xác minh hết ràng buộc lưu giữ, quản trị dữ liệu mới được gỡ held và đặt purge_after. [Worker dọn dẹp](../../../src/storage/collect.ts) kiểm tra tham chiếu và chờ thêm 7 ngày trước khi xóa vật lý. Nếu tiến trình dừng giữa ghi object và commit, cần đối soát file tạm và object mồ côi thủ công.

## Bằng chứng và phần còn mở

- Chạy `pnpm typecheck` và `pnpm exec vitest run tests/p0 tests/p1 tests/p2 tests/p3`. PostgreSQL 17 đạt 148 ca, PGlite đạt 147 ca. Một ca kiểm tra khóa chỉ chạy trên PostgreSQL. [File](../../../tests/p3/file.test.ts) và [ServiceNow](../../../tests/p3/servicenow.test.ts) có 23 ca, gồm S3 mô phỏng. Bộ tuân thủ P1 chạy trên provider mẫu. Các ca P3 kiểm tra hai adapter riêng.
- Chạy `pnpm verify:runtime` trên lake_test dùng một lần. Hai lượt tải đồng thời 6 MiB với hạn mức 10 MiB chỉ nhận một, chủ file tìm được nội dung sau publish.
- Khi được cấp instance, đặt SERVICENOW_TEST_MANIFEST trỏ tới manifest thử đã duyệt rồi chạy `pnpm exec vitest run tests/integration/servicenow.test.ts`. Nếu thiếu biến, ca này bị bỏ qua. Bài thử chỉ kiểm tra probe và discovery, ghi tên bảng vào artifacts/p3/canaries.json.
- Để đóng G3, chạy đồng bộ thật, đối chiếu quyền trường và nhật ký chỉ đọc, sửa metadata thử, kiểm tra delta, thu hồi quyền, đối soát xóa và cách ly hai instance theo [P3-07 và G3](P3.md). Lưu bằng chứng đã lọc trong artifacts/p3 và lấy xác nhận của QA cùng chủ nguồn.

## Kiểm tra giới hạn trên PDI bằng tài khoản tạm

Lệnh `pnpm test:pdi` đọc sáu biến PDI_DEV_* và PDI_TEST_* theo [.env.example](../../../.env.example) từ file `.env` tại gốc repo hoặc môi trường tiến trình. Đặt quyền 0600 cho file và dùng dấu nháy quanh mật khẩu. ORIGIN là HTTPS của PDI dạng dev12345.service-now.com. Có thể kiểm tra riêng một instance bằng `pnpm test:pdi DEV` hoặc `pnpm test:pdi TEST`. Chỉ dùng tài khoản đã được chủ nguồn cho phép. Xóa sáu biến sau khi thử. API và worker triển khai vẫn dùng cấu hình OAuth và secret_ref riêng.

Lệnh chỉ gửi GET qua HTTPS với Basic Auth tới Table API. Phạm vi gồm sys_db_object của incident, sys_dictionary của priority trên incident hoặc task và sys_script có collection là incident. Chỉ lấy ID, thời điểm cập nhật và các trường tên, nhãn, element hoặc collection tương ứng. Không lấy ticket hay nội dung script. Mỗi bảng quét hai thứ tự cho lần đầu và delta. Giới hạn mỗi instance là 60 request, 8 MiB và 90 giây. Nếu nhận 401, lệnh dừng instance đó. Xác minh cấu hình đăng nhập và quyền dùng Basic Auth trước khi chạy lại.

Bản sao nằm trong PGlite ở RAM. Lệnh kiểm tra publish, replay, tìm kiếm, quan hệ applies_to, cách ly nguồn và rút grant trên bản sao. Chỉ lưu số đếm và mã lỗi tại artifacts/p3/pdi*.json. Không nối mẫu giới hạn với checkpoint của worker đang chạy. Delta rỗng không chứng minh đã xử lý một thay đổi. Dùng fixture cho các ca cần sửa hoặc xóa dữ liệu khi chỉ được đọc PDI.

Có thể chạy canary OAuth bằng `pnpm test:servicenow` với SERVICENOW_TEST_MANIFEST trong môi trường hoặc file `.env.servicenow`. Lệnh yêu cầu manifest và không tự chuyển sang tài khoản PDI. Cổng G3 còn cần bằng chứng chạy worker trên phạm vi được phê duyệt, đối chiếu thay đổi thực, quyền, xóa và phê duyệt độc lập.

### Mở đồ thị DEV trên trình duyệt

Chạy `pnpm graph:dev` với ba biến PDI_DEV_* rồi mở `.local-graphs/DEV.html`. Lệnh đọc lại metadata bằng GET và xuất bản chụp tĩnh sau khi kiểm tra quyền. Có thể nhập `.local-graphs/DEV.json` vào Graph Explorer. Hai file chứa tên bảng, trường và Business Rule nội bộ, không chứa mật khẩu, sys_id hoặc mã script. Git bỏ qua thư mục này. Bản chụp không tự cập nhật khi quyền hay dữ liệu thay đổi. Xóa file khi dùng xong.
