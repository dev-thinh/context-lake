# Dùng Graph đã lưu trong GitHub Copilot

Trên devbox Linux, dùng [hướng dẫn Native](native.md).

## Mở trên máy cá nhân

1. Mở thư mục gốc `context-lake` trong VS Code. Dùng `docker ps` để kiểm tra `lake-personal-app-1`. Chỉ chạy `pnpm local` nếu ứng dụng đang tắt. Khi cần đăng nhập lại, dùng `pnpm local:login` và giữ kín liên kết.
2. Chọn nguồn ServiceNow đã xuất bản trong workspace chung. Kiểm tra kết nối nếu nguồn bị chặn. Sau migration 090, đọc graph chung không yêu cầu xác minh PDI cá nhân.
3. Mở **MCP: List Servers** trong Command Palette. Kiểm tra lệnh trong [cấu hình workspace](../../.mcp.json) trước khi cho phép chạy `context-lake`. Trong Copilot Chat, chọn chế độ Agent và kiểm tra danh sách công cụ. Xem [hướng dẫn cấu hình MCP của VS Code](https://code.visualstudio.com/docs/agents/reference/mcp-configuration) nếu máy không nhận tệp.
4. Thử câu hỏi sau trong Copilot Chat.

> Dùng context-lake gọi lake_catalog rồi lake_open. Đổi Assignment Group trên Incident có ảnh hưởng Assigned To không? Gọi lake_analyze_impact một lần cho cả hai trường. Kiểm tra điều kiện, trạng thái, cấu hình gán và script. Chỉ dùng lake_inspect để bổ sung bằng chứng còn thiếu. Dẫn tên rule, locator và revision.

[Chỉ dẫn cho Copilot](../../.github/copilot-instructions.md) áp dụng trong workspace này. Cấu hình dùng Docker cục bộ, không dành cho tác nhân chạy trên GitHub Cloud.

## Dữ liệu và phiên đọc

Khi xuất bản, PostgreSQL lưu phiên bản, tham chiếu, thuật ngữ và cạnh trong `graph_versions`, `graph_refs`, `graph_terms` và `local_edges`. Hệ thống dựng phần Graph được phép xem theo phạm vi truy vấn. Với cấu hình cá nhân mặc định, volume `lake-personal_database` giữ dữ liệu qua các lần dừng bằng `pnpm local:stop`. Giữ cả volume cơ sở dữ liệu và volume chứa tệp khi bảo trì. Không xóa volume hoặc đưa bản sao dữ liệu vào Git.

`lake_open` lấy bản đã xuất bản gần nhất từ bộ nhớ cục bộ. Mỗi snapshot chỉ dùng trong tiến trình MCP đã mở nó và có hạn 15 phút. Hết hạn hoặc đổi phiên thì mở lại và đọc lại các kết quả liên quan trên cùng revision. Hết hạn snapshot không xóa Graph. Xem [chính sách đọc chung](../engineering/security.md#đọc-chung-trong-tenant).

| Công cụ | Công dụng |
| --- | --- |
| `lake_catalog` | Xem nguồn ServiceNow có quyền đọc, workspace, revision và độ phủ |
| `lake_open` | Chọn một nguồn và nhận `snapshot_id` cho các bước sau |
| `lake_overview` | Xem tổng quan số nút và quan hệ |
| `lake_search` | Tìm nút theo tên và loại, ưu tiên `metadata_only` |
| `lake_rules` | Xem Business Rule quanh một bảng, gồm quy tắc kế thừa và tham chiếu |
| `lake_field_impact` | Tìm trường kể cả trường kế thừa và các quy tắc đọc hoặc ghi |
| `lake_analyze_impact` | Gộp nhiều trường, quan hệ, bằng chứng và các cặp rule cần kiểm tra trong một kết quả |
| `lake_expand` | Theo cạnh vào hoặc ra, đọc tiếp với con trỏ khi có |
| `lake_path` | Tìm đường đi có giới hạn giữa hai nút |
| `lake_impact` | Xem phụ thuộc và lý do dừng |
| `lake_inspect` | Kiểm tra bằng chứng của nút hoặc cạnh |

## Gọi ít bước và xử lý thiếu bằng chứng

1. Với một nguồn duy nhất, gọi lake_open trực tiếp. Nếu có nhiều nguồn hoặc workspace, dùng lake_catalog để chọn. Khi biết bảng và trường, dùng lake_analyze_impact trước. Khi chỉ biết tên, dùng lake_search với query và metadata_only=true. MCP suy ra ranked nếu bỏ mode và có query.
2. Chỉ gọi lake_inspect cho bằng chứng còn thiếu. Lấy resource_ids từ items[].id hoặc objects[].id, cũng nhận sys_id duy nhất. Với cạnh, dùng edge_ids và endpoints theo thứ tự from_id, to_id. Copilot tự nhớ tối đa 512 cặp đầu mút mỗi snapshot từ kết quả đồ thị trước đó để tra một cạnh. Nội dung được đọc mới mỗi lần.
3. MCP mặc định dùng 6.000 token cho inspect, giới hạn 8.000. Trình xử lý chấp nhận ID đơn dạng chuỗi, bỏ ID trùng và giới hạn max_tokens vượt trần công cụ. Nên gửi mảng theo schema, mỗi lần vài ID. Giá trị mặc định allow_partial=true giữ lại kết quả khi có ID không khớp. Chọn false nếu cần kiểm tra toàn bộ ID cùng lúc.
4. Khi có UNRESOLVED_IDS, tìm lại ID trong đúng snapshot. Khi có token_limit, giảm số ID hoặc tăng max_tokens trong giới hạn. Khi gặp visit_limit, lấy cặp đầu mút từ lake_expand. Kết quả rỗng hoặc thiếu bằng chứng chưa đủ để kết luận không có quan hệ.

## Giới hạn và xử lý lỗi

- `CHECK_SOURCE_AND_PDI_ACCESS` yêu cầu kiểm tra trạng thái nguồn và kết nối. Coverage complete chỉ mô tả độ phủ của bản đã lưu.
- Với `SELECT_SOURCE_AND_WORKSPACE`, chọn đúng `workspace_id` và `source_id` từ danh mục. Nếu gặp `SOURCE_NOT_FOUND`, kiểm tra quyền đọc và nguồn đã chọn.
- Với `SNAPSHOT_EXPIRED`, gọi lại `lake_open`. Với `TABLE_UNRESOLVED` hoặc `FIELD_UNRESOLVED`, kiểm tra tên kỹ thuật, bảng cha và phạm vi đồng bộ trước khi kết luận.
- MCP chạy qua `docker exec -i lake-personal-app-1 node scripts/copilot-mcp.ts`, dùng danh tính chủ ứng dụng cá nhân trong container. Cấu hình không chứa khóa đăng nhập. Chỉ bật trên máy cá nhân và workspace đáng tin cậy.
- 11 công cụ trên chỉ đọc một nguồn ServiceNow mỗi snapshot và loại dữ liệu cá nhân như Markdown. Kết quả gồm cả đoạn script có thể được gửi tới mô hình Copilot. Chỉ dùng với dữ liệu được phép chia sẻ, duyệt từng yêu cầu và kiểm tra cả quyền của các công cụ khác trong IDE.

## Phân tích nhiều trường và đo chi phí

Sau khi cập nhật mã, khởi động lại riêng MCP `context-lake` trong VS Code để nhận danh sách công cụ mới. Dùng `snapshot_id` vừa lấy từ `lake_open`. Ví dụ tham số của `lake_analyze_impact` dưới đây dùng mã phiên minh họa.

```json
{"snapshot_id":"example","table":"incident","fields":["assignment_group","assigned_to"],"operation":"update","depth":3}
```

- Bỏ `fields` để xem tổng quan hoặc gửi tối đa 16 trường. `direction` nhận `in` để lần nguồn ghi, `out` để lần nơi sử dụng, mặc định `both`. Hai rule cùng đọc một trường là hai nhánh độc lập. `counts.matched` đếm Business Rule trực tiếp liên quan trong tập áp dụng. `counts.by_kind` thống kê mọi đối tượng đã duyệt.
- Đọc `lineage`, `fields`, `objects[].values`, `links`, `effects`, `evidence[].locator`. Chọn `detail` là `summary`, `evidence` hoặc `audit`. Audit đưa ra ứng viên để kiểm tra, chưa xác nhận quan hệ. `partial` và `reasons` nêu giới hạn. Nguồn hoàn tất đồng bộ vẫn có thể thiếu Data Lookup hoặc cơ chế ngoài phạm vi.
- Thử `"scenarios":[{"current":{"priority":"1"},"previous":{"priority":"3"}}]`. `operation_enabled` và bộ lọc tĩnh chỉ loại trừ một số khả năng. Giá trị null nghĩa là chưa rõ. Hệ thống không thực thi script. `pairs` chỉ xét trong trang trả về, tối đa 20 cặp. Khi so sánh, mở thêm snapshot cùng nguồn với `epoch`, `published_revision` rồi truyền ID cũ qua `compare_snapshot_id`.
- Mỗi trang tối đa 40 đối tượng, mặc định 7.600 token E5. Truyền `next_offset` thành `offset` với cùng tham số. Khi cần, dùng `lake_inspect` để lấy thêm bằng chứng. Trong cùng hội thoại có thể bật `reuse_evidence:true` để bỏ bằng chứng đã nhận giống hệt ở cùng snapshot. MCP vẫn đọc lại từ backend và chỉ giữ dấu vân tay trong bộ nhớ.
- Đặt biến môi trường `LAKE_BENCHMARK_FIELDS=priority,impact,urgency` để đổi bộ trường. Mặc định dùng assignment_group và assigned_to.

[Benchmark](../../scripts/benchmark-graph.ts) lấy lệnh khởi động từ [.mcp.json](../../.mcp.json) của repo, mặc định Docker. Cấu hình MCP của VS Code trên SSH không tự thay thế lệnh này. Chạy `node scripts/benchmark-graph.ts` từ thư mục gốc khi có một nguồn được phép đọc. Có thể truyền tiếp ID nguồn và danh sách sys_id chuẩn cách nhau bằng khoảng trắng. Chương trình gọi MCP thật qua stdio, kiểm tra tập sys_id không trùng và trả mã lỗi nếu khác bộ chuẩn đã cung cấp. Kết quả chỉ ghi số liệu. Nếu phiên chưa có quyền, hãy xác minh lại trong ứng dụng.

Phân biệt `tool_calls` của kịch bản với `first_page.elapsed_ms` đo thời gian phân tích trang đầu. `text_e5_tokens` đo phần văn bản kết quả MCP bằng tokenizer E5 cục bộ. Đối chiếu số token tính phí, thời gian tạo câu trả lời và số lượt thật trong Copilot riêng. Khi chạy A/B, giữ cùng bản PDI, quyền, model, câu hỏi và phiên chat mới. Không dùng chính kết quả Graph để làm tập chuẩn.
