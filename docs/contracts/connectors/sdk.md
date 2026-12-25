# SDK connector v1 và hợp đồng công việc

[Hợp đồng job](../README.md) dùng để kiểm tra fixture và tương thích định dạng. [Dispatcher](../../../src/runtime/dispatch.ts) gọi probe, scan và inbox trực tiếp. Kiểm tra capability trong adapter trước khi áp dụng quy trình SDK dự kiến.

[Tiếp nhận](../../engineering/ingestion.md) · [Quản lý](management.md) · [ServiceNow](servicenow.md) · [JSON Schema cho job](../jobs.schema.json)

P1 định nghĩa kiểu, bộ kiểm tra dữ liệu khi chạy, registry và provider giả lập dùng trong test. P2 điều phối qua SDK. P3 đăng ký File và ServiceNow. Cài mới chỉ có mô tả khả năng, chưa có connection, source hay nội dung. Mọi ví dụ dùng ID rút gọn. SDK nội bộ dùng camelCase, JSON liên tiến trình và REST dùng snake_case. Bộ chuyển đổi tên trường phải tường minh, giữ nguyên khóa metadata của provider.

## 1. Ranh giới tin cậy

Core quyết định tenant, actor, quyền, miền tái sử dụng, ngân sách, đích mạng và phiên bản đăng ký. Nó cấp adapter một client HTTP giới hạn origin, đường dẫn, phương thức, thời hạn và tổng byte. Client lấy secret theo connection và tự thêm xác thực. Parser tệp chỉ được đọc stream đã cách ly. Adapter không nhận DB, quyền ký job, khóa kho đối tượng, biến môi trường khách hàng hoặc quyền tự publish. Chỉ cài module đã duyệt cùng bản build, không nạp mã từ URL người dùng.

```ts
type Id = string
type Mode = "initial" | "delta" | "full" | "reconcile"
type Capabilities = Readonly<{
  delta: boolean
  inventory: boolean
  explicitDeletes: boolean
  historicalRead: boolean
  events: boolean
  verify: boolean
  acl: "approved_domain" | "delegated" | "replicated" | "local"
}>
type Context = Readonly<{
  tenantId: Id, connectionId: Id, configVersion: string, accessDomainId: Id,
  deadlineMs: number, maxBytes: number, maxRows: number, signal: AbortSignal
}>
type Target = Context & Readonly<{
  sourceId: Id, epoch: string, partition: Id, fields: readonly string[],
  filterVersion: string, scopeDigest: string
}>
type Part = {
  partition: Id, fields: readonly string[], estimatedRows?: number,
  status: "available" | "blocked" | "unsupported" | "unknown"
}
type Key = { kind: string, externalId: string }
type Proof = { nativeVersion: string, observedAt: string, locator: string }
type Access = { policyRef: Id, version: string, validUntil: string }
type Decision = { key: Key } & (
  | { decision: "allow", access: Access, fields: readonly string[] }
  | { decision: "deny" | "unknown" }
)
type Row =
  | { op: "upsert", key: Key, proof: Proof, access: Access,
      fields: Record<string, unknown>, contentRef?: Id }
  | { op: "delete", key: Key, proof: Proof, deletionProof: Id }
  | { op: "unavailable", key: Key, reason: "acl" | "missing" | "unknown" }
type Fault = {
  code: "auth" | "forbidden" | "throttled" | "transient" | "bad_cursor"
    | "invalid_data" | "scope_changed" | "incomplete" | "budget",
  correlationId: Id, retryAfterMs?: number
}
type Checkpoint = { cursor: string, coveredThrough: string }
type WindowSpec = { lower?: string, upper: string, consistency: "snapshot" | "bounded" }
type Scan = { mode: Mode, window: WindowSpec, from?: Checkpoint, page?: string }
type Page = { rows: readonly Row[], scopeDigest: string } & (
  | { state: "more", nextPage: string }
  | { state: "complete", checkpoint: Checkpoint, completionProof: Id }
  | { state: "partial", faults: readonly Fault[], resumePage?: string }
)
type ChangeSignal = {
  eventId: Id, partition: Id, externalId: string,
  action: "create" | "update" | "delete" | "acl"
}
interface PullConnector {
  readonly provider: string
  readonly contractVersion: "1"
  readonly capabilities: Capabilities
  probe(c: Context): Promise<{ containerId: Id, scopeDigest: string }>
  discover(c: Context): AsyncIterable<Part>
  begin(t: Target, mode: Mode, from?: Checkpoint): Promise<WindowSpec>
  scan(t: Target, s: Scan): Promise<Page>
  authorize(t: Target, actorRef: Id, keys: readonly Key[]): Promise<readonly Decision[]>
  read?(t: Target, keys: readonly Key[], actorRef: Id, nativeRef?: string): Promise<readonly Row[]>
  decodeEvent?(c: Context, authenticatedBody: Uint8Array): Promise<ChangeSignal>
}
interface FileConnector {
  readonly provider: "file"
  readonly contractVersion: "1"
  parse(input: AsyncIterable<Uint8Array>, profile: Id,
        signal: AbortSignal): AsyncIterable<{
    sectionKey: string, locator: string, text: string, ordinal: number
  }>
}
```

**Ý nghĩa dữ liệu.** `deadlineMs` là thời hạn Unix mili giây. Mốc quan sát, hạn ACL và watermark dùng RFC 3339 UTC. `cursor` và `nextPage` là mã tra cứu phía server có TTL và ràng buộc phạm vi. `completionProof` trỏ tới nhật ký trang và bằng chứng kết thúc đã kiểm tra. `contentRef` chỉ trỏ đến blob cùng tenant và miền đã qua lọc. `deletionProof` được đối chiếu độc lập. `nativeVersion` dùng so sánh bằng trừ khi adapter chứng minh thứ tự. Không cấp quyền qua locator hay tên trường.

**Đường File.** Core tạo thư viện khi nhận upload đầu tiên, cấp profile theo loại thật và chuyển stream vào `parse`. Core tự cấp ID, ACL local, digest và manifest. Không tạo connection mạng, gọi discovery hay giả lập cửa sổ delta cho File. Hợp đồng `PullConnector` dành cho hệ thống bên ngoài.

## 2. Đăng ký và gọi adapter

1. Khóa registry bằng cặp `(provider, contractVersion)`. Từ chối trùng, major lạ, thiếu hàm bắt buộc hoặc khai báo ngoài schema đóng. Pin phiên bản implementation và phiên bản chuẩn hóa trong discovery, run và manifest. Thay đổi cách định danh buộc đối chiếu epoch.
2. Kiểm tra bảng khả năng khi khởi động. Sau probe, lấy giao khả năng của module, instance, partition và chính sách tenant. Xác minh lại khi tạo nguồn và khi chạy. API báo khả năng hiệu lực. Cờ trong request không thể mở rộng quyền.
3. Trước từng lời gọi, kiểm tra hủy, ngân sách còn lại, trạng thái và phiên bản cấu hình. Kiểm tra JSON nhận về theo schema của đúng partition. Từ chối field thừa, sai kiểu, key rỗng, locator vượt phạm vi, page lặp, hàng vượt trần, bằng chứng hết hạn hoặc digest lệch. Chuyển ngoại lệ thành `Fault` đã lọc. Không ghi body thô vào log.
4. Với `read` và `authorize`, yêu cầu đúng một kết quả cho từng key, từ chối bản trùng hoặc lạ. Thiếu kết quả xem như unknown, chặn đọc. `allow` chỉ áp dụng cho các trường được phép sau khi giao với quyền lake và quyền tại nguồn. Kiểm tra lại trước khi trả kết quả. `read` chỉ phục vụ mục tiêu đã xác minh, cấm ghi ngược.

| Khả năng hiệu lực | Điều kiện phải thử | Khi không đáp ứng |
|---|---|---|
| `delta` | Hai trang có khóa cùng timestamp, cập nhật giữa lượt, checkpoint hết hạn | Chỉ `full` được duyệt theo chi phí, từ chối delta |
| `inventory` | Chứng minh kết thúc theo phạm vi và loại trừ biến động khi so tập | Tắt reconcile theo inventory và mọi suy luận xóa từ vắng mặt |
| `explicitDeletes` | Nguồn có bằng chứng xóa có thể xác thực, đối chiếu phiên bản và epoch | Event delete chỉ yêu cầu đọc lại |
| `verify`, `historicalRead` | Có `read`, kiểm tra từng ID. Lịch sử phải khớp chính xác nativeRef | Từ chối yêu cầu tương ứng, không tự lấy latest |
| `events` | Có `decodeEvent`, key đã đăng ký và test replay thành công | Đóng endpoint nhận, duy trì polling |
| `acl` | Kiểm tra domain đã duyệt, ủy quyền từng actor hoặc replica ACL có hạn. `local` chỉ cho nguồn nội bộ | Không bật partition thiếu bằng chứng |

`complete` kết thúc một lần đọc. Core còn phải kiểm tra đủ trang, quyền, phạm vi và các bước quét bù trước khi chấp nhận checkpoint. Nếu inventory chỉ so khóa, mốc đó ghi vào tiến độ đối soát riêng. Xem [quy tắc publication](../../engineering/ingestion.md).

## 3. Thông điệp công việc

[Schema v1](../jobs.schema.json) dùng JSON Schema Draft 2020-12 với `unevaluatedProperties`. Bật hỗ trợ draft này ở producer và consumer. Dùng chuỗi thập phân cho các bộ đếm 64 bit, kiểm tra thêm giới hạn bigint có dấu khi ép kiểu. ID trên dây là chuỗi opaque, bản ghi thật dùng khóa DB theo [mô hình dữ liệu](../../engineering/data-model.md). Ví dụ hợp lệ về cấu trúc, digest được minh họa bằng chuỗi giả.

```json
{
  "schema_version":"1",
  "job_id":"job_2",
  "tenant_id":"t_1",
  "operation_id":"op_2",
  "job_kind":"sync",
  "dedupe_key":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  "payload":{
    "source_id":"src_dev","epoch":"1","connection_id":"cn_dev","config_version":"1",
    "run_id":"run_1","partition":"sys_db_object","filter_version":"1","requested_seq":"1","mode":"initial"
  }
}
```

| job_kind | Dữ liệu đặc thù và hành vi | Thành phần nhận diện công việc logic |
|---|---|---|
| `discover` | Chỉ connection, config và discovery. Chưa có source | connection_id, config_version, discovery_id |
| `sync` | Một partition của run. Đọc cửa sổ và checkpoint từ DB | S, connection_id, config_version, partition, filter_version, run_id, requested_seq, mode |
| `refresh` | Cùng định tuyến với sync, thay mode bằng 1–100 resource_ids duy nhất, thuộc cùng partition | Như sync, thay mode bằng danh sách ID đã sắp xếp |
| `ingest_document` | Khóa upload tới generation và checksum. expected_version null chỉ dùng khi tạo mới | S, document_id, upload_id, expected_version |
| `enrich` | Manifest đã công bố và profile bất biến, chạy sau publication | S, published_revision, manifest_id, profile_id |

S là tenant, source và epoch. Tạo `dedupe_key` bằng SHA-256 hex chữ thường của mảng JSON chuẩn hóa UTF-8 gồm schema_version, tenant_id, job_kind và các giá trị nhận diện theo thứ tự trong bảng, bỏ tenant lặp trong S. Mỗi thành phần là chuỗi, null hoặc mảng ID. Không ghép chuỗi thiếu dấu phân tách. Retry giữ nguyên job_id và khóa. Run mới có run_id mới. Gộp yêu cầu tương đương **trước** khi phát job, giữ liên kết từ mọi operation tới run chung.

Outbox chỉ nhận envelope từ server. Consumer so tenant và operation với hàng DB, kiểm tra toàn bộ FK, nguồn cấp quyền khởi tạo, revision nền, hạn mức và digest trước I/O. Worker lấy lease, attempts và cursor từ DB. Không tin tenant vì payload tự khai. Không đưa token, URL, đoạn văn, script, bản ghi nguồn hay quyền vào thông điệp. Phiên bản chưa hỗ trợ vào hàng chờ điều tra trước khi gọi adapter. Khi đổi major, triển khai consumer đọc cả hai trước producer và rút phiên bản cũ sau khi queue đã cạn.

## 4. Bộ thử tương thích

- Tạo fixture độc lập cho từng loại job. Validate cả năm mẫu, đổi `job_kind` nhưng giữ payload, thêm `secret`, bỏ partition, dùng epoch số, mode lạ, ID lặp và version 2. Các mẫu sửa phải bị từ chối. Tráo tenant có thể qua schema nhưng phải bị DB chặn trước I/O.
- Dùng đồng hồ và transport giả để buộc timeout, hủy giữa stream, ACL hết hạn, thiếu ID, đổi scope và lặp page. Kiểm tra worker dừng đúng trần và giữ checkpoint cũ. Cờ verify thiếu hàm read phải làm registry từ chối module.
- So sánh trạng thái và bằng chứng sau chuỗi initial → delta → refresh → reconcile với full độc lập trên cùng tập bất biến. Phát lại từng trang, từng job và từng event hai lần. Kỳ vọng không tăng revision, bút toán hay liên kết lần hai.
- Chạy cùng contract suite cho mọi provider mới với test riêng cho capability đã khai báo. Chưa đạt thì giữ tắt trong registry production. Git và wiki là phần mở rộng tương lai.

## Chính sách field của core

[Phạm vi P1.5](../../archive/phases/P1.5.md) dùng thuộc tính storage trong Field của profile nội bộ. Adapter không gửi chính sách trong Row. Mặc định auto theo số byte UTF-8 sau chuẩn hóa, tối đa 4096 byte hoặc maxInlineBytes nhỏ hơn. inline từ chối khi vượt ngưỡng. object lưu chuỗi ngoài DB. reference chỉ nhận ID tham chiếu đã kiểm chứng, không tự tải. exclude phải loại khỏi yêu cầu nguồn và từ chối hàng nếu vẫn nhận được. Alias phải nằm trong DB. Khi thay đổi profile lưu trữ, mở epoch mới.
