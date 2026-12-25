# ServiceNow · Đọc metadata cấu hình

Trước khi đưa script hoặc điều kiện vào graph, xác nhận có thể [chia sẻ cho toàn tenant](../../engineering/security.md#đọc-chung-trong-tenant). Kiểm tra kết nối nguồn và xác minh cá nhân phục vụ các mục đích riêng.

[Quản lý](management.md) · [SDK](sdk.md) · [Đồng bộ](../../engineering/ingestion.md) · [P3](../../archive/phases/P3.md) · [Đồ thị](../../guides/content-graph.md)

ServiceNow là provider ngoài đầu tiên. File hoạt động độc lập. Mục tiêu P3 là nhập cấu hình được chủ nguồn duyệt, đối soát được theo từng bảng và truy ngược tới bằng chứng. Không nhập ticket, dữ liệu nghiệp vụ, journal, attachment, user, mật khẩu hoặc giá trị thuộc tính hệ thống. Không tạo, sửa, xóa record, cài callback, chạy script, deploy hay apply vào instance. Đây là thiết kế từ cơ sở dữ liệu rỗng, chưa xác nhận trên instance khách hàng.

## Hai cách kết nối hiện có

- Đường quản lý dùng [manifest](../../../src/connectors/servicenow/runtime.ts) và [client OAuth](../../../src/connectors/servicenow/client.ts). Mục 1 trình bày yêu cầu cấu hình cho đường này.
- Đường cá nhân dùng Basic qua HTTPS trong [local](../../../src/connectors/servicenow/local.ts), [ITSM](../../../src/connectors/servicenow/itsm.ts), [PDI](../../../src/connectors/servicenow/pdi.ts) và [xác minh quyền cá nhân](../../../src/connectors/servicenow/personal.ts). Bộ xác minh giới hạn origin dạng `https://dev<chữ số>.service-now.com`. Truy vấn cố định `sys_id=javascript:gs.getUserID()` trên sys_user dùng để nhận diện người gọi. Bảng này không thuộc danh mục nhập graph. Không suy rộng hỗ trợ PDI sang môi trường doanh nghiệp.
- [Adapter](../../../src/connectors/servicenow/adapter.ts) tăng sysparm_offset theo bước 100 và đọc lại cửa sổ để so khớp trước khi chốt checkpoint. Mục 4 nêu thêm lựa chọn thiết kế. Kiểm tra confirmedDeletes trong runtime trước khi coi bản ghi biến mất là đã xóa. Webhook ServiceNow chưa hoạt động.

## 1. Thiết lập và kiểm tra xác thực OAuth

1. Quản trị viên của khách hàng kiểm tra release, plugin OAuth 2.0 và quy trình thay đổi trên instance thử nghiệm. Đối với cấu hình mô tả trong [Client Credentials](https://www.servicenow.com/docs/r/platform-security/authentication/client-credentials.html), bật thuộc tính boolean `glide.oauth.inbound.client.credential.grant_type.enabled` nếu đã được phép. [Hướng dẫn tạo thuộc tính](https://www.servicenow.com/docs/r/platform-security/authentication/create-cc-sys-prop.html) nêu vai trò quản trị dùng để thiết lập. Connector không tự sửa thuộc tính này.
2. Tạo OAuth client inbound riêng cho từng môi trường. Gắn **OAuth Application User** là tài khoản tích hợp chuyên dụng với quyền đọc tối thiểu và giới hạn **REST API Auth Scope** theo [hướng dẫn ServiceNow](https://www.servicenow.com/docs/r/platform-security/authentication/add-oauth-application-user.html). Kiểm tra quyền truy cập web service, bảng, hàng, trường và domain. Không cấp admin cho worker. Nếu không đáp ứng được thì dừng onboarding.
3. Lưu client_id và client_secret trong vault theo tenant và connection. Registry quản trị gán `external_container_id` bất biến cho instance đã xác minh, ánh xạ hostname chính và alias đã duyệt. Không suy ra danh tính chỉ từ tên hiển thị, địa chỉ IP hay một sys_id giống nhau. DEV và TEST dù là bản clone vẫn tách container. Khi nghi ngờ restore, cô lập và kiểm tra epoch trước khi đồng bộ lại.
4. Cho phép đúng HTTPS origin đã xác minh, kiểm tra hostname chuẩn hóa, DNS và địa chỉ đích mỗi lần kết nối, cấm userinfo, query, fragment, port lạ, IP nội bộ chưa duyệt, metadata endpoint và redirect. Dùng egress proxy có kiểm soát, kiểm chứng TLS đầy đủ. Tạo đường dẫn trên server. Ngoại lệ duy nhất cho POST là `/oauth_token.do` cùng origin. Mọi request dữ liệu đều là GET tới Table API trong danh mục bên dưới.

Ví dụ trao đổi đã che giá trị. Dùng bộ mã hóa form UTF-8 cho từng trường. Xem [endpoint và định dạng yêu cầu inbound](https://www.servicenow.com/docs/r/api-reference/rest-api-explorer/t_EnableOAuthWithREST.html) và [grant cho tích hợp máy chủ](https://www.servicenow.com/docs/r/platform-security/authentication/client-credential-grant.html).

```http
POST /oauth_token.do HTTP/1.1
Host: dev-example.service-now.com
Content-Type: application/x-www-form-urlencoded
Accept: application/json

grant_type=client_credentials&client_id=REDACTED&client_secret=REDACTED
```

Khi nhận 200, kiểm tra JSON, access_token không rỗng, loại Bearer và expires_in hợp lệ. Chỉ giữ token trong bộ nhớ theo `(tenant_id, connection_id, config_version, secret_version, origin, scope)`. Tính hạn an toàn từ lúc bắt đầu request bằng đồng hồ đơn điệu, trừ min(60 giây, 10% TTL). Gộp các yêu cầu cấp mới đồng thời cùng khóa. Khi gần hết hạn gọi lại grant gốc, không phụ thuộc refresh_token. Nếu 401 khi GET, chỉ hủy đúng thế hệ token đã dùng, lấy token mới và thử lại GET một lần. 401 tiếp hoặc lỗi grant dừng connection. 403 chặn phạm vi bị ảnh hưởng, không đổi tài khoản. Xoay secret làm mất hiệu lực cache và job cũ.

**Lưu ý khi tham khảo mã cũ.** Client thử nghiệm trước đây có nhánh tên OAuth nhưng gửi `grant_type=password` kèm username/password, hoặc dùng Basic và bearer tĩnh. Không chuyển các cơ chế này vào cấu hình mới. Cũng không tái sử dụng ID nguồn cố định theo bảng, slug theo tên, logic bỏ qua 400/403/404 hay suy ra xóa từ inactive. Các bài thử dưới đây nhằm phát hiện lại những lỗi đó.

## 2. Danh mục và lựa chọn trường

[Danh mục mã nguồn](../../../src/connectors/servicenow/tables.ts) có 21 bảng. [ITSM Core](../../../src/connectors/servicenow/itsm.ts) chọn 18 nhóm cấu hình cho 10 bảng nghiệp vụ trong [phạm vi P6](../../guides/docker.md#nguồn-ngoài). Cột Core cho biết có profile. Quyền đọc, bộ lọc và trường thực tế còn phụ thuộc selection, phiên bản và ACL. Cả ba bảng đầu hỗ trợ chế độ cơ bản. Các bảng còn lại yêu cầu chế độ mở rộng.

Bắt buộc chung có `sys_id` và `sys_updated_on`. `sys_mod_count` là tùy chọn chung. Các cột sau liệt kê phần bổ sung. Trường mã và điều kiện còn cần quyền đọc code.

| Bảng | Loại | Core | Bắt buộc thêm | Tùy chọn thêm |
|---|---|---|---|---|
| sys_db_object | table | Có | name | label, super_class, sys_scope |
| sys_dictionary | field | Có | name, element | column_label, internal_type, reference, mandatory, read_only, max_length, active, sys_scope |
| sys_script | business_rule | Có | name, collection | when, order, action_insert, action_update, action_delete, action_query, active, sys_scope, filter_condition, condition, script, advanced, template, abort_action |
| sys_scope | scope | Không | scope | name, version, short_description |
| sys_choice | choice | Có | name, element, value | label, language, sequence, inactive, dependent_value |
| sys_script_include | script_include | Có | name | api_name, client_callable, description, active, sys_scope, script |
| sysauto_script | scheduled_job | Có | name | run_type, active, sys_scope, script, condition |
| sys_ui_policy | ui_policy | Có | short_description, table | order, on_load, reverse_if_false, inherit, active, sys_scope, conditions, script_true, script_false |
| sys_ui_policy_action | ui_policy_action | Có | ui_policy, field | table, mandatory, visible, disabled, cleared |
| sys_script_client | client_script | Có | name, table | type, field, ui_type, active, sys_scope, script, condition, applies_extended, order |
| sys_ui_action | ui_action | Có | name, table | action_name, client, active, sys_scope, condition, script, client_script_v2, order |
| sys_security_acl | acl | Có | name, operation, type | admin_overrides, active, sys_scope, condition, script |
| sysrule_assignment | assignment_rule | Có | name, table | active, order, condition, script |
| sysrule_view | view_rule | Có | name, table | active, order, condition, script |
| sysrule_escalate | escalation_rule | Có | name, table | order, condition, assignment_script, advanced_condition, reset_condition, pause_condition |
| sys_data_policy2 | data_policy | Có | short_description, model_table | conditions, active, inherit, reverse_if_false |
| sys_data_policy_rule | data_policy_action | Có | field, sys_data_policy | table, mandatory, disabled |
| sys_dictionary_override | dictionary_override | Có | name, element | base_table, mandatory_override, read_only_override, calculation_override, calculation, reference_qual_override, reference_qual |
| sysevent_email_action | notification | Có | name, collection | active, condition, advanced_condition, event_name, send_when |
| sysevent_register | event | Không | event_name | table, description |
| sysevent_script_action | script_action | Không | name, event_name | active, order, condition_script, script |

Loại hẳn `sys_properties`, `v_plugin`, bảng phát hiện tự động và mọi bảng giao dịch khỏi profile trên. Không cho wildcard, dot-walk tùy ý, `sysparm_query_no_domain`, điều kiện `javascript:` do người dùng nhập hay URL từ dữ liệu trả về. Các trường chứa code hoặc điều kiện cần phê duyệt riêng theo miền, quét bí mật trước lưu và mặc định tắt embedding. Không chạy code kể cả khi phân tích. Chỉ suy ra reads/writes từ bằng chứng cú pháp tĩnh đủ rõ, kèm locator và phiên bản. Cờ action_update không chứng minh rule ghi một trường cụ thể.

**Quyền và phiên bản.** Dùng `approved_domain` khi chủ nguồn xác nhận tập con đồng nhất cho đúng nhóm, kèm ngày hết hạn, phiên bản và cơ chế thu hồi. Mọi lần đọc kiểm tra membership và quyền trường hiện tại. Nếu có ACL động không thể kiểm chứng thì loại khỏi pilot. `verify` kiểm tra lại nội dung qua tài khoản kỹ thuật, vẫn cần bằng chứng quyền người đọc độc lập. Không coi dữ liệu sys_security_acl là bản sao quyết định quyền. Mất trường đã duyệt phải chặn bản cũ liên quan ngay, vô hiệu dẫn xuất và yêu cầu đánh giá lại.

## 3. Probe và đọc một trang

Kiểm chứng tên bảng và danh sách trường bằng manifest quản trị đã duyệt, profile và probe hữu hạn trên hàng kiểm thử đã biết. Bảng trống hoặc một mẫu không đủ chứng minh toàn bộ quyền. Khi chưa đủ bằng chứng, ghi unknown và không cho chọn. Kiểm tra trường bị bỏ qua, kiểu dữ liệu, dấu thời gian, sort, bộ lọc, count, Link, khả năng đọc ID và giới hạn instance. Theo [Table API](https://www.servicenow.com/docs/r/api-reference/rest-apis/c_TableAPI.html), trường sai có thể bị bỏ qua, phần query không hợp lệ có thể bị bỏ qua và giới hạn trang áp dụng trước ACL. Không dựa vào HTTP 200 để công nhận một bộ lọc.

Ví dụ GET sau khi đã duyệt bốn trường. Dùng client mã hóa tham số đúng một lần. Xác minh tài khoản tích hợp và cách diễn giải mốc query cùng dùng UTC trước khi bật delta.

```http
GET /api/now/table/sys_db_object?sysparm_fields=sys_id%2Csys_updated_on%2Cname%2Clabel&sysparm_display_value=false&sysparm_exclude_reference_link=true&sysparm_limit=100&sysparm_offset=0&sysparm_query=sys_updated_on%3E%3D2026-12-18%2007%3A00%3A00%5Esys_updated_on%3C2026-12-18%2008%3A00%3A00%5EORDERBYsys_updated_on%5EORDERBYsys_id HTTP/1.1
Host: dev-example.service-now.com
Authorization: Bearer REDACTED
Accept: application/json
```

```json
{"result":[{"sys_id":"0123456789abcdef0123456789abcdef","sys_updated_on":"2026-12-18 07:59:10","name":"x_demo_case","label":"Case"}]}
```

- Xác minh `result` là mảng, từng sys_id là 32 chữ số hex, timestamp hợp lệ, thứ tự, giới hạn cửa sổ và predicate. Giữ phân biệt null, chuỗi rỗng và key vắng. Chỉ lấy `value` theo schema reference đã thử, không truy cập link. Loại toàn trang sai phạm vi trước staging. Không dùng trường thừa cho hash hay index.
- Khóa resource trong source và epoch là `(kind, external_id)` với `external_id = table + "/" + sys_id`. Event mang sys_id thô và partition riêng. Bản ví dụ cho alias x_demo_case và Case, locator `sys_db_object/0123456789abcdef0123456789abcdef#name`. Đổi tên vẫn giữ ID. Trường reference dùng ID hoặc alias đúng miền, không tự nối qua instance.
- Bằng chứng phiên bản gồm timestamp UTC, sys_mod_count nếu được chọn và digest biểu diễn chuẩn của trường được phép. Đổi hai lần trong một giây vẫn phải so digest. Không chọn bản thắng bằng thứ tự webhook. Khi trùng khóa khác digest trong cửa sổ, đọc lại ID tại nguồn. Nếu thay đổi đã vượt mốc, giữ việc bù và không tuyên bố ảnh chụp lịch sử.

## 4. Cửa sổ, ACL và đối soát

1. Tách trạng thái theo source, epoch, bảng và filter_version. Chốt mốc trên H theo [thuật toán đồng bộ](../../engineering/ingestion.md). Delta dùng `[committed_through − overlap, H)`, initial và full bỏ cận dưới. Sắp theo `ORDERBYsys_updated_on^ORDERBYsys_id`. Không dùng điều kiện active=true để bỏ qua bản vừa chuyển trạng thái. Cấu hình profile dịch filter_id đã duyệt sang predicate cố định, áp cùng predicate cho mọi trang.
2. Ưu tiên tiến theo khóa khi đã thử thứ tự và phép so sánh tại instance. Sau hàng cuối (t,k), đọc phần còn lại cùng giây `sys_updated_on=t^sys_id>k`, rồi phần `sys_updated_on>t^sys_updated_on<H`. Áp lại phạm vi, cận và sort ở cả hai truy vấn. Không ghép OR làm thoát predicate. Khi đổi truy vấn đặt offset về 0, không cộng offset cũ vào khóa mới.
3. Trong một truy vấn cố định có cửa sổ SQL bị ACL che, tiếp tục theo Link đã xác minh hoặc offset tăng bằng **limit đã yêu cầu**. Không lấy độ dài result làm bước. Không truy cập trực tiếp URL của Link. Chỉ lấy offset sau khi kiểm tra origin, path, bộ lọc, sort và chiều tiến. Ví dụ limit 100, các offset 0, 100, 200 lần lượt trả 76, 0, 12 hàng. Phải thử offset 200 nếu còn tín hiệu next. Giữ nhật ký từng khoảng kể cả khoảng rỗng.
4. Chỉ chấp nhận hết khi có bằng chứng phân trang đã kiểm thử cho chính profile và ACL, chẳng hạn thông tin trang cuối nhất quán với tổng cửa sổ đã kiểm chứng. X-Total-Count đơn lẻ, thiếu Link, count biến động, trang ngắn hoặc 404 không đủ. Không tin tổng sau lọc ACL để kết luận đã đi hết các offset trước lọc. Khi không chứng minh được, đặt partial, giữ mốc cũ. Đối chiếu lại bằng inventory có thứ tự sys_id và quét bù vì offset trên tập biến động có thể bỏ sót.
5. Mặc định `events=false`, `historicalRead=false`, `explicitDeletes=false`. Chỉ bật delta, inventory và verify sau probe và bộ thử tương ứng. Không giả định Table API cung cấp snapshot nhất quán hay nhật ký xóa. Kiểm kê cùng miền, quyền, selector và epoch, xác minh các ID nghi thiếu bằng GET giới hạn đúng trường, xử lý biến động và thay đổi ACL. Nếu không thể phân biệt mất quyền với xóa, chặn hiển thị, giữ trạng thái chưa xác định và yêu cầu chủ nguồn xác minh. Không tự tombstone sau N lần vắng.

## 5. Điều kiện đưa vào sử dụng

Chạy fixture và sau đó kiểm tra trong instance thử được ủy quyền. Dùng hai tenant, hai instance có sys_id trùng, hai OAuth client và một người đọc thiếu trường script. Kiểm tra một lần xin token mỗi khóa khi 20 GET đồng thời, 401 lặp dừng, 403 không retry, redirect bị chặn. Ghi lại phương thức và path đã lọc để chứng minh chỉ có POST token và GET metadata. Thử ACL che cả trang giữa, 101 hàng cùng giây với limit 100, thay đổi lúc chuyển trang, inactive, 404 và mất quyền trường. So tập ID, digest và sai lệch với full độc lập trên tập cố định. Không chấp nhận thiếu hàng im lặng, rò script vào FTS, log hoặc fact, cũng không chấp nhận tăng watermark khi thiếu chứng cứ.
