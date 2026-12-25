import { el, box, btn, input, field, select } from './ui.js'

const verbs = {
  reads: 'Đọc',
  writes: 'Ghi',
  controls: 'Điều khiển',
  governs: 'Phân quyền',
  overrides: 'Ghi đè',
  targets: 'Áp dụng',
  has_choice: 'Lựa chọn',
}
const labels = {
  business_rule: 'Business Rule',
  ui_policy: 'UI Policy',
  ui_policy_action: 'UI Policy Action',
  script_include: 'Script Include',
  client_script: 'Client Script',
  data_policy: 'Data Policy',
  data_policy_action: 'Data Policy Action',
  choice: 'Lựa chọn',
  notification: 'Thông báo',
  event: 'Sự kiện',
  script_action: 'Script Action',
  escalation_rule: 'Escalation Rule',
  view_rule: 'View Rule',
  scheduled_job: 'Scheduled Job',
  acl: 'ACL',
  ui_action: 'UI Action',
  assignment_rule: 'Assignment Rule',
  dictionary_override: 'Ghi đè từ điển',
}
const reasons = {
  shared_write: 'Cùng ghi một trường',
  same_phase_order: 'Trùng pha và thứ tự',
  disjoint: 'Điều kiện lọc loại trừ nhau',
  compatible: 'Bộ lọc có thể cùng thỏa',
  unknown: 'Chưa đủ điều kiện để kết luận',
}
const phase = ['before_display', 'before', 'after', 'async']
export async function impactPanel(host, { key, table, alive, post, openNode, ctx }) {
  const source_id = table.source_id
  const pin = ctx.snapshot.sources.find((s) => s.source_id === source_id)
  const bar = box('focus-bar'),
    summary = box('focus-summary'),
    list = box('focus-list')
  list.setAttribute('aria-live', 'polite')
  host.replaceChildren(bar, summary, list)
  const picked = new Set()
  const operation = select(
    [
      ['update', 'Cập nhật'],
      ['insert', 'Tạo mới'],
      ['delete', 'Xóa'],
      ['query', 'Truy vấn'],
    ],
    'update',
    'Thao tác',
  )
  const previous = input('Giá trị trước'),
    current = input('Giá trị sau')
  const rev = input('Số phiên bản')
  let serial = 0
  const object = (o) => btn(o.name || o.kind, 'arrow-up-right', () => openNode({ ...o, source_id }), 'bare')
  const message = (text) => el('p', 'muted', text)
  const row = (...parts) => box('focus-row', ...parts)
  const selector = box('focus-choices')
  function draw(data) {
    const names = new Map(data.objects.map((o) => [o.id, o]))
    const show = (id) =>
      names.has(id)
        ? object(names.get(id))
        : btn(id.slice(0, 8) + '…', 'arrow-up-right', () => openNode({ id, source_id }), 'bare')
    const rows = [...data.objects]
    if (key === 'order') {
      const rank = (o) => {
        const index = phase.indexOf(o.values.when)
        return index < 0 ? phase.length : index
      }
      rows.sort(
        (a, b) =>
          rank(a) - rank(b) || Number(a.values.order ?? Infinity) - Number(b.values.order ?? Infinity),
      )
      list.append(message('Sắp theo pha và Order. Các rule trùng Order chưa có thứ tự xác định.'))
    }
    if (key === 'fields' && !picked.size) {
      list.append(
        message(
          'Chọn trường bên trên để theo dõi đối tượng đọc, ghi hoặc điều khiển trường. Có thể chọn nhiều trường.',
        ),
      )
      return
    }
    if (key === 'quality') {
      list.append(
        message(
          'Kiểm tra tĩnh trên dữ liệu được phép đọc. Các ứng viên thiếu cạnh cần đối chiếu với mã gốc.',
        ),
      )
      for (const g of data.audit)
        list.append(row(show(g.id), el('b', '', g.reason), el('code', '', g.locator)))
      if (!data.audit.length) list.append(message('Không phát hiện vấn đề trong phần đã kiểm tra.'))
    } else if (key === 'diff') {
      const c = data.changes
      if (!c) return
      list.append(
        el('h3', '', 'Bản ' + c.from + ' → ' + c.to),
        message(
          c.changed +
            ' đối tượng đổi phiên bản · ' +
            c.became_visible +
            ' mới hiển thị · ' +
            c.no_longer_visible +
            ' không còn hiển thị',
        ),
        message(c.added_edges + ' quan hệ mới · ' + c.removed_edges + ' quan hệ không còn thấy'),
        message(c.examples.join(' · ')),
      )
      for (const change of c.details ?? [])
        for (const field of change.fields) {
          list.append(
            row(
              el('b', '', change.name),
              el('span', '', field.key),
              el(
                'span',
                '',
                field.changed ? 'Đã thay đổi' : (field.before ?? '—') + ' → ' + (field.after ?? '—'),
              ),
            ),
          )
        }
      for (const [sign, edges] of [
        ['+', c.added],
        ['−', c.removed],
      ])
        for (const edge of edges) {
          const [a, r, b] = edge.split('|')
          list.append(
            row(
              el('b', '', sign + ' ' + r),
              el('span', '', names.get(a)?.name ?? a),
              el('span', '', names.get(b)?.name ?? b),
            ),
          )
        }
      list.append(message('Thay đổi quyền đọc cũng có thể làm đối tượng biến mất.'))
    } else if (key === 'conflicts') {
      for (const pair of data.pairs)
        list.append(
          row(
            show(pair.a),
            show(pair.b),
            box('', el('b', '', reasons[pair.reason]), message(reasons[pair.conditions])),
          ),
        )
      for (const c of data.cycles)
        list.append(
          row(
            el('b', '', 'Vòng phụ thuộc tiềm năng'),
            ...(c.ids ?? []).map(show),
            el('span', '', c.members.join(' · ')),
            message('Chưa chứng minh đệ quy khi chạy.'),
          ),
        )
      if (!data.pairs.length && !data.cycles.length)
        list.append(message('Chưa thấy cặp xung đột hay vòng phụ thuộc trong phần đã xét.'))
    } else if (key === 'calls') {
      for (const link of data.links)
        list.append(
          row(
            show(link.from),
            el(
              'b',
              '',
              { calls: 'Gọi →', emits: 'Phát →', configured_handler: 'Cấu hình xử lý →' }[link.relation] ??
                'Thuộc chính sách →',
            ),
            show(link.to),
          ),
        )
      for (const o of rows)
        for (const effect of o.effects)
          list.append(
            row(
              object(o),
              el('b', '', effect.split('/')[0] === 'emits' ? 'Phát sự kiện' : 'Thao tác'),
              el('code', '', effect.split('/')[1]),
              message(/^(current|previous|table:)/.test(effect.split('/')[2]) ? effect.split('/')[2] : ''),
            ),
          )
      if (!list.childElementCount) list.append(message('Chưa có lời gọi được xác minh trong phần đã tải.'))
    } else
      for (const o of rows) {
        if (key === 'order' && o.kind !== 'business_rule') continue
        const ops = o.values
        const state =
          o.active === false
            ? 'Đã tắt'
            : o.operation_enabled === false
              ? 'Không áp dụng'
              : o.operation_enabled === true
                ? 'Bật cho thao tác'
                : 'Chưa xác định'
        const refs = box('focus-relations')
        for (const edge of o.links) {
          const badge = el('span', edge.relation, (verbs[edge.relation] ?? edge.relation) + ' ' + edge.field)
          refs.append(badge)
        }
        const scenario = o.evaluations[0]
        if (scenario)
          refs.append(
            message(
              scenario.excluded
                ? 'Loại theo cờ hoặc bộ lọc'
                : scenario.filter === true
                  ? 'Bộ lọc khớp, còn phụ thuộc script'
                  : 'Chưa xác định bộ lọc',
            ),
          )
        list.append(
          row(
            box(
              '',
              object(o),
              message(
                (labels[o.kind] ?? o.kind) +
                  ' · ' +
                  (o.cross_table
                    ? 'Truy cập xuyên bảng'
                    : o.descendant
                      ? 'Bảng con ' + o.table
                      : (o.table ?? table.name)),
              ),
            ),
            box('', el('b', '', [ops.when, ops.order].filter(Boolean).join(' · ') || '—'), message(state)),
            refs,
          ),
        )
      }
    if (!list.childElementCount) list.append(message('Chưa tìm thấy quan hệ phù hợp.'))
  }
  async function load(offset = 0) {
    const token = ++serial
    list.replaceChildren(message('Đang đọc quan hệ…'))
    summary.replaceChildren()
    try {
      const body = {
        table: table.name,
        source_id,
        fields: [...picked],
        depth: 4,
        ...(['order', 'calls', 'conflicts'].includes(key) ? { view: key } : {}),
        detail: key === 'quality' ? 'audit' : 'summary',
        operation: operation.value,
        offset,
        max_tokens: 16000,
      }
      if (key === 'diff') {
        if (!/^\d+$/.test(rev.value) || !pin) throw Error('Nhập số phiên bản đã xuất bản trong cùng nguồn.')
        const prev = await ctx.api('/contexts/resolve', {
          body: {
            workspace_id: ctx.snapshot.workspace_id ?? ctx.workspace,
            include_personal: false,
            freshness: { mode: 'cached' },
            sources: [{ source_id, mode: 'pin', published_revision: rev.value, epoch: pin.epoch }],
          },
        })
        body.compare_snapshot_id = prev.snapshot_id
      }
      if (key === 'fields' && (current.value || previous.value)) {
        if (picked.size !== 1) throw Error('Chọn một trường để thử giá trị trước và sau.')
        const name = [...picked][0]
        body.scenarios = [
          {
            current: current.value ? { [name]: current.value } : {},
            previous: previous.value ? { [name]: previous.value } : {},
          },
        ]
      }
      const data = await post('graph/analyze', body)
      if (!alive() || token !== serial) return
      if (key === 'fields' && !picked.size) {
        selector.replaceChildren()
        for (const f of data.fields) {
          const name = f.name.split('.').at(-1)
          const button = btn(
            name + ' · ' + f.relations,
            null,
            () => {
              if (picked.has(name)) picked.delete(name)
              else if (picked.size < 16) picked.add(name)
              else return summary.replaceChildren(message('Mỗi lần chọn tối đa 16 trường.'))
              button.setAttribute('aria-pressed', String(picked.has(name)))
              previous.value = current.value = ''
              return load()
            },
            'bare',
          )
          button.setAttribute('aria-pressed', 'false')
          selector.append(button)
        }
      }
      summary.append(
        el('b', '', data.lineage.map((n) => n.name).join(' → ')),
        el(
          'span',
          '',
          data.counts.matched +
            ' Business Rule · ' +
            data.counts.objects +
            ' đối tượng · bản ' +
            data.revision,
        ),
      )
      if (data.partial) {
        const explain = {
          'fields:top_100': 'Hiện 100 trường đầu. Nhập tên kỹ thuật để xem trường khác.',
          'objects:next_page': 'Còn đối tượng ở trang tiếp theo.',
          'graph:unresolved_in_scope': 'Một số quan hệ chưa xác định.',
          'budget:compact_evidence': 'Đã rút gọn bằng chứng.',
          'budget:compact_graph': 'Đã lược bớt quan hệ. Hãy chọn ít trường hơn.',
          'pairs:limit': 'Chỉ hiện tối đa 20 cặp cần kiểm tra.',
        }
        summary.append(el('small', 'board-warning', data.reasons.map((r) => explain[r] ?? r).join(' · ')))
      }
      list.replaceChildren()
      draw(data)
      const pager = box('row')
      if (offset) pager.append(btn('Trang đầu', 'arrow-left', () => load()))
      if (data.next_offset != null)
        pager.append(btn('Tiếp theo', 'arrow-right', () => load(data.next_offset)))
      list.append(pager)
    } catch (e) {
      if (alive() && token === serial) list.replaceChildren(message(e.message))
    }
  }
  if (key === 'diff') {
    bar.append(
      field('So với bản trước', rev),
      btn('So sánh', 'history', () => load(), 'primary'),
    )
    list.append(
      message(
        'Phiên bản hiện tại là ' +
          pin?.published_revision +
          '. Chỉ so sánh trong cùng nguồn và cùng thế hệ dữ liệu.',
      ),
    )
    return
  }
  if (['fields', 'conflicts', 'order'].includes(key)) {
    bar.append(operation)
    operation.onchange = () => load()
  }
  if (key === 'fields') {
    const query = input('Lọc tên trường', '', 'search')
    query.setAttribute('aria-label', 'Lọc tên trường')
    query.oninput = () => {
      for (const b of selector.children) b.hidden = !b.textContent.includes(query.value.toLowerCase())
    }
    const exact = () => {
      const name = query.value.trim().toLowerCase()
      if (!/^[a-z_][a-z0-9_]{0,159}$/.test(name))
        return summary.replaceChildren(message('Nhập tên kỹ thuật của trường, ví dụ assignment_group.'))
      picked.clear()
      picked.add(name)
      previous.value = current.value = query.value = ''
      for (const b of selector.children) {
        b.hidden = false
        b.setAttribute('aria-pressed', String(b.textContent.split(' · ')[0] === name))
      }
      return load()
    }
    query.onkeydown = (e) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        exact()
      }
    }
    bar.append(
      query,
      btn('Xem trường', 'search', exact),
      btn('Bỏ chọn', 'x', () => {
        picked.clear()
        previous.value = current.value = query.value = ''
        return load()
      }),
      field('Trước', previous),
      field('Sau', current),
      btn('Thử điều kiện', 'activity', () => load()),
    )
    bar.after(selector)
  }
  await load()
}
