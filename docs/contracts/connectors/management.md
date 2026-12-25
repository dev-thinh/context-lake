# Quản lý connection, discovery và source

Gắn nguồn vào workspace chung sẽ [mở quyền đọc trong tenant](../../engineering/security.md#đọc-chung-trong-tenant). Thu hồi riêng grant read không dừng chia sẻ nguồn.

Để cấu hình máy cá nhân, xem [Docker](../../guides/docker.md#nguồn-ngoài), [Native](../../guides/native.md) và [hai đường xác thực ServiceNow](servicenow.md). Các ví dụ dưới đây mô tả luồng quản lý. Đối chiếu [ngoại lệ refresh và webhook](../api.md) trước khi tự động hóa.

[API](../api.md) · [SDK](sdk.md) · [Hồ sơ ServiceNow](servicenow.md) · [Đồng bộ](../../engineering/ingestion.md) · [Bảo mật](../../engineering/security.md)

P2 xây luồng điều khiển bằng adapter giả. P3 áp dụng cho ServiceNow, P6 dùng lại qua REST và giao diện. File đi qua [upload](../../engineering/ingestion.md) và có ACL nội bộ. Các ID và định mức dưới đây chỉ dùng trong fixture, không tự tạo dữ liệu khi cài đặt.

## 1. Ai được làm gì

| Tác nhân | Hành động | Kiểm tra bắt buộc trên tài nguyên đích |
|---|---|---|
| Quản trị kết nối | Tạo, test, khám phá và thay cấu hình | Quyền quản lý trong tenant, quyền dùng secret và miền được chủ dữ liệu duyệt |
| Người quản lý nguồn | Chọn dữ liệu, lịch, ngân sách và tạo source | Quyền quản lý nguồn, dùng connection và áp dụng chính sách. Gắn workspace cần grant riêng |
| Người vận hành đồng bộ | Khởi chạy, xem run, yêu cầu refresh | Quyền sync trên source thật. Refresh còn phải có quyền trên từng mục |
| Người đọc | Tra cứu dữ liệu đã publish | Giao quyền hiện tại của lake, connection và bằng chứng chia sẻ tại nguồn |
| Worker | Nhận job từ DB, đọc dữ liệu | Kiểm tra lại quyền ủy nhiệm, tenant, epoch, cấu hình, miền, lease và ngân sách |

Mọi request của người dùng dùng phiên đã xác thực, HTTPS và JSON. Lấy tenant và actor từ phiên. Gửi `Idempotency-Key` riêng cho từng mutation, dùng lại cùng khóa khi retry cùng nội dung. Cùng khóa khác body trả 409. Nếu không còn quyền thì không trả lại kết quả cũ. Webhook có [xác thực riêng](../../engineering/ingestion.md). Ví dụ rút gọn chỉ hiển thị body.

## 2. Đăng ký và kiểm tra

`POST /v1/connections` tạo cấu hình. Thuộc tính `access_domain_id` ánh xạ tới `permission_domain` trong kho dữ liệu, phải tồn tại trong tenant và đã được duyệt. Chỉ nhận tham chiếu kho bí mật, không nhận token, password hay URL tùy ý cho token endpoint.

```json
{
  "provider":"servicenow","name":"DEV","base_url":"https://dev-example.service-now.com",
  "auth_type":"oauth_client_credentials","secret_ref":"vault://sn/dev","access_domain_id":"ad_dev"
}
```

HTTP 201 tạo bản ghi điều khiển, chưa đọc bảng.

```json
{"connection_id":"cn_dev","config_version":"1","status":"draft"}
```

`POST /v1/connections/cn_dev/test` nhận `{}`. Xác minh TLS, origin, xác thực, danh tính container, miền quyền và probe giới hạn. Kiểm tra quyền tách biệt theo bảng ở bước sau. Không ghi token, mẫu hàng hay nội dung vào audit. HTTP 200 dưới đây chỉ áp dụng khi các kiểm tra tương ứng thành công.

```json
{"status":"verified","connection_id":"cn_dev","config_version":"1","capabilities":{"delta":true,"inventory":true,"events":false,"verify":true}}
```

Khi test thất bại, giữ trạng thái chưa xác minh, trả mã lỗi an toàn và request_id. Cho phép sửa cấu hình qua quy trình quản trị có kiểm toán rồi test lại. Không tự chuyển kiểu xác thực. Test và discovery không tạo source, document, node, cạnh, vector hay lịch đồng bộ.

## 3. Khám phá có giới hạn và dự toán

`POST /v1/connections/cn_dev/discover` nhận `{}` khi connection đã verified. Tạo operation, discovery có TTL và outbox cùng transaction. HTTP 202 chỉ xác nhận đã lưu việc.

```json
{"discovery_id":"ds_1","operation_id":"op_1"}
```

`GET /v1/discoveries/ds_1` trả trạng thái và danh mục giới hạn bởi quyền người gọi. Lưu nội bộ actor phê duyệt khi tạo source, tenant, connection, config_version, container, scope_digest, phiên bản adapter, dữ liệu dự toán, thời điểm và hạn. Discovery bất biến sau khi hoàn tất. Ví dụ HTTP 200 sau khi worker chạy xong.

```json
{
  "discovery_id":"ds_1","connection_id":"cn_dev","config_version":"1","state":"succeeded",
  "expires_at":"2026-12-18T08:15:00Z",
  "partitions":[{"partition":"sys_db_object","status":"available",
    "fields":["sys_id","sys_updated_on","name","label"],"estimated_rows":100}],
  "estimate":{"requests":3,"bytes":40000,"embedding_tokens":0}
}
```

- Giới hạn discovery theo danh sách bảng, số request, byte, thời gian và số hàng mẫu. Chỉ lưu mô tả trường, bằng chứng kiểm tra và ước lượng đã lọc. Không tự tìm mọi bảng từ dictionary, đưa tên cột nhạy cảm ra UI hay lưu bản ghi mẫu. Quyền xem ước lượng tách khỏi quyền đọc dữ liệu.
- `available` cho phép chọn đúng trường đã chứng minh. `blocked` là thiếu quyền, `unsupported` là thiếu điều kiện kỹ thuật, `unknown` là chưa đủ chứng cứ. Không biến timeout hoặc trường bị che thành 0 hàng. Chỉ chọn từ discovery đã thành công. Nếu quét dở, khắc phục và tạo discovery mới.
- Tính lại cho tập đã chọn. Ví dụ 100 hàng, mỗi hàng 400 byte, trần trang 100, một probe và một lượt quét bù dự kiến cho 3 request và 40.000 byte dữ liệu chính. Chưa gồm TLS, retry và pagination bổ sung. Dự toán định kỳ cộng lượt delta, đối soát, đọc quyền và retry. Hiển thị giả định, hạn và khoảng bất định. Không có số đếm đáng tin thì công bố chưa biết, đặt trần cứng được phê duyệt trước khi chạy.
- Hiển thị riêng chi phí lấy dữ liệu, lưu trữ, FTS và semantic. `off` dùng 0 token embedding. Khi bật theo [chính sách chi phí](../../engineering/cost.md), chỉ tính đầu vào đủ quyền, qua lọc, chưa được tái sử dụng. Không gọi model để làm discovery. Đổi cấu hình, giá hay phạm vi làm dự toán cũ mất hiệu lực nếu vượt mức đã duyệt.

## 4. Chốt lựa chọn và tạo nguồn

`POST /v1/sources` là hành vi phê duyệt rõ ràng. UI trình bày các partition, trường, miền, lịch và chi phí trước khi gửi. Không có lựa chọn mặc định kiểu tất cả. Sắp xếp trường và partition khi chuẩn hóa, từ chối trùng, tập rỗng, wildcard, tên chưa duyệt, thiếu khóa bắt buộc hoặc biểu thức truy vấn thô.

```json
{
  "connection_id":"cn_dev","discovery_id":"ds_1",
  "selection":[{"partition":"sys_db_object","fields":["sys_id","sys_updated_on","name","label"]}],
  "sync_policy":{"interval_seconds":900,"reconcile_seconds":86400},
  "embedding_policy":{"mode":"off"}
}
```

1. Nạp lại discovery qua tenant và connection. Kiểm tra trạng thái, hạn, phiên bản, domain, scope và quyền tại thời điểm commit. Bản hết hạn hoặc cấu hình đổi trả 409, yêu cầu discover lại. Cấu hình sai hoặc capability thiếu trả 422. Không tự bỏ trường lỗi.
2. Tính `selector_key` từ biểu diễn chuẩn của lựa chọn và điều kiện phạm vi đã duyệt. Lưu `filter_version`, digest, phiên bản chuẩn hóa, người duyệt, thời điểm và chính sách. Lịch dùng giây nguyên dương, tuân thủ hạn mức của instance. Không dùng lịch ngắn hơn để thay quyền refresh. Chỉ chấp nhận policy đã triển khai.
3. Khóa duy nhất `(tenant, provider, external_container_id, selector_key, permission_domain)` ngăn tạo trùng kể cả khi hai người gửi cùng lúc. Container do registry xác minh, không lấy từ tên DEV. Hai workspace có cùng dữ liệu và miền quyền dùng một source, lịch, checkpoint và chi phí qua grant riêng. Chỉ liên kết sau khi xác minh quyền dùng lại. Trùng nhưng khác policy phải giải quyết với chủ nguồn, không tự ghi đè. Phản hồi không tiết lộ nguồn ẩn.
4. Khác tenant, instance, selector hoặc miền quyền phải tách source và cursor. Khi chỉ một phần phạm vi chồng lấn, không hợp nhất ACL. Credential khác chỉ được dùng thay thế khi chứng minh cùng quyền và danh tính. Lưu riêng binding tới connection.
5. Giữ trước hạn mức, tạo source mới ở revision 0, sync_state theo partition, operation và outbox cho `initial` trong một transaction. Rollback toàn bộ nếu vượt trần. Với source đã dùng chung, không phát initial lần hai. HTTP 202 minh họa đường tạo mới.

```json
{"source_id":"src_dev","operation_id":"op_2"}
```

## 5. Theo dõi, chủ động đồng bộ và xử lý sự cố

| Lời gọi | Body hoặc phản hồi |
|---|---|
| `GET /v1/operations/op_2` | HTTP 200, ví dụ `{"operation_id":"op_2","state":"published","stage":"publish","source_id":"src_dev","published_revision":"1"}` |
| `GET /v1/sources/src_dev/runs` | HTTP 200, ví dụ `{"items":[{"run_id":"run_1","operation_id":"op_2","mode":"initial","state":"published","published_revision":"1"}],"next_cursor":null}` |
| `POST /v1/sources/src_dev/sync` | `{"mode":"delta"}` hoặc initial, full, reconcile theo [điều kiện từng lượt](../../engineering/ingestion.md). HTTP 202 trả `{"operation_id":"op_3"}` |
| `POST /v1/sources/src_dev/refresh` | `{"resource_ids":["r_1"],"reason":"verify"}`. HTTP 202 trả `{"operation_id":"op_4"}`. Chặn ID sai source, epoch, quyền hoặc vượt trần trước khi lập job |
| `GET /v1/sources/src_dev/status` | Kiểm tra epoch, publication, coverage và tuổi watermark từng partition. Quét dở không thể hiện thành đã đồng bộ đủ |

`queued → running → published` khi có revision mới, `succeeded` khi hoàn tất không cần publication. `partial` báo thiếu phạm vi, `failed` báo lượt lỗi, `cancelled` kết thúc lượt bị hủy. Trạng thái enrichment độc lập. Chỉ người có quyền được xem lịch sử và nguyên nhân đã lọc. Poll có backoff và jitter, dừng khi terminal. Sau timeout gửi lại cùng Idempotency-Key trước khi tạo việc mới.

## 6. Vòng đời quản trị

Các hành vi dưới đây áp dụng cho dịch vụ quản trị. Dùng [OpenAPI](../openapi.json) để kiểm tra route, method, ETag và kiểu dữ liệu.

| Thay đổi | Thao tác theo thứ tự và điều kiện chạy lại |
|---|---|
| Tạm dừng | Chặn lịch mới, thu hồi lease, giữ mốc. Chỉ phục vụ cache khi quyền còn hiệu lực. Khi mở lại, probe, đối soát khoảng bị bỏ lỡ |
| Xoay secret | Thử phiên bản mới tách biệt, so container và scope. Đổi binding và tăng config_version, vô hiệu token, discovery và worker cũ. Nếu thử thất bại giữ bản cũ còn hợp lệ hoặc dừng an toàn |
| Thu hẹp ACL hoặc lựa chọn | Chặn ngay phần bị loại, tăng authz_version, vô hiệu snapshot/cache và công việc liên quan. Khám phá, phê duyệt lại, kiểm tra trùng selector rồi tạo phạm vi thay thế an toàn |
| Mở rộng | Phê duyệt discovery mới, dự toán lại, baseline phần mới. Không tự nhận trường vừa xuất hiện. Không tác động workspace đang dùng selector cũ |
| Clone, restore, thay danh tính | Dừng lịch và sự kiện cũ, cô lập bản cũ, kiểm chứng lại container. Cùng nguồn nhưng mất liên tục danh tính thì dựng epoch mới. Khác instance tạo source riêng |
| Gỡ grant hoặc ngắt connection | Thu hồi quyền tương ứng tức thì. Chỉ dừng source nếu hết binding tương đương hợp lệ. Ngừng sự kiện, hủy job, thu hồi secret không còn sử dụng, dọn theo retention và legal hold |

**Nghiệm thu P2.** Gửi hai yêu cầu đồng thời từ hai workspace đã được cấp quyền, xác minh chỉ có một initial và một khoản giữ. Thử lại với domain khác, phải có hai source độc lập. Thay secret giữa discovery và create, yêu cầu cũ phải bị từ chối. Thử xem run của tenant khác, đảm bảo không lộ tên, số lượng hay ID. Hủy một grant trong lúc worker chạy, kiểm tra phiên đọc cũ mất quyền ngay.
