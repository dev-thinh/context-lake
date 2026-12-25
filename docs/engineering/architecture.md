# Kiến trúc hệ thống

[Đọc graph chung](security.md#đọc-chung-trong-tenant) được bật theo giao dịch ở API, kể cả lần kiểm tra lại snapshot. Worker giữ chính sách xử lý riêng.

## Phạm vi hiện tại

[Sổ tay bàn giao](README.md) mô tả các tiến trình và module đang chạy. Bản cá nhân ghép API và Worker trong cùng tiến trình, dùng PostgreSQL và kho file riêng. Native chạy trên Linux, Docker dùng volume. Bản offline chạy trong trình duyệt. LLM cục bộ là tùy chọn. Khi chạy API và Worker riêng cần kiểm tra đường truy cập kho chung và quyền DB.

Các phần sau là kiến trúc đích. Mã phân tích graph và chọn phạm vi ITSM còn phụ thuộc ServiceNow. [Hiệu lực tài liệu](../../src/documents/validity.ts) và [hỏi đáp](../../src/http/localAnswer.ts) có quy ước ngày theo Asia/Ho_Chi_Minh. Kiểm tra các giả định này khi mở rộng connector hoặc ngôn ngữ.

[Chỉ mục](../README.md) · [Đặc tả](../archive/specification.md) · [Quyết định sau rà soát](../archive/review.md)

## 1. Ranh giới và nguồn sự thật

Một dịch vụ đa tenant cung cấp cùng một cách đọc cho trình duyệt và agent. Dữ liệu có thể đến từ tài liệu cá nhân, gói tri thức hệ thống, thư viện nhóm hoặc hệ thống ngoài. Người dùng được phép ghép nhiều nguồn trong cùng một request.

| Khái niệm | Trách nhiệm và vòng đời |
|---|---|
| Tenant | Ranh giới dữ liệu, hợp đồng và chi phí. Một danh tính có thể vào nhiều tenant qua membership riêng |
| Workspace | Phạm vi cộng tác. Gắn nhiều nguồn qua grant, không sao chép nguồn |
| Provider / connector | Provider mô tả hệ thống gốc. Connector hiện thực khả năng đọc, nhận thay đổi và kiểm tra quyền |
| Connection | Thông tin xác thực gián tiếp qua secret reference. Thay token không tự tạo nguồn mới |
| Source | Tập dữ liệu có định danh, miền quyền, lịch, epoch và thứ tự xuất bản riêng. Có thể hoàn toàn nội bộ |
| Resource / version | Đối tượng bền vững và trạng thái tại một phiên bản cụ thể. Cạnh có provenance riêng |
| Collection | Danh sách tham chiếu có thể chứa nhiều nguồn. Việc thêm một mục không cấp quyền đọc mục đó |
| Snapshot | Danh sách phiên bản đã chốt cho lần duyệt, gắn người dùng, phân quyền và cấu hình truy vấn |
| Personal | Lớp ghi chú, liên kết, bookmark, tùy chọn và file riêng. Chỉ hiển thị trong phạm vi được phép |

Nguồn ngoài quyết định trạng thái thực tế tại nguồn. Lake giữ bản quan sát có phiên bản. Với file nội bộ, manifest đã xuất bản trong lake là bản chuẩn. Catalog chung chỉ được phát hành từ kênh đã duyệt, có phiên bản và quyền sử dụng. Hệ thống sinh vector, tóm tắt và cạnh tương đồng từ các bản này, có thể hủy và dựng lại.

## 2. Sơ đồ thành phần

```mermaid
flowchart TB
  Web[Graph Explorer] --> REST[REST v1]
  Agent[IDE và agent] --> MCP[MCP chỉ đọc]
  MCP --> Guard[Xác thực và kiểm tra quyền]
  REST --> Guard
  Guard --> Resolve[Chốt snapshot]
  Resolve --> Read[Tìm kiếm và duyệt graph]
  Guard --> Admin[Quản lý source, tài liệu và cá nhân]
  Admin --> Budget[Giữ ngân sách]
  Budget --> Intake[Tiếp nhận và cách ly]
  Intake --> Objects[(Kho object riêng)]
  Intake --> Jobs[(Inbox và job PostgreSQL)]
  External[ServiceNow và các provider mở rộng] --> Events[Xác minh event]
  Events --> Jobs
  Timer[Lịch và đối soát] --> Jobs
  Jobs --> Pull[Worker đồng bộ]
  Pull --> External
  Pull --> Parse[Parser và chuẩn hóa]
  Objects --> Parse
  Parse --> Publish[Xuất bản nguyên tử]
  Publish --> DB[(PostgreSQL, FTS, RLS, pgvector)]
  Read --> DB
  Resolve --> DB
  DB --> Outbox[Outbox]
  Outbox --> Enrich[Worker làm giàu]
  Enrich --> DB
  Outbox --> Notify[Thông báo phiên bản và quyền]
  Notify --> Web
```

Các hình trụ PostgreSQL trong sơ đồ là các nhóm bảng cùng một database ở pilot. Worker và API dùng tài khoản khác nhau. Module tiếp nhận file chỉ có quyền ghi vào khu cách ly. Worker parser đọc object theo job, không giữ credential nguồn. Chỉ connector được cấp quyền truy cập endpoint đã đăng ký. Mọi kết quả model đi qua kiểm tra version trước khi liên kết với resource.

### 2.1. Quản lý connector

```mermaid
flowchart LR
  A[Chủ nguồn] --> C[Connection Manager]
  C --> R[Registry và SDK]
  R --> D[Discovery giới hạn]
  D --> M[Manifest và dự toán]
  M --> Q{Phạm vi đã duyệt?}
  Q -->|Chưa| A
  Q -->|Đã duyệt| S[Source và kế hoạch sync]
  S --> W[Scheduler và worker]
  W --> P[Adapter chỉ đọc]
  P --> X[Delta và bằng chứng]
  X --> L[Publish trong lake]
  V[Kho secret] --> P
```

Registry chỉ nạp adapter đã build và phê duyệt. Discovery xác định khả năng theo credential hiện tại, không ghi node nghiệp vụ. Source gắn danh tính dữ liệu và miền quyền. Lịch, sự kiện, refresh theo ID và đối soát đi qua cùng bộ điều phối. File nội bộ bỏ qua bước xác thực bên thứ ba nhưng áp dụng cùng kiểm soát quyền, quota và publication. [Vòng đời kết nối](../contracts/connectors/management.md) quy định xử lý khi cấu hình thay đổi.

## 3. Cấu trúc triển khai

Dùng TypeScript dạng modular monolith. Build và kiểm thử cùng một bộ contract, chạy thành các tiến trình độc lập để cô lập tải. Tên thư mục là đích triển khai trong [kế hoạch](../archive/phases/README.md).

| Thành phần | Sở hữu | Giới hạn |
|---|---|---|
| API, REST và MCP | Xác thực, session, validation, đọc snapshot và nhận lệnh | Không parse file nặng hay gọi embedding đồng bộ để publish |
| Dịch vụ quyền và context | Membership, grant, policy, snapshot, kiểm tra quyền gốc | Không tin danh sách scope do client tự khai |
| Scheduler và sync worker | Cửa sổ delta, lease, checkpoint, retry, reconciliation | Tách theo source và phân đoạn, giới hạn theo endpoint |
| Parser và publish | Chuẩn hóa, FTS, alias, cạnh xác định, chuyển trạng thái và outbox | Ghi có điều kiện theo epoch và phiên bản của lease |
| Enrichment | Chia lô, vector, liên kết suy luận, công cụ đo chất lượng | Ngân sách riêng, có thể ngừng mà giữ luồng đọc cốt lõi |
| Graph Explorer | Phiên đọc, thao tác, hiển thị bằng chứng, lớp riêng | Không tự áp quyền trên dữ liệu thô đã tải xuống |
| PostgreSQL và object store | RLS, manifest, version, index, job, reservation, audit và file | Không cấp truy cập DB hoặc bucket trực tiếp cho client |

**Triển khai ban đầu.** Tối thiểu một API, một scheduler có khóa điều phối, các worker tách pool đồng bộ và parse/enrichment, một primary và một kho object. Xác thực qua nhà cung cấp danh tính, secret qua kho bí mật, log và chỉ số qua kênh quan sát tách biệt. Truy vấn cần bản hiện hành đi qua primary. Nếu thêm replica, phải kiểm tra replica đã bắt kịp mốc yêu cầu và vẫn kiểm tra quyền hiện hành trên đường nhất quán.

## 4. Luồng thay đổi có thể phát lại

```mermaid
sequenceDiagram
  participant A as Người A hoặc pipeline
  participant O as Nguồn gốc
  participant W as Worker
  participant D as PostgreSQL
  participant B as Người B
  A->>O: Sửa tài nguyên
  O-->>W: Event đã xác minh hoặc delta theo lịch
  W->>D: Ghi inbox và nhận lease
  W->>O: Đọc lại bản gốc và phạm vi quyền
  W->>D: Ghi staging, kiểm tra epoch và lease
  W->>D: Commit version, FTS, cạnh, cursor hợp lệ, outbox và revision
  D-->>A: Operation đã publish nếu tích hợp pipeline
  B->>D: API kiểm tra quyền và resolve snapshot mới
  D-->>B: Bằng chứng mới, trạng thái enrichment riêng
  W->>D: Ghi vector nếu input vẫn hợp lệ
```

API đại diện người dùng ở các mũi tên tới database. Không có giao dịch phân tán giữa các nguồn ngoài, object store và lake. Khi thay đổi liên quan nhiều nguồn, mỗi nguồn tiến độc lập. Pipeline cần phát hành đồng bộ phải tạo release manifest chỉ sau khi xác minh mọi mốc.

**Thất bại ở ranh giới commit.** Ghi file trong vùng tạm trước commit, xác minh checksum, rồi tham chiếu object bất biến. Crash trước commit để lại object mồ côi do tác vụ dọn dẹp xử lý sau khoảng an toàn. Crash sau commit được phục hồi qua outbox. Mọi consumer chống lặp theo ID công việc. Chỉ trả xác nhận publish sau commit bền vững. Trường hợp callback thất lạc được đối soát theo operation ID.

## 5. Đọc, ghim và thu hồi

1. Xác thực actor và xác định tenant từ phiên. Giới hạn nguồn bằng workspace, grant, collection, chính sách và quyền nguồn.
2. Chốt source, epoch, published_revision, enrichment_revision, cấu hình xếp hạng và phiên bản quyền. Gắn snapshot_id với actor và hạn dùng. Source cá nhân hợp lệ hoạt động độc lập.
3. Tìm kiếm, inspect hay graph chỉ đọc version hợp lệ trong snapshot. Mọi đường đi phải được phép trên node, cạnh và bằng chứng cần thiết. Thu hồi quyền có hiệu lực kể cả khi ghim dữ liệu.
4. Trước khi trả kết quả hoặc gửi batch stream mới, kiểm tra rào chắn quyền. Nếu quyền đổi thì hủy kết quả cũ, yêu cầu resolve lại. Không che lỗi bằng cách âm thầm chuyển sang nguồn khác.
5. Gửi metadata về coverage, trạng thái làm giàu, giới hạn bị chạm và nguồn của từng kết quả. Không đưa số lượng tài nguyên người dùng không có quyền biết.

## 6. Các quyết định kiến trúc

| Mã | Quyết định | Đánh đổi và điều kiện xem lại |
|---|---|---|
| ADR-01 | Một PostgreSQL cho metadata, index, graph và queue | Giao dịch đơn giản. Xem lại khi đo được tranh chấp I/O hoặc graph nhiều bước vượt SLO dù đã giới hạn và tối ưu |
| ADR-02 | Bản ghi quan hệ có cấu trúc và cạnh có hướng | Truy vấn được bằng SQL và truy vết tốt. Cần index hai chiều, giới hạn fan-out, theo dõi truy vấn đệ quy |
| ADR-03 | Publish trước enrichment | Trả dữ liệu sớm. Cần FTS dự phòng và cờ semantic chưa sẵn sàng |
| ADR-04 | Một nguồn có thể gắn nhiều workspace | Giảm nhập trùng. Thêm chi phí quản lý grant và kiểm thử quyền. Tách miền nếu không chứng minh được quyền tương ứng |
| ADR-05 | Snapshot đa nguồn có thời hạn | Duyệt nhất quán trong một phiên. Phải giữ version theo chính sách, giải phóng khi hết hạn, hỗ trợ cảnh báo có bản mới |
| ADR-06 | Đính kèm ghi chú và liên kết cá nhân bằng tham chiếu | Nhẹ và không làm thay đổi nội dung chuẩn. Cần xử lý tham chiếu mất quyền và bản bị xóa |
| ADR-07 | Chỉ dùng tín hiệu có bằng chứng cho impact bắt buộc | Có thể bỏ sót một số liên hệ suy đoán. Hiển thị các gợi ý tách riêng, đo recall trước khi thay đổi |
| ADR-08 | Quyền và quota kiểm tra cả trước enqueue lẫn trước chạy | Phát sinh thêm truy vấn. Ngăn job cũ làm lộ dữ liệu hoặc tiêu ngân sách sau thu hồi |

## 7. Nguồn ngoài đầu tiên và hướng mở rộng

Với ServiceNow, một source có thể là tập metadata được phép của một môi trường. Bảng là phân đoạn có cursor riêng, record là resource. Khi A apply qua pipeline, ghi operation, đọc lại đối tượng thật và chỉ thông báo published sau khi cập nhật lake. Khi A sửa trực tiếp, event hoặc polling phát hiện thay đổi muộn hơn. Muốn B xác minh tức thời cần đọc đích danh tại nguồn. Khi promote, kiểm chứng lại môi trường đích. Với hệ thống ticket, áp dụng cùng nguyên tắc ở cấp project, issue và comment có quyền hẹp hơn.

Xem [mô hình dữ liệu](data-model.md), [hợp đồng nhập](ingestion.md), [truy vấn](retrieval.md) và [runbook](operations.md) để triển khai từng ranh giới.

## Lưu trữ trước P2

Core định tuyến field sau chuẩn hóa. Kho cục bộ cung cấp thao tác ghi bất biến và đọc có kiểm tra digest. PostgreSQL quyết định quyền và tính hiển thị. Xem [phạm vi P1.5](../archive/phases/P1.5.md).
