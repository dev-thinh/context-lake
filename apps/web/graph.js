import { fieldIntent } from '../../src/context/intent.js'
export { fieldIntent }
import { edgeStyle, renderer, visibleGraph } from './graph-renderer.js'
import { el, box, icon, btn, field, dialog, select, input, svg, run, artwork } from './ui.js'

const kinds = {
  table: ['Bảng', 'database', '#285ad1'],
  field: ['Trường', 'list', '#087b66'],
  business_rule: ['Business Rule', 'workflow', '#b34f13'],
  client_script: ['Client Script', 'file-text', '#985215'],
  script_include: ['Script Include', 'layers', '#7543c2'],
  ui_policy: ['UI Policy', 'layout-grid', '#00748d'],
  acl: ['ACL', 'shield-check', '#b42f50'],
  ui_action: ['UI Action', 'activity', '#087b88'],
  document: ['Tài liệu', 'file-text', '#4567a3'],
  section: ['Mục tài liệu', 'file-text', '#536687'],
  dictionary_override: ['Dictionary Override', 'list', '#285ad1'],
  ui_policy_action: ['UI Policy Action', 'activity', '#087b88'],
  assignment_rule: ['Assignment Rule', 'workflow', '#b34f13'],
  choice: ['Lựa chọn', 'list', '#285ad1'],
  data_policy: ['Data Policy', 'shield-check', '#00748d'],
  data_policy_action: ['Data Policy Action', 'activity', '#087b88'],
  event: ['Sự kiện', 'activity', '#7543c2'],
  script_action: ['Script Action', 'activity', '#7543c2'],
  notification: ['Thông báo', 'activity', '#7543c2'],
  escalation_rule: ['Escalation Rule', 'workflow', '#b34f13'],
  view_rule: ['View Rule', 'layout-grid', '#00748d'],
  scheduled_job: ['Scheduled Job', 'activity', '#7543c2'],
}
function kindInfo(kind) {
  return Object.hasOwn(kinds, kind) ? kinds[kind] : [kind, 'file-text', '#536687']
}
export function edgeLanes(edges) {
  const pairs = new Map()
  for (const e of edges) {
    const key = JSON.stringify([e.from_id, e.to_id].sort())
    if (!pairs.has(key)) pairs.set(key, [])
    pairs.get(key).push(e.id)
  }
  const lanes = new Map()
  for (const ids of pairs.values())
    ids.forEach((id, index) => lanes.set(id, { index, offset: index - (ids.length - 1) / 2 }))
  return lanes
}
// Bucket collision checks by card width and height, including manually moved nodes.
function placement(nodes) {
  const cells = new Map()
  function bucket(x, y) {
    return Math.floor(x / 215) + ',' + Math.floor(y / 85)
  }
  function occupy(n) {
    const key = bucket(n.x, n.y)
    if (!cells.has(key)) cells.set(key, [])
    cells.get(key).push(n)
  }
  for (const n of nodes) occupy(n)
  return (n, step) => {
    function overlaps() {
      for (const dx of [-215, 0, 215])
        for (const dy of [-85, 0, 85])
          if (
            cells
              .get(bucket(n.x + dx, n.y + dy))
              ?.some((p) => Math.abs(n.x - p.x) < 215 && Math.abs(n.y - p.y) < 85)
          )
            return true
      return false
    }
    while (overlaps()) n.y += step
    occupy(n)
    return n
  }
}
export function mergeGraph(model, result, anchor) {
  const { nodes, edges } = model
  const center = nodes.get(anchor)
  const fresh = result.nodes.filter((n) => !nodes.has(n.id))
  const place = placement(nodes.values())
  fresh.forEach((n, i) => {
    const split = center && fresh.length > 3
    const left = split && i % 2 === 1
    const size = split ? (left ? Math.floor : Math.ceil)(fresh.length / 2) : fresh.length
    let x = center ? center.x + (left ? -334 : 334) : Math.floor(nodes.size / 5) * 334
    let y = center
      ? center.y + ((split ? Math.floor(i / 2) : i) - (size - 1) / 2) * 108
      : (nodes.size % 5) * 108
    const step = center && y < center.y ? -108 : 108
    nodes.set(n.id, place({ ...n, x, y }, step))
  })
  for (const e of result.edges) if (nodes.has(e.from_id) && nodes.has(e.to_id)) edges.set(e.id, e)
}
// Place incoming branches on the left and outgoing branches on the right.
export function arrange({ nodes, edges }, focus) {
  const links = new Map([...nodes.keys()].map((id) => [id, []]))
  for (const e of edges.values()) {
    links.get(e.from_id).push([e.to_id, 1])
    links.get(e.to_id).push([e.from_id, -1])
  }
  const root = nodes.has(focus) ? focus : [...links].sort((a, b) => b[1].length - a[1].length)[0]?.[0]
  if (root === undefined) return
  const columns = new Map()
  const queue = new Map([[root, 0]])
  for (const [id, level] of queue) {
    if (!columns.has(level)) columns.set(level, [])
    columns.get(level).push(nodes.get(id))
    for (const [other, direction] of links.get(id))
      if (!queue.has(other)) queue.set(other, level + (Math.sign(level) || direction))
  }
  for (const n of nodes.values()) if (!queue.has(n.id)) columns.get(0).push(n)
  const place = placement([...nodes.values()].filter((n) => n.pinned))
  // Wrap wide fan-outs into blocks so fitting a hub does not produce one tall column.
  const maxRows = Math.max(14, Math.ceil(Math.sqrt(nodes.size * 2)))
  const width = Math.max(1, ...Array.from(columns.values(), (group) => Math.ceil(group.length / maxRows)))
  for (const [level, group] of columns)
    group.forEach((n, i) => {
      if (n.pinned) return
      const block = Math.floor(i / maxRows)
      const rows = Math.min(maxRows, group.length - block * maxRows)
      n.x = (level * width + (level < 0 ? width - 1 - block : block)) * 356
      n.y = ((i % maxRows) - (rows - 1) / 2) * 108
      place(n, 108)
    })
}
export function evidence(e) {
  return [
    e.locator,
    e.version && 'v' + e.version,
    e.observed_at && new Date(e.observed_at).toLocaleString('vi-VN'),
  ]
    .filter(Boolean)
    .join(' · ')
}
export const warning = (r) =>
  [...new Set([...(r.warnings || []).map((w) => w.code), r.truncated && r.stop_reason].filter(Boolean))]
    .map(
      (code) =>
        ({
          NEW_REVISION_AVAILABLE: 'Có bản mới, tải lại để cập nhật',
          PARTIAL_COVERAGE: 'Chỉ có dữ liệu một phần',
          VERIFIED_SCOPE: 'Đã xác minh trong phạm vi yêu cầu',
          SOURCE_UNAVAILABLE: 'Nguồn chưa sẵn sàng',
          depth: 'Đã tới độ sâu đã chọn',
          partial_coverage: 'Chưa đủ dữ liệu để kết luận',
          node_limit: 'Giới hạn số nút',
          edge_limit: 'Giới hạn số cạnh',
          token_limit: 'Giới hạn dung lượng',
          hop_limit: 'Giới hạn số bước',
          visit_limit: r.ticket && r.items?.length
            ? 'Đang hiển thị ' + r.items.length + ' trích đoạn đã chọn. Có thể còn nguồn liên quan.'
            : 'Đã đạt giới hạn duyệt đồ thị. Hãy chọn ít nguồn hoặc nút hơn.',
        })[code] || code,
    )
    .join(' · ')
export async function explorer(root, ctx, view) {
  const { api, toast, signal, snapshot, navigate } = ctx
  const { snapshot_id, sources } = snapshot
  const blocked = ctx.sources.filter((s) => s.status === 'blocked')
  const unavailable =
    !sources.length && blocked.length && !ctx.available.some((s) => s.status !== 'blocked' && !s.personal)
  const scopePanel = box(
    'scope-panel',
    box('line', el('h2', '', 'Ngữ cảnh'), icon('layers')),
    el('small', 'section', 'Nguồn đang dùng'),
  )
  for (const pin of sources) {
    scopePanel.append(
      box(
        'scope-entry',
        icon('database'),
        box(
          'grow',
          el('b', '', sourceName(pin.source_id)),
          el(
            'small',
            '',
            'Bản ' + pin.published_revision + ' · ' + (pin.coverage === 'complete' ? 'Đầy đủ' : 'Một phần'),
          ),
        ),
      ),
    )
  }
  function sourceName(id) {
    return ctx.available.find((s) => s.source_id === id)?.name || id
  }
  if (!sources.length) scopePanel.append(el('p', 'muted', 'Chưa có nguồn trong phạm vi hiện tại.'))
  if (blocked.length)
    scopePanel.append(
      el('small', 'section', 'Cần xác minh'),
      ...blocked.map((s) =>
        box(
          'scope-entry locked',
          icon('lock'),
          box('grow', el('b', '', s.name), el('small', '', 'ServiceNow · Chưa có quyền đọc')),
        ),
      ),
    )
  scopePanel.append(
    btn('Quản lý nguồn', 'database', () => navigate('sources')),
    el('small', 'section', 'Cá nhân hóa'),
    box(
      'scope-entry',
      icon('notebook-pen'),
      box(
        'grow',
        el('b', '', ctx.personal ? 'Đang bật' : 'Đang tắt'),
        el('small', '', 'Ghi chú và bộ sưu tập riêng'),
      ),
    ),
    btn('Tùy chỉnh ngữ cảnh', 'settings-2', () => navigate('personal')),
    btn('Mở tài liệu riêng', 'file-text', () => navigate('documents')),
  )
  const source = sourceName
  const post = (path, body) =>
    api('/' + path, {
      body: {
        snapshot_id,
        ...(['local/answer', 'graph/rules'].includes(path) ? {} : { max_tokens: 8000 }),
        ...body,
      },
    })
  const search = input('Tìm tên, mã hoặc nội dung…', '', 'search')
  search.setAttribute('aria-label', 'Tìm kiếm')
  const toolbar = box('toolbar')
  const stage = box('stage'),
    plane = box('plane'),
    details = el('section', 'details'),
    results = box('results'),
    status = box('status')
  status.setAttribute('role', 'status')
  details.hidden = results.hidden = true
  const mode = btn('Danh sách', 'list', () => {
    list = !list
    draw()
  })
  const history = []
  let expansions = new Map()
  let model = { nodes: new Map(), edges: new Map() },
    selected,
    inspection = 0,
    list = false,
    request = 0,
    pathStart,
    more
  let viewport = view?.viewport || { x: 0, y: 0, zoom: 1 }
  const hops = Object.assign(input('Bước', 1, 'number'), { min: 1, max: 3 })
  hops.setAttribute('aria-label', 'Số bước mở rộng')
  const directions = select(
    [
      ['auto', 'Tự động · Tác động đi vào'],
      ['both', 'Hai chiều'],
      ['out', 'Đi ra'],
      ['in', 'Đi vào'],
    ],
    'auto',
    'Hướng',
  )
  const filter = input('Loại cạnh', view?.relations?.join(','))
  filter.setAttribute('aria-label', 'Loại cạnh, cách nhau bằng dấu phẩy')
  const relations = () =>
    filter.value
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean)
  const options = () => ({
    direction: directions.value === 'auto' ? 'both' : directions.value,
    ...(relations().length ? { relations: relations() } : {}),
  })
  const expansion = (id) => ({ root_ids: [id], depth: Number(hops.value), ...options() })
  function updateExpand() {
    const button = details.querySelector('.expand')
    if (!button) return
    const page = expansions.get(JSON.stringify(expansion(selected)))
    button.disabled = !!page && !page.cursor
    button.title = !page ? 'Mở rộng' : page.cursor ? 'Mở rộng thêm' : 'Hết trang'
    button.lastChild.textContent = button.title
  }
  for (const control of [filter, hops, directions])
    control.oninput = () => {
      request++
      updateExpand()
      more = expansions.get(JSON.stringify(expansion(selected)))?.cursor
        ? () => graph('graph/expand', expansion(selected), selected)
        : null
      report()
    }
  function close() {
    inspection++
    plane.classList.remove('tracing')
    plane.querySelectorAll('.lit').forEach((el) => el.classList.remove('lit'))
    details.hidden = true
    details.replaceChildren()
  }
  const future = []
  let filters = { hidden: new Set() },
    marked = new Set(),
    multi = false
  let visible = model,
    layer,
    large = false,
    lanes,
    frame
  const back = btn('Quay lại', 'arrow-left', () => restore(history, future), 'bare', true)
  const redo = btn('Làm lại', 'arrow-right', () => restore(future, history), 'bare', true)
  function capture() {
    // Node metadata and edges are immutable. Copy only mutable positions, maps and UI state.
    const nodes = new Map()
    for (const [id, n] of model.nodes) nodes.set(id, { ...n })
    return {
      model: { nodes, edges: new Map(model.edges), analysis: model.analysis && new Set(model.analysis) },
      selected,
      viewport: { ...viewport },
      more,
      expansions: new Map(expansions),
      filters: structuredClone(filters),
      marked: new Set(marked),
      options: [directions.value, hops.value, filter.value],
    }
  }
  function restore(from, to) {
    if (!from.length) return
    request++
    to.push(capture())
    const snapshot = from.pop()
    ;({ model, selected, viewport, more, expansions, filters, marked } = snapshot)
    ;[directions.value, hops.value, filter.value] = snapshot.options
    pathStart = null
    close()
    report()
    stage.querySelector('.empty')?.remove()
    if (!model.nodes.size) empty()
    else draw()
  }
  function remember() {
    history.push(capture())
    future.length = 0
    if (history.length > 20) history.shift()
    redo.disabled = true
    back.disabled = false
  }
  function choose(e, id) {
    if (pathStart || !(multi || e.shiftKey || e.ctrlKey || e.metaKey)) return inspect(id)
    if (!marked.delete(id)) marked.add(id)
    draw()
  }
  function hideNodes(ids) {
    remember()
    for (const id of ids) filters.hidden.add(id)
    marked.clear()
    applyFilters()
  }
  function applyFilters() {
    const next = visibleGraph(model, filters)
    if (!next.nodes.has(selected)) {
      close()
      selected = pathStart = more = undefined
      report()
    }
    for (const id of marked) if (!next.nodes.has(id)) marked.delete(id)
    draw()
    if (!list) fit()
  }
  const facets = btn(
    'Lọc đồ thị',
    'filter',
    () => {
      const d = dialog(
        'Lọc đồ thị',
        el('small', '', 'Số lượng tính trên dữ liệu đã tải. Bộ lọc hiển thị chỉ áp dụng trong phiên này.'),
      )
      const fields = {}
      for (const [key, title, items, prop, display] of [
        ['source', 'Nguồn', model.nodes, 'source_id', source],
        ['kind', 'Loại nút', model.nodes, 'kind', (k) => kindInfo(k)[0]],
        ['relation', 'Quan hệ', model.edges, 'relation', (r) => r],
      ]) {
        const counts = new Map()
        for (const item of items.values()) counts.set(item[prop], (counts.get(item[prop]) || 0) + 1)
        const choices = [...counts].map(([id, n]) => [id, display(id) + ' (' + n + ')'])
        fields[key] = select([['', 'Tất cả (' + items.size + ')'], ...choices], filters[key] || '', title)
        d.append(field(title, fields[key]))
      }
      d.append(
        el('small', '', filters.hidden.size + ' nút đã ẩn'),
        btn(
          'Áp dụng',
          'check',
          () => {
            remember()
            for (const [key, field] of Object.entries(fields)) filters[key] = field.value
            d.close()
            applyFilters()
          },
          'primary',
        ),
        btn('Đặt lại và hiện mọi nút', 'refresh-cw', () => {
          remember()
          filters = { hidden: new Set() }
          d.close()
          applyFilters()
        }),
      )
    },
    '',
    true,
  )
  const multiButton = btn(
    'Chọn nhiều nút',
    'check',
    () => {
      multi = !multi
      if (!multi) marked.clear()
      draw()
    },
    '',
    true,
  )
  const actions = box('graph-actions')
  function pinNodes(ids, pinned) {
    remember()
    for (const id of ids) model.nodes.get(id).pinned = pinned
    draw()
  }
  function syncSelection() {
    multiButton.setAttribute('aria-pressed', String(multi))
    facets.classList.toggle(
      'active',
      !!(filters.kind || filters.source || filters.relation || filters.hidden.size),
    )
    actions.hidden = !marked.size && !multi
    const pinned = [...marked].every((id) => model.nodes.get(id)?.pinned)
    actions.replaceChildren(
      el('b', '', marked.size ? marked.size + ' nút' : 'Chọn nút trên đồ thị'),
      marked.size ? btn(pinned ? 'Bỏ ghim' : 'Ghim', 'bookmark', () => pinNodes(marked, !pinned)) : '',
      marked.size ? btn('Ẩn', 'minus', () => hideNodes(marked)) : '',
      btn(
        'Bỏ chọn',
        'x',
        () => {
          marked.clear()
          multi = false
          draw()
        },
        'bare',
        true,
      ),
    )
    const pin = details.querySelector('.pin-node')
    if (pin) pin.textContent = model.nodes.get(selected)?.pinned ? 'Bỏ ghim nút' : 'Ghim nút'
  }
  const save = btn('Lưu góc nhìn', 'save', () => {
    const title = input('Tên góc nhìn', view?.name)
    title.maxLength = 160
    const store = async (update) => {
      if (!title.value.trim()) return title.focus()
      if (visible.nodes.size > 100) return toast('Tối đa 100 nút cho mỗi góc nhìn.')
      const positions = [...visible.nodes.values()].map(({ id, x, y }) => ({ resource_id: id, x, y }))
      const body = {
        name: title.value.trim(),
        snapshot_id,
        positions,
        viewport,
        resource_ids: [...visible.nodes.keys()],
        relations: filters.relation ? [filters.relation] : relations(),
        sources: sources.map(({ source_id, epoch, published_revision }) => ({
          source_id,
          mode: 'pin',
          epoch,
          published_revision,
        })),
      }
      const saved = await api(update ? '/views/' + view.view_id : '/views', {
        body,
        ...(update ? { method: 'PATCH', headers: { 'If-Match': view.etag } } : {}),
      })
      view = saved
      d.close()
      toast('Đã lưu góc nhìn riêng.')
    }
    const d = dialog(
      'Lưu góc nhìn',
      field('Tên', title),
      el(
        'small',
        '',
        'Lưu vị trí, bộ lọc và phiên bản của ' +
          visible.nodes.size +
          ' nút đang hiển thị. Trạng thái ghim chỉ áp dụng trong phiên này.',
      ),
      btn(view ? 'Lưu bản sao' : 'Lưu', 'save', () => store(false), 'primary'),
      view && btn('Cập nhật', 'check', () => store(true)),
    )
  })
  const go = btn('Tìm kiếm', 'search', () => find(), 'bare', true)
  let metadataOnly = true
  async function browse(body) {
    if (!metadataOnly) return post('search', body)
    try {
      return await post('search', { ...body, metadata_only: true })
    } catch (err) {
      if (err.code !== 'INVALID_REQUEST') throw err
      metadataOnly = false
      return post('search', body)
    }
  }
  search.onkeydown = run((e) => {
    if (e.key === 'Enter') return find()
    if (e.key === 'Escape') results.hidden = true
  })
  const contextButton = btn('Ngữ cảnh', 'layers', () => {
    chat.panel.hidden = true
    if (!details.hidden) {
      close()
      scopePanel.hidden = false
    } else scopePanel.hidden = !scopePanel.hidden
    fit()
  })
  const chat = assistant({
    personalIds: ctx.available.filter(s => s.personal).map(s => s.source_id),
    serviceIds: ctx.available.filter(s => s.provider === 'servicenow').map(s => s.source_id),
    manageSources: () => navigate('sources'),
    post,
    signal,
    sources,
    sourceName,
    warning,
    pick: ctx.picker,
    upload: () => navigate('documents'),
    current: () => model.nodes.get(selected),
    open() {
      pathStart = null
      results.hidden = scopePanel.hidden = true
      close()
    },
    onHide() {
      if (!sources.length) scopePanel.hidden = false
    },
    async locate(id) {
      pathStart = null
      await inspect(id, false, undefined, true)
      if (selected === id && !list) fit(id)
    },
  })
  const overviewButton = btn('Tổng quan', 'layout-grid', overview, 'overview-button')
  const resumeTable = btn('Về bảng', 'arrow-left', () => {
    request++
    close()
    results.hidden = chat.panel.hidden = scopePanel.hidden = status.hidden = true
    dashboard.hidden = false
    root.classList.add('overview-mode')
    overviewButton.setAttribute('aria-pressed', 'true')
    const chosen = dashboard.querySelector('.rule-row[aria-pressed=true]')
    chosen?.focus({ preventScroll: true })
    chosen?.scrollIntoView({ block: 'nearest' })
  })
  resumeTable.hidden = true
  overviewButton.setAttribute('aria-label', 'Tổng quan đồ thị')
  overviewButton.title = 'Tổng quan đồ thị'
  toolbar.append(
    back,
    redo,
    overviewButton,
    resumeTable,
    box('search', search, go),
    facets,
    multiButton,
    mode,
    save,
    contextButton,
  )
  ctx.chatSlot.append(chat.toggle)
  if (!sources.length) toolbar.hidden = true
  if (view) scopePanel.hidden = true
  if (sources.length && matchMedia('(max-width:720px)').matches) scopePanel.hidden = true
  scopePanel.prepend(btn('Đóng ngữ cảnh', 'x', () => (scopePanel.hidden = true), 'mobile bare', true))
  const zoom = (factor, x = 0, y = 0) => {
    const next = Math.max(0.001, Math.min(2, viewport.zoom * factor))
    viewport.x = x + ((viewport.x - x) * next) / viewport.zoom
    viewport.y = y + ((viewport.y - y) * next) / viewport.zoom
    viewport.zoom = next
    transform()
  }
  function repaint() {
    if (!large || frame) return
    frame = requestAnimationFrame(() => {
      frame = undefined
      if (large && !signal.aborted) layer.draw(visible, viewport, lanes, selected, marked, model.analysis)
    })
  }
  function transform() {
    repaint()
    plane.classList.toggle('compact', viewport.zoom < 0.48 && visible.nodes.size > 11)
    plane.style.transform =
      'translate(' + viewport.x + 'px,' + viewport.y + 'px) scale(' + viewport.zoom + ')'
    paintMap(false)
  }
  function fit(focus) {
    const nodes = focus ? [visible.nodes.get(focus)] : [...visible.nodes.values()]
    if (!nodes.length || !nodes[0]) return
    const xs = nodes.map((n) => n.x),
      ys = nodes.map((n) => n.y)
    const x = Math.min(...xs),
      y = Math.min(...ys),
      w = Math.max(...xs) - x + 204,
      h = Math.max(...ys) - y + 68
    const scale = Math.max(0.001, Math.min(1, (stage.clientWidth - 42) / w, (stage.clientHeight - 100) / h))
    viewport = { zoom: scale, x: -(x + w / 2) * scale, y: -(y + h / 2) * scale }
    transform()
  }
  const controls = box(
    'controls',
    btn('Thu nhỏ', 'minus', () => zoom(0.8), 'bare', true),
    btn('Vừa khung', 'maximize-2', () => fit(), 'bare', true),
    btn('Phóng to', 'plus', () => zoom(1.25), 'bare', true),
    btn('Đến nút đã chọn', 'scan-eye', () => fit(selected), 'bare', true),
    btn(
      'Xếp theo hướng liên kết',
      'workflow',
      () => {
        remember()
        arrange(model, selected)
        draw()
        fit()
      },
      'bare',
      true,
    ),
  )
  const count = el('small', 'count')
  const picker = select([['', 'Chọn nút đã mở']], '', 'Chọn nút đã mở')
  picker.onchange = run(async () => {
    const id = picker.value
    if (!id) return
    if (pathStart) return path(id)
    fit(id)
    await inspect(id)
  })
  const map = el('canvas', 'minimap')
  map.width = 360
  map.height = 240
  map.title = 'Bấm để di chuyển đến một vùng trên đồ thị'
  const navigator = box('graph-navigator', picker, map)
  navigator.hidden = true
  stage.append(plane, controls, count, navigator, actions)
  const background = document.createElement('canvas')
  background.width = map.width
  background.height = map.height
  let projection
  function paintMap(changed = true) {
    if (navigator.hidden || map.hidden) return
    if (changed || !projection) projection = renderBackground()
    if (!projection) return
    const { scale, dx, dy } = projection
    const ctx = map.getContext('2d')
    ctx.clearRect(0, 0, 360, 240)
    ctx.drawImage(background, 0, 0)
    const ratio = scale / viewport.zoom
    const rect = [
      dx - (viewport.x + stage.clientWidth / 2) * ratio,
      dy - (viewport.y + stage.clientHeight / 2) * ratio,
      stage.clientWidth * ratio,
      stage.clientHeight * ratio,
    ]
    ctx.fillStyle = '#285ad119'
    ctx.strokeStyle = '#285ad1'
    ctx.fillRect(...rect)
    ctx.strokeRect(...rect)
    map.onclick = (e) => {
      viewport.x = (dx - (e.offsetX * 360) / map.clientWidth) / ratio
      viewport.y = (dy - (e.offsetY * 240) / map.clientHeight) / ratio
      transform()
    }
  }
  function renderBackground() {
    const nodes = [...visible.nodes.values()]
    if (!nodes.length) return
    const x = Math.min(...nodes.map((n) => n.x)),
      y = Math.min(...nodes.map((n) => n.y))
    const w = Math.max(...nodes.map((n) => n.x)) + 204 - x
    const h = Math.max(...nodes.map((n) => n.y)) + 68 - y
    const scale = Math.min(336 / w, 216 / h)
    const dx = 180 - (x + w / 2) * scale,
      dy = 120 - (y + h / 2) * scale
    const px = (n) => dx + (n.x + 102) * scale
    const py = (n) => dy + (n.y + 34) * scale
    const ctx = background.getContext('2d')
    ctx.clearRect(0, 0, 360, 240)
    ctx.strokeStyle = '#b7c7e0'
    ctx.beginPath()
    for (const edge of visible.edges.values()) {
      const a = model.nodes.get(edge.from_id),
        b = model.nodes.get(edge.to_id)
      ctx.moveTo(px(a), py(a))
      ctx.lineTo(px(b), py(b))
    }
    ctx.stroke()
    for (const n of nodes) {
      ctx.fillStyle = n.id === selected ? '#111b36' : kindInfo(n.kind)[2]
      const width = Math.max(6, 185 * scale),
        height = Math.max(3, 58 * scale)
      ctx.fillRect(px(n) - width / 2, py(n) - height / 2, width, height)
    }
    return { scale, dx, dy }
  }
  root.addEventListener('keydown', (e) => {
    if (
      !e.target.closest('input,textarea,select,[contenteditable]') &&
      (e.metaKey || e.ctrlKey) &&
      e.key.toLowerCase() === 'z'
    ) {
      e.preventDefault()
      if (e.shiftKey) redo.click()
      else back.click()
    }
    if (e.key === 'Escape' && (multi || marked.size)) {
      multi = false
      marked.clear()
      draw()
    }
    if (e.key === 'Escape' && pathStart) {
      pathStart = null
      report()
    }
  })
  const dashboard = el('section', 'lake-overview')
  dashboard.hidden = true
  dashboard.setAttribute('aria-label', 'Tổng quan đồ thị')
  let boardRevision = 0
  const workArea = box('work', dashboard, stage, details, scopePanel, chat.panel)
  function canvasMode() {
    resumeTable.hidden = !dashboard.querySelector('.impact-board')
    if (resumeTable.hidden) {
      boardRevision++
      dashboard.replaceChildren()
    }
    dashboard.hidden = true
    root.classList.remove('overview-mode')
    overviewButton.setAttribute('aria-pressed', 'false')
  }
  root.append(toolbar, status, workArea, results)
  const resize = new ResizeObserver(() => {
    if (model.nodes.size && model.nodes.size <= 11 && !list && !view) fit()
    else {
      paintMap()
      repaint()
    }
  })
  resize.observe(stage)
  signal.addEventListener('abort', () => resize.disconnect(), { once: true })
  const label = (id) => model.nodes.get(id)?.name || id
  const name = (n) => n.name + ' · ' + source(n.source_id) + ' · ' + n.kind
  const moves = new Map()
  // Keep annotations out of shared graph history, path proofs and saved layouts.
  const privateLinks = new Map()
  function draw() {
    projection = undefined
    moves.clear()
    plane.classList.remove('tracing')
    chat.sync()
    visible = visibleGraph(model, filters)
    const { nodes, edges } = visible
    if (!filters.relation || filters.relation === 'my_link')
      for (const [key, link] of privateLinks)
        if (nodes.has(link.from_id) && nodes.has(link.to_id)) edges.set(key, link)
    syncSelection()
    large = !list && (nodes.size > 100 || edges.size > 200)
    if (!large) layer?.hide()
    redo.disabled = !future.length
    facets.disabled = multiButton.disabled = !model.nodes.size
    back.disabled = !history.length
    save.disabled = !nodes.size
    mode.replaceChildren(icon(list ? 'network' : 'list'), list ? 'Đồ thị' : 'Danh sách')
    mode.title = mode.textContent
    count.textContent = nodes.size + ' nút · ' + edges.size + ' cạnh'
    if (nodes.size !== model.nodes.size || edges.size < model.edges.size) count.textContent += ' · Đã lọc'
    count.hidden = !model.nodes.size
    navigator.hidden = list || nodes.size < 2
    map.hidden = nodes.size <= 11
    if (!navigator.hidden) {
      picker.replaceChildren(new Option('Chọn nút đã mở', ''))
      for (const n of nodes.values()) picker.add(new Option(n.name + ' · ' + kindInfo(n.kind)[0], n.id))
      picker.value = selected || ''
    }
    plane.replaceChildren()
    stage.classList.toggle('listing', list)
    controls.hidden = list || !nodes.size
    if (!nodes.size && model.nodes.size) {
      plane.style.transform = ''
      plane.append(btn('Không có nút hiển thị · Mở bộ lọc', 'filter', () => facets.click(), 'graph-reset'))
      return
    }
    if (list) {
      plane.style.transform = ''
      for (const n of nodes.values())
        plane.append(
          btn(
            (n.pinned ? '◆ ' : '') + name(n),
            'file-text',
            (e) => choose(e, n.id),
            selected === n.id || marked.has(n.id) ? 'active' : '',
          ),
        )
      for (const e of edges.values())
        plane.append(
          btn(label(e.from_id) + ' → ' + e.relation + ' → ' + label(e.to_id), 'link-2', () =>
            inspect(e.id, true),
          ),
        )
      return
    }
    lanes = edgeLanes(edges.values())
    if (large) {
      layer ??= renderer(stage, kindInfo, repaint)
      transform()
      return
    }
    const links = svg('svg', { class: 'links', width: 1, height: 1 })
    const adjacent = new Map()
    const vertices = new Map()
    const neighbors = new Map()
    const mark = (id, on) => {
      const group = adjacent.get(id)
      if (!group) return
      plane.classList.toggle('tracing', on)
      vertices.get(id).classList.toggle('lit', on)
      for (const other of neighbors.get(id)) vertices.get(other).classList.toggle('lit', on)
      for (const item of group) item.classList.toggle('lit', on)
    }
    const arrow = svg('marker', {
      id: 'arrow',
      viewBox: '0 0 10 10',
      refX: 9,
      refY: 5,
      markerWidth: 6,
      markerHeight: 6,
      orient: 'auto',
    })
    arrow.append(svg('path', { d: 'M0 0 L10 5 L0 10z', fill: '#78968f' }))
    links.append(arrow)
    plane.append(links)
    const highlighted = new Set()
    plane.classList.toggle('analysis', !!model.analysis)
    for (const e of edges.values()) {
      const lane = lanes.get(e.id)
      const a = nodes.get(e.from_id),
        b = nodes.get(e.to_id)
      const [stroke, dash] = edgeStyle(e.relation, a.active === false || b.active === false)
      const line = svg('path', {
        stroke,
        'stroke-dasharray': dash ? dash + ' 4' : 'none',
        'stroke-width': 1.6,
        fill: 'none',
        'marker-end': 'url(#arrow)',
      })
      links.append(line)
      const button = btn(e.relation, null, () => inspect(e.id, true), 'edge')
      button.title = label(e.from_id) + ' → ' + e.relation + ' → ' + label(e.to_id)
      if (model.analysis?.has(e.id)) {
        line.classList.add('route')
        button.classList.add('route')
        highlighted.add(e.from_id)
        highlighted.add(e.to_id)
      }
      function position() {
        if (a === b) {
          const x = a.x + 204,
            y = a.y + 34,
            r = 96 + lane.index * 144
          line.setAttribute('d', `M${x} ${y - 19} c${r} -48 ${r} 86 0 38`)
          Object.assign(button.style, { left: x + r * 0.75 + 'px', top: y + 'px' })
          return
        }
        const vertical = Math.abs(b.x - a.x) < 210
        const sign = b.x >= a.x ? 1 : -1
        const x = a.x + (sign > 0 ? 204 : 0),
          y = a.y + 34,
          u = b.x + (sign > 0 ? 0 : 204),
          v = b.y + 34
        const mid = (x + u) / 2
        const bend = Math.max(a.x, b.x) + 290 + lane.index * 144
        const shift = lane.offset * 44
        const d = vertical
          ? `M${a.x + 204} ${y} C${bend} ${y} ${bend} ${v} ${b.x + 204} ${v}`
          : `M${x} ${y} C${mid} ${y + shift} ${mid} ${v + shift} ${u} ${v}`
        line.setAttribute('d', d)
        const cx = vertical ? 0.75 * bend + 0.125 * (a.x + b.x + 408) : mid
        Object.assign(button.style, {
          left: cx + 'px',
          top: (y + v) / 2 + (vertical ? 0 : 0.75 * shift) + 'px',
        })
      }
      position()
      for (const id of [e.from_id, e.to_id]) {
        if (!moves.has(id)) moves.set(id, [])
        moves.get(id).push(position)
        if (!adjacent.has(id)) adjacent.set(id, [])
        if (!neighbors.has(id)) neighbors.set(id, new Set())
        neighbors.get(id).add(id === e.from_id ? e.to_id : e.from_id)
        adjacent.get(id).push(line, button)
      }
      plane.append(button)
    }
    for (const n of nodes.values()) {
      const button = btn(
        name(n),
        null,
        (e) => choose(e, n.id),
        'vertex' + (n.id === selected ? ' chosen' : ''),
      )
      const [type, glyph, color] = kindInfo(n.kind)
      if (n.active === false) Object.assign(button.style, { opacity: '0.65', borderStyle: 'dashed' })
      button.classList.toggle('marked', marked.has(n.id))
      button.classList.toggle('pinned', !!n.pinned)
      if (highlighted.has(n.id)) button.classList.add('route')
      button.style.setProperty('--node', color)
      button.onmouseenter = button.onfocus = () => mark(n.id, true)
      button.onmouseleave = button.onblur = () => mark(n.id, false)
      button.replaceChildren(
        box('symbol', icon(glyph)),
        box('caption', el('small', '', type + (n.active === false ? ' · Đã tắt' : '')), el('b', '', n.name)),
      )
      const move = () => Object.assign(button.style, { left: n.x + 'px', top: n.y + 'px' })
      move()
      moves.set(n.id, [...(moves.get(n.id) || []), move])
      button.dataset.id = n.id
      vertices.set(n.id, button)
      plane.append(button)
    }
    transform()
  }
  let drag
  stage.onclick = run((e) => {
    if (!large || !e.target.matches('.graph-canvas')) return
    const hit = layer.hit(e)
    if (hit) return hit.edge ? inspect(hit.id, true) : choose(e, hit.id)
  })
  stage.onpointerdown = (e) => {
    if (list || e.button || e.target.closest('.controls,.edge,.empty,.graph-navigator,.graph-actions')) return
    const hit = large && layer.hit(e)
    const node = model.nodes.get(e.target.closest('.vertex')?.dataset.id || (hit && !hit.edge && hit.id))
    if (node?.pinned) return
    drag = { node, x: e.clientX, y: e.clientY, a: node?.x ?? viewport.x, b: node?.y ?? viewport.y }
  }
  stage.onpointermove = (e) => {
    if (!drag || !(e.buttons & 1)) {
      if (large && e.target.matches('.graph-canvas')) {
        const hit = layer.hit(e)
        e.target.style.cursor = hit ? 'pointer' : 'grab'
        e.target.title = hit
          ? hit.edge
            ? visible.edges.get(hit.id).relation
            : name(model.nodes.get(hit.id))
          : ''
      }
      return
    }
    const dx = e.clientX - drag.x,
      dy = e.clientY - drag.y
    if (Math.abs(dx) + Math.abs(dy) < 4) return
    stage.setPointerCapture(e.pointerId)
    if (drag.node) {
      if (!drag.moved) remember()
      drag.moved = true
      repaint()
      drag.node.x = drag.a + dx / viewport.zoom
      drag.node.y = drag.b + dy / viewport.zoom
      for (const move of moves.get(drag.node.id) || []) move()
      paintMap()
    } else {
      viewport.x = drag.a + dx
      viewport.y = drag.b + dy
      transform()
    }
  }
  stage.onpointerup = stage.onpointercancel = () => (drag = null)
  stage.onwheel = (e) => {
    if (!list && model.nodes.size && !e.target.closest('.graph-navigator')) {
      e.preventDefault()
      const rect = stage.getBoundingClientRect()
      zoom(
        Math.exp(-Math.max(-200, Math.min(200, e.deltaY * (e.deltaMode ? 16 : 1))) / 800),
        e.clientX - rect.left - rect.width / 2,
        e.clientY - rect.top - rect.height / 2,
      )
    }
  }
  function report(data = {}, msg = '') {
    const text = [msg, warning(data)].filter(Boolean).join(' · ')
    status.replaceChildren(
      text,
      more ? btn('Trang tiếp', 'arrow-right', more) : '',
      data.truncated && !more
        ? data.stop_reason === 'depth'
          ? ' Chọn nút tiếp theo để mở rộng.'
          : ' Hãy thu hẹp phạm vi.'
        : '',
    )
    if (model.analysis)
      status.append(
        btn('Tắt tô sáng', 'x', () => {
          delete model.analysis
          report()
          draw()
        }),
      )
    status.hidden = !status.textContent
  }
  function empty() {
    draw()
    const has = sources.length > 0
    stage.querySelector('.empty')?.remove()
    if (unavailable) {
      stage.append(
        box(
          'empty access-start',
          box(
            'access-flow',
            box('step', icon('database')),
            box('step locked', icon('lock')),
            box('step', icon('network')),
          ),
          el('small', 'section', 'ServiceNow'),
          el('h2', '', 'Cần xác minh quyền đọc'),
          el(
            'p',
            '',
            'Mở Nguồn dữ liệu để xác minh quyền đọc PDI hoặc liên hệ chủ nguồn để xác minh tài khoản developer.',
          ),
          box(
            'row',
            btn('Kiểm tra nguồn', 'database', () => navigate('sources'), 'primary'),
            btn('Tải lại quyền', 'refresh-cw', ctx.reloadScope),
          ),
          btn('Tải tài liệu riêng lên', 'upload', () => navigate('documents'), 'bare'),
        ),
      )
      return
    }
    stage.append(
      box(
        'empty',
        artwork(),
        el('h2', '', has ? 'Khám phá dữ liệu' : 'Chọn nguồn cho đồ thị'),
        el(
          'p',
          '',
          has
            ? 'Tìm một đối tượng để xem bằng chứng và các kết nối.'
            : 'Thêm ServiceNow hoặc chọn nguồn đã có trong Phạm vi. Bạn cũng có thể tải tài liệu riêng để bắt đầu.',
        ),
        has
          ? btn('Xem các đối tượng', 'list', () => find(), 'primary')
          : btn('Kết nối nguồn dữ liệu', 'database', () => navigate('sources'), 'primary'),
        btn(
          has ? 'Chọn phạm vi' : 'Tải tài liệu lên',
          has ? 'database' : 'upload',
          has ? ctx.picker : () => navigate('documents'),
          'bare',
        ),
      ),
    )
  }
  async function overview(_, initialTable) {
    resumeTable.hidden = true
    const revision = ++boardRevision
    const live = () => !signal.aborted && revision === boardRevision
    request++
    close()
    scopePanel.hidden = true
    status.hidden = true
    dashboard.hidden = false
    root.classList.add('overview-mode')
    overviewButton.setAttribute('aria-pressed', 'true')
    results.hidden = true
    const content = box('graph-catalog', 'Đang đếm các nút được phép xem…')
    const heading = el('h2', '', 'Tổng quan đồ thị')
    const controls = box('row', btn('Chọn nguồn', 'settings-2', ctx.picker))
    if (model.nodes.size) controls.prepend(btn('Về sơ đồ', 'network', () => { canvasMode(); draw(); fit() }))
    dashboard.replaceChildren(box('board-inner', box('board-head', heading, controls), content))
    dashboard.scrollTop = 0
    let data
    try { data = await post('overview', {}) }
    catch (err) {
      if (live()) content.replaceChildren(err.message, btn('Thử lại', 'refresh-cw', overview))
      return
    }
    if (!live()) return
    let groups = data.items.sort((a, b) => b.count - a.count)
    const number = (n) => n.toLocaleString('vi-VN')
    let serial = 0
    const home = () => { serial++; resumeTable.hidden = true; catalog() }
    const homeButton = () => btn('Tổng quan', 'arrow-left', home, 'bare')
    const active = seq => live() && seq === serial
    const pending = (message, back) => {
      dashboard.scrollTop = 0
      content.replaceChildren(back, el('p', 'muted', message))
      return ++serial
    }
    const failed = (seq, err) => {
      if (active(seq)) content.replaceChildren(homeButton(), el('p', '', err.message))
    }
    async function openNode(node, expand = false) {
      canvasMode()
      if (pathStart) return path(node.id)
      await inspect(node.id, false, node.kind ? node : undefined)
      if (selected !== node.id) return
      list = false
      draw()
      fit(node.id)
      if (expand && !expansions.has(JSON.stringify(expansion(node.id))))
        await graph('graph/expand', expansion(node.id), node.id)
    }
    const tablePages = new Map()
    async function loadTables(group, host) {
      const filters = { source_ids: [group.source_id], kinds: ['table'] }
      if (!tablePages.has(group.source_id)) tablePages.set(group.source_id, browse({ mode: 'list', limit: 100, filters }))
      try {
        const result = await tablePages.get(group.source_id)
        if (!live() || !host.isConnected) return
        const priority = ['incident', 'task', 'problem', 'change_request', 'sc_request', 'sc_task']
        const rank = n => (priority.indexOf(n.name.toLowerCase()) + 1) || 99
        const tables = result.items.slice().sort((a,b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
        host.replaceChildren(el('b', '', 'Khám phá theo bảng'))
        for (const node of tables.slice(0, 10))
          host.append(btn(node.name, 'database', () => showTable(node), 'board-table'))
        if (tables.length > 10 || result.next_cursor)
          host.append(btn('Tất cả bảng', 'arrow-up-right', () => page(group, 'table', []), 'bare'))
      } catch {
        tablePages.delete(group.source_id)
        if (live()) host.replaceChildren(btn('Duyệt bảng', 'database', () => page(group, 'table', [])))
      }
    }
    async function showTable(table) {
      const seq = pending('Đang tìm Business Rule của ' + table.name + '…', homeButton())
      const result = await post('graph/rules', { table_id: table.id, table: table.name }).catch(err => failed(seq, err))
      if (!result || !active(seq)) return
      const rules = result.items.filter(r => r.category !== 'table')
      const columns = box('impact-board')
      const direct = rules.filter(r => r.category === 'direct')
      const info = box('impact-table', el('small', 'section', 'Bảng'), el('h2', '', table.name),
        el('small', 'muted', sourceName(table.source_id)),
        box('impact-count', el('b', '', direct.filter(r => r.active === true).length + ' / ' + direct.length),
          el('small', '', 'Rule trực tiếp đang bật' + (result.truncated ? ' trong phần đã tải' : ''))),
        btn('Mở trên sơ đồ', 'network', () => openNode(table), 'primary'))
      const list = box('impact-rules', el('h3', '', 'Business Rule · ' + new Set(rules.map(r => r.id)).size))
      const fields = box('impact-fields', el('h3', '', 'Trường liên quan'),
        el('p', 'muted', rules.length ? 'Chọn một rule để xem trường được đọc hoặc ghi.' : 'Chưa có rule để kiểm tra.'))
      fields.setAttribute('aria-live', 'polite')
      columns.append(info, list, fields)
      heading.textContent = 'Phân tích tác động'
      content.replaceChildren(box('line board-crumb', homeButton(), icon('chevron-right'), el('b', '', table.name)),
        el('small', 'muted', 'Chọn Business Rule để xem các trường có bằng chứng trong mã. Việc thực thi còn tùy điều kiện và thao tác.'))
      if (result.partial || result.truncated || warning(result))
        content.append(el('small', 'board-warning', [warning(result), result.partial && 'Nguồn chỉ có dữ liệu một phần',
          result.truncated && 'Đã chạm giới hạn 500 mục'].filter(Boolean).join(' · ')))
      content.append(columns)
      if (/^[a-z_][a-z0-9_]{0,159}$/.test(table.name)) {
        const tabs=box('focus-tabs')
        const analysis=box('focus-results')
        analysis.hidden=true
        columns.before(tabs,analysis)
        let pane=0
        for(const [key,label] of [['rules','Business Rule'],['fields','Theo trường'],['order','Thứ tự'],['calls','Lời gọi'],['conflicts','Xung đột'],['quality','Chất lượng'],['diff','Thay đổi']]){
          const tab=btn(label,null,async()=>{
            const token=++pane
            const alive=()=>active(seq)&&pane===token
            for(const b of tabs.children)b.setAttribute('aria-pressed',String(b===tab))
            columns.hidden=key!=='rules'
            analysis.hidden=key==='rules'
            analysis.replaceChildren()
            if(key==='rules')return
            const {impactPanel}=await import('./impact.js')
            if(alive())await impactPanel(analysis,{key,table,alive,post,openNode,ctx})
          },'bare')
          tab.setAttribute('aria-pressed',String(key==='rules'))
          tabs.append(tab)
        }
      }
      if (!rules.length) list.append(el('p', 'muted', 'Chưa tìm thấy Business Rule trong phạm vi được đọc.'))
      let selection = 0
      async function selectRule(rule, trigger) {
        const key = ++selection
        for (const b of list.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b === trigger))
        const title = box('field-heading', el('small', 'section', 'Trường liên quan'), el('h3', '', rule.name),
          btn('Xem chi tiết rule', 'arrow-up-right', () => openNode(rule), 'bare'))
        const entries = box('field-entries')
        const tail = box('field-tail')
        fields.replaceChildren(title, entries, tail)
        if (matchMedia('(max-width: 800px)').matches) fields.scrollIntoView({ block: 'start' })
        async function next(cursor) {
          tail.replaceChildren('Đang kiểm tra bằng chứng…')
          try {
            const data = await post('graph/expand', { root_ids: [rule.id], direction: 'out', depth: 1,
              relations: ['reads','writes'], limit_edges: 40, cursor })
            if (!active(seq) || key !== selection) return
            const nodes = new Map(data.nodes.map(n => [n.id,n]))
            for (const edge of data.edges) {
              const field = nodes.get(edge.to_id)
              if (edge.from_id !== rule.id || field?.kind !== 'field' || !['writes','reads'].includes(edge.relation)) continue
              const proof = el('details', 'field-proof', el('summary', '', 'Bằng chứng'))
              for (const entry of edge.evidence ?? []) {
                proof.append(el('small', '', evidence(entry)))
                if (entry.excerpt) proof.append(el('blockquote', '', entry.excerpt))
              }
              if (edge.id && !proof.querySelector('blockquote')) {
                const snippet = box('field-snippet')
                proof.append(snippet)
                proof.ontoggle = async () => {
                  if (!proof.open || snippet.childNodes.length || !active(seq) || key !== selection) return
                  snippet.textContent = 'Đang lấy trích đoạn…'
                  try {
                    const result = await post('inspect', { edge_ids: [edge.id], endpoints: [rule.id, field.id] })
                    if (!active(seq) || key !== selection) return
                    const match = result.edges.find(e => e.id === edge.id && e.from_id === rule.id &&
                      e.to_id === field.id && e.relation === edge.relation)
                    const texts = new Set(match?.evidence?.map(e => e.excerpt).filter(Boolean))
                    if (texts.size) snippet.replaceChildren(...Array.from(texts, text => el('blockquote', '', text)))
                    else snippet.textContent = 'Chưa có đoạn mã khả dụng cho liên kết này.'
                  } catch (err) {
                    if (active(seq) && key === selection)
                      snippet.replaceChildren(err.message, btn('Thử lại', 'refresh-cw', () => {
                        snippet.replaceChildren()
                        return proof.ontoggle()
                      }))
                  }
                }
              }
              entries.append(box('field-record', box('line', el('b', edge.relation, edge.relation === 'writes' ? 'Ghi' : 'Đọc'),
                btn(field.name, 'arrow-up-right', () => openNode(field), 'bare')), proof.childElementCount > 1 && proof))
            }
            tail.replaceChildren()
            if (!entries.childElementCount && !data.next_cursor)
              tail.append('Chưa thấy bằng chứng đọc hoặc ghi trường. Có thể thiếu quyền đọc mã hoặc chưa phân giải được tên trường.')
            if (warning(data)) tail.append(el('p', 'muted', warning(data)))
            if (data.next_cursor) tail.append(btn('Xem thêm trường', 'arrow-right', () => next(data.next_cursor)))
          } catch (err) {
            if (active(seq) && key === selection) tail.replaceChildren(err.message, btn('Thử lại', 'refresh-cw', () => next(cursor)))
          }
        }
        await next()
      }
      if (rules.length) {
        const state = select([['all','Mọi trạng thái'],['on','Đang bật'],['off','Đã tắt'],['unknown','Chưa rõ trạng thái']], 'all', 'Lọc trạng thái rule')
        const groups = []
        state.onchange = () => {
          for (const { section, label, rows } of groups) {
            let count = 0
            for (const [index, b] of section.querySelectorAll('button').entries()) {
              const value = rows[index].active
              b.hidden = state.value !== 'all' && state.value !== (value == null ? 'unknown' : value ? 'on' : 'off')
              if (!b.hidden) count++
            }
            section.hidden = !count
            section.firstChild.textContent = label + ' · ' + count
          }
          if (list.querySelector('button[aria-pressed=true][hidden]')) {
            selection++
            list.querySelector('button[aria-pressed=true]').setAttribute('aria-pressed', 'false')
            fields.replaceChildren(el('p', 'muted', 'Chọn một rule để xem trường liên quan.'))
          }
          emptyFilter.hidden = groups.some(g => !g.section.hidden)
        }
        const emptyFilter = el('p', 'muted', 'Không có rule phù hợp.')
        emptyFilter.hidden = true
        list.append(state, emptyFilter)
        for (const [category, label] of [['direct','Gắn trực tiếp'], ['parent','Từ bảng cha'], ['reference','Tham chiếu đến bảng']]) {
          const rows = rules.filter(r => r.category === category)
          if (!rows.length) continue
          const section = box('rule-group', el('h4', '', label + ' · ' + rows.length))
          groups.push({ section, label, rows })
          list.append(section)
          for (const rule of rows) {
            const b = btn(rule.name, null, () => selectRule(rule, b), 'rule-row')
            b.replaceChildren(box('grow', el('b', '', rule.name), el('small', rule.active ? 'enabled' : 'muted',
              (rule.active == null ? 'Chưa rõ trạng thái' : rule.active ? 'Đang bật' : 'Đã tắt') +
              (category === 'parent' ? ' · ' + rule.target : ''))), icon('chevron-right'))
            section.append(b)
          }
        }
      }
    }
    function catalog() {
      heading.textContent = 'Tổng quan đồ thị'
      dashboard.scrollTop = 0
      const total = groups.reduce((sum, item) => sum + item.count, 0)
      const stats = box('board-stats')
      for (const [n, label] of [[total, 'nút'], [groups.length, 'nguồn'], [new Set(groups.flatMap(g => g.kinds)).size, 'loại đối tượng']])
        stats.append(box('board-stat', el('b', '', number(n)), label))
      content.replaceChildren(stats)
      if (groups.some(g => !g.totals))
        content.append(btn('Tải thống kê quan hệ', 'network', loadStats, 'bare'))
      if (warning(data)) content.append(el('small', '', warning(data)))
      if (blocked.length) content.append(btn('Xác minh quyền đọc · ' + blocked.length + ' nguồn', 'lock', () => navigate('sources'), 'bare'))
      for (const group of groups) {
        const bar = el('span')
        bar.style.width = (100 * group.count) / (groups[0].count || 1) + '%'
        const choices = box('kind-choices')
        for (const [i, kind] of group.kinds.entries()) {
          const [title, glyph, color] = kindInfo(kind)
          const choice = btn(title, glyph, () => page(group, kind, []))
          if (group.totals) {
            choice.setAttribute('aria-label', title)
            choice.replaceChildren(icon(glyph), el('span', 'grow', title), el('b', '', number(group.totals[i])))
            choice.style.setProperty('--ratio', (100 * group.totals[i] / Math.max(1,...group.totals)) + '%')
          }
          choice.style.color = color
          choices.append(choice)
        }
        const flows = box('catalog-flows')
        if (group.links?.length) {
          flows.append(el('small', 'section', 'Quan hệ phổ biến trong nguồn · tối đa 12 nhóm'))
          for (const link of group.links) {
            const endpoint = (kind) => {
              const [label, glyph, color] = kindInfo(kind)
              const b = btn(label, glyph, () => page(group, kind, []), 'bare')
              b.style.color = color
              return b
            }
            const line = box(
              'flow',
              endpoint(link.origin),
              el('small', '', link.relation + ' →'),
              endpoint(link.destination),
              el('b', '', number(link.count)),
            )
            line.style.setProperty('--share', (100 * link.count) / group.links[0].count + '%')
            flows.append(line)
          }
        }
        const shortcuts = box('board-tables')
        const sourceInfo = ctx.available.find(s => s.source_id === group.source_id)
        const tablesPartial = sourceInfo?.partitions?.some(p => p.partition === 'sys_db_object' && p.coverage !== 'complete')
        if (tablesPartial) {
          shortcuts.append(el('p', 'board-warning', 'Danh mục bảng chưa đồng bộ đầy đủ. Các bảng và quan hệ chưa xác minh được sẽ tạm ẩn.'),
            btn('Xem công việc', 'activity', () => navigate('jobs')))
        }
        if (group.kinds.includes('table') && !tablesPartial) {
          shortcuts.append(el('b', '', 'Khám phá theo bảng'), el('small', 'muted', 'Đang tải bảng…'))
          loadTables(group, shortcuts)
        }
        content.append(
          box(
            'catalog-source',
            box('line', icon('database'), el('b', 'grow', sourceName(group.source_id)), number(group.count)),
            box('catalog-bar', bar),
            shortcuts,
            box('board-columns', box('board-types', el('h3', '', 'Loại đối tượng'), choices), flows),
          ),
        )
      }
    }
    async function page(group, kind, cursors) {
      const seq = pending('Đang tải danh sách…', homeButton())
      const data = await browse({
        mode: 'list',
        limit: 12,
        cursor: cursors.at(-1),
        filters: { source_ids: [group.source_id], kinds: [kind] },
      }).catch(err => failed(seq, err))
      if (!active(seq) || !data) return
      content.replaceChildren(
        box(
          'line',
          btn('Các nguồn', 'arrow-left', () => {
            serial++
            catalog()
          }),
          el('b', 'grow', sourceName(group.source_id) + ' / ' + kindInfo(kind)[0]),
        ),
      )
      for (const node of data.items) {
        content.append(
          btn(
            node.name,
            kindInfo(kind)[1],
            () => kind === 'table' && !pathStart ? showTable(node) : openNode(node, true),
            'result',
          ),
        )
      }
      content.append(
        box(
          'line',
          cursors.length ? btn('Trước', 'arrow-left', () => page(group, kind, cursors.slice(0, -1))) : null,
          el('small', 'grow', 'Trang ' + (cursors.length + 1)),
          data.next_cursor
            ? btn('Sau', 'arrow-right', () => page(group, kind, [...cursors, data.next_cursor]))
            : null,
        ),
      )
      dashboard.scrollTop = 0
    }
    catalog()
    if (initialTable) {
      const seq = serial
      const result = await post('graph/rules', { table: initialTable }).catch(err => failed(seq, err))
      if (!result || !active(seq)) return
      const matches = result.items.filter(n => n.category === 'table' && n.source_id === ctx.focusSource)
      if (matches.length === 1) {
        await showTable({ ...matches[0], kind: 'table' })
      } else content.prepend(el('p', 'board-warning', 'Không xác định được bảng ' + initialTable + ' trong phạm vi hiện tại.'))
    }
    async function loadStats() {
      const start = serial
      try {
        const rich = await post('overview', { group_relations: true })
        if (!active(start)) return
        const bySource = new Map(rich.items.map(g => [g.source_id, g]))
        groups = groups.map(g => bySource.get(g.source_id) ?? g)
        catalog()
      } catch {
        if (active(start)) content.append(el('small', 'muted', 'Chưa tải được thống kê quan hệ.'))
      }
    }
  }
  async function find(pages = [], original = search.value.trim()) {
    const seq = ++request
    const query = search.value.trim()
    if (original !== query) pages = []
    const cursor = pages.at(-1)
    results.hidden = false
    if (!cursor) results.replaceChildren('Đang tìm…')
    const data = await browse({
      mode: query ? 'ranked' : 'list',
      ...(query ? { query } : {}),
      limit: 12,
      cursor,
    })
    if (seq !== request) return
    if (!cursor)
      results.replaceChildren(
        box(
          'line',
          el('b', '', query ? 'Kết quả' : 'Đối tượng'),
          btn('Đóng', 'x', () => (results.hidden = true), 'bare', true),
        ),
      )
    if (cursor) results.querySelectorAll('.next,.result,small').forEach((row) => row.remove())
    if (!data.items.length) results.append(el('p', '', 'Không có kết quả trong phạm vi này.'))
    for (const n of data.items)
      results.append(
        btn(
          name(n) + (n.match?.includes('vector') ? ' · Ngữ nghĩa' : ''),
          'file-text',
          async () => {
            results.hidden = true
            if (pathStart) return path(n.id)
            await inspect(n.id, false, n)
            if (selected === n.id) fit(n.id)
          },
          'result',
        ),
      )
    if (pages.length)
      results.append(btn('Trang trước', 'arrow-left', () => find(pages.slice(0, -1), query), 'next'))
    if (data.next_cursor)
      results.append(btn('Trang sau', 'arrow-right', () => find([...pages, data.next_cursor], query), 'next'))
    results.scrollTop = 0
    if (warning(data)) results.append(el('small', '', warning(data)))
  }
  async function graph(path, body, anchor, cursor) {
    const key = path === 'graph/expand' && JSON.stringify(body)
    const page = key && expansions.get(key)
    if (page && !cursor) {
      if (!page.cursor) return report({}, 'Đã xem hết các trang theo bộ lọc này.')
      cursor = page.cursor
    }
    const seq = ++request
    const previousPage = more
    status.hidden = false
    status.textContent = path === 'impact' ? 'Đang phân tích tác động…' : 'Đang tìm quan hệ…'
    const limits = path === 'graph/path' ? {} : { limit_edges: 40 }
    const data = await post(path, { ...limits, ...body, cursor }).catch((err) => {
      if (seq === request) more = previousPage
      if (seq === request) report({}, 'Không tải được quan hệ. Vui lòng thử lại.')
      throw err
    })
    if (seq !== request) return
    more = previousPage
    remember()
    if (!key && (filters.kind || filters.source || filters.relation || filters.hidden.size)) {
      filters = { hidden: new Set() }
      toast('Đã hiện mọi nút để xem đủ kết quả phân tích.')
    }
    if (key) delete model.analysis
    else {
      if (!cursor || !model.analysis) model.analysis = new Set()
      for (const edge of data.edges) model.analysis.add(edge.id)
      if (!model.analysis.size) delete model.analysis
    }
    const fresh = model.nodes.size === 1
    const additions = data.nodes.filter((n) => !model.nodes.has(n.id))
    mergeGraph(model, data, anchor)
    for (const link of data.personal_edges ?? []) privateLinks.set(link.id, link)
    if (anchor && fresh && model.nodes.size <= 7) arrange(model, anchor)
    more = data.next_cursor ? () => graph(path, body, anchor, data.next_cursor) : null
    const count = (page?.count || 0) + data.edges.length
    if (key) expansions.set(key, { count, cursor: data.next_cursor })
    updateExpand()
    const route = data.path
    if (matchMedia('(max-width:720px)').matches) close()
    report(
      data.next_cursor && data.stop_reason === 'edge_limit' ? { ...data, truncated: false } : data,
      route
        ? route.length
          ? route
              .map((id, index) => {
                if (!index) return label(id)
                const edge = data.edges[index - 1]
                return (edge.to_id === id ? ' → ' : ' ← ') + label(id)
              })
              .join('')
          : 'Chưa tìm thấy đường đi'
        : path === 'impact'
          ? 'Tác động · ' +
            (model.analysis?.size || 0) +
            ' quan hệ nhìn thấy · Rủi ro và độ tin cậy chưa xác định. ' +
            data.assessment.message
          : !data.edges.length
            ? 'Chưa có liên kết phù hợp'
            : 'Đã tải ' + count + ' quan hệ của ' + label(anchor),
    )
    draw()
    if (list) return
    if (model.nodes.size <= 11 || !key) fit()
    else {
      // Preserve a readable zoom as the graph grows. The minimap shows all branches.
      viewport.zoom = Math.max(viewport.zoom, 0.65)
      const origin = model.nodes.get(anchor)
      viewport.x = -(origin.x + 102) * viewport.zoom
      viewport.y = -(origin.y + 34) * viewport.zoom
      transform()
      if (additions.length) {
        const first = additions[0].id
        status.append(btn('Đến nút mới', 'scan-eye', () => fit(first)))
        for (const n of additions) {
          plane.querySelector('[data-id="' + CSS.escape(n.id) + '"]')?.classList.add('added')
        }
      }
    }
  }
  async function path(id) {
    const from = pathStart
    pathStart = null
    return graph('graph/path', { from_id: from, to_id: id, max_hops: 6, ...options() }, from)
  }
  async function inspect(id, edge = false, known, citation = false) {
    if (edge && privateLinks.has(id)) return inspect(privateLinks.get(id).from_id)
    if (!dashboard.hidden) canvasMode()
    if (pathStart && !edge) return path(id)
    const seq = ++inspection
    request++
    const link = edge && model.edges.get(id)
    const preview = !edge && (known || model.nodes.get(id))
    const data = preview
      ? { nodes: [preview], edges: [] }
      : await post(
          'inspect',
          edge
            ? { edge_ids: [id], endpoints: link ? [link.from_id, link.to_id] : undefined }
            : { resource_ids: [id] },
        ).catch((err) => {
          if (edge && link && err.code === 'INVALID_REQUEST') return post('inspect', { edge_ids: [id] })
          throw err
        })
    if (seq !== inspection) return
    const item = edge ? data.edges[0] : data.nodes[0]
    if (!item) return report(data, 'Chưa đọc được bằng chứng')
    const existing = !edge && model.nodes.has(id)
    if (!edge && !existing) remember()
    mergeGraph(model, data, selected)
    stage.querySelector('.empty')?.remove()
    if (!edge) selected = id
    else selected = undefined
    const next = !edge && expansions.get(JSON.stringify(expansion(id)))?.cursor
    more = next ? () => graph('graph/expand', expansion(id), id) : null
    report(data)
    const dismiss = btn(
      'Đóng chi tiết',
      'x',
      () => {
        close()
        plane.querySelector('.chosen,.active')?.focus()
      },
      'bare',
      true,
    )
    scopePanel.hidden = true
    if (!citation) chat.panel.hidden = true
    details.hidden = false
    details.scrollTop = 0
    details.replaceChildren(
      box('line', el('small', 'section', edge ? 'Quan hệ' : 'Chi tiết đối tượng'), dismiss),
      el(
        'h2',
        '',
        edge ? label(item.from_id) + ' → ' + item.relation + ' → ' + label(item.to_id) : item.name,
      ),
    )
    details.onkeydown = (e) => {
      if (e.key === 'Escape') dismiss.click()
    }
    if (!edge && !visible.nodes.has(id) && !visibleGraph(model, filters).nodes.has(id)) {
      filters = { hidden: new Set() }
      draw()
    } else if (existing && !list) {
      repaint()
      plane.querySelector('.chosen')?.classList.remove('chosen')
      plane.querySelector('[data-id="' + CSS.escape(id) + '"]')?.classList.add('chosen')
      picker.value = id
      chat.sync()
      paintMap()
    } else draw()
    dismiss.focus()
    if (!edge) {
      const pin = sources.find((s) => s.source_id === item.source_id)
      const change = select(
        [
          ['change', 'Thay đổi chung'],
          ['type', 'Kiểu dữ liệu'],
          ['write', 'Logic ghi'],
          ['label', 'Nhãn'],
        ],
        'change',
        'Kiểu thay đổi',
      )
      details.append(
        el(
          'small',
          '',
          item.kind +
            ' · ' +
            source(item.source_id) +
            (pin ? ' · r' + pin.published_revision : '') +
            ' · ' +
            ({ complete: 'Đầy đủ', partial: 'Một phần' }[pin?.coverage] || 'Chưa xác minh'),
        ),
        box(
          'row',
          btn(
            model.nodes.get(id).pinned ? 'Bỏ ghim nút' : 'Ghim nút',
            null,
            () => pinNodes([id], !model.nodes.get(id).pinned),
            'pin-node',
          ),
          btn('Ẩn nút', 'minus', () => hideNodes([id])),
        ),
        btn('Hỏi AI toàn đồ thị', 'layers', () => chat.show()),
        btn('Hỏi AI về nút này', 'square-pen', () => chat.show(item)),
        item.kind === 'table' ? btn('Xem Business Rule', 'workflow', () => chat.rules(item)) : '',
        box('row', directions, filter, hops),
        box(
          'row',
          btn('Mở rộng', 'git-fork', () => graph('graph/expand', expansion(id), id), 'primary expand'),
          change,
          btn('Tác động', 'activity', () =>
            graph('impact', { resource_id: id, change_type: change.value, depth: 3, ...options(), direction: directions.value === 'auto' ? 'in' : directions.value }, id),
          ),
        ),
        box(
          'row',
          btn('Tìm đường', 'route', () => {
            pathStart = id
            report({}, 'Chọn nút đích hoặc tìm trong ô tìm kiếm')
            close()
            search.focus()
          }),
          btn('Thu gọn', 'minus', () => {
            remember()
            model = { nodes: new Map([[id, model.nodes.get(id)]]), edges: new Map() }
            marked.clear()
            filters = { hidden: new Set() }
            expansions.clear()
            more = null
            updateExpand()
            report()
            draw()
            fit()
          }),
        ),
      )
    } else
      details.append(
        el(
          'b',
          '',
          (['declaration', 'markdown', 'structure', 'contains', 'manifest', 'explicit'].includes(item.method)
            ? 'Trực tiếp'
            : item.method === 'ast' ? 'Phân tích tĩnh' : 'Suy luận') +
            ' · ' +
            item.method +
            ' · ' +
            Math.round(item.confidence * 100) +
            '%',
        ),
      )
    updateExpand()
    const proof = box('notes proof', el('h3', '', 'Bằng chứng'))
    const jump = (section) => {
      section.scrollIntoView({ block: 'nearest' })
      section.tabIndex = -1
      section.focus({ preventScroll: true })
    }
    const shortcuts = box(
      'shortcuts',
      btn('Bằng chứng', 'file-text', () => jump(proof), 'bare'),
    )
    if (edge || !ctx.personal) shortcuts.hidden = true
    details.append(shortcuts, proof)
    function showProof(record) {
      proof.replaceChildren(el('h3', '', 'Bằng chứng'))
      for (const e of [...(edge ? [] : [record]), ...(record.evidence || [])]) {
        proof.append(
          el('small', '', source(e.source_id) + ' · ' + evidence(e)),
          e.excerpt ? el('blockquote', '', e.excerpt) : el('small', '', 'Không có đoạn trích.'),
        )
      }
    }
    const deferred =
      preview &&
      !['document', 'section'].includes(item.kind) &&
      ctx.available.some((s) => s.source_id === item.source_id && s.provider === 'servicenow')
    if (preview && !item.excerpt) {
      const load = btn('Tải bằng chứng', 'file-text', loadProof)
      async function loadProof() {
        load.disabled = true
        load.textContent = 'Đang tải…'
        try {
          const result = await post('inspect', { resource_ids: [id] })
          if (seq !== inspection) return
          if (result.nodes[0]) showProof(result.nodes[0])
          else proof.replaceChildren('Chưa đọc được bằng chứng.')
        } finally {
          load.disabled = false
          load.textContent = 'Tải lại bằng chứng'
        }
      }
      proof.append(load)
      if (!deferred) void run(loadProof)()
    } else {
      showProof(item)
    }
    if (warning(data)) details.append(el('small', '', warning(data)))
    if (!edge && ctx.personal) {
      if (ctx.available.some((s) => s.source_id === item.source_id && s.provider === 'servicenow')) {
        const comparison = box('notes')
        const changes = box(
          'notes changes',
          btn('So sánh Update Set', 'history', async () => {
            const work = await api('/developer-context', {
              body: { snapshot_id, source_id: item.source_id, resource_id: id },
            })
            if (seq !== inspection) return
            const show = (u) => {
              comparison.replaceChildren(
                el('small', '', 'Hiện hành · ' + work.current),
                el('small', '', u.captured ? 'Bản ghi nhận · ' + u.captured : 'Chỉ tham chiếu bản hiện hành'),
                el('small', '', u.baseline ? 'Bản nền · ' + u.baseline : 'Chưa có bằng chứng về bản nền'),
              )
              for (const [name, changes] of [
                ['Bản ghi nhận', u.changes],
                ['Bản nền', u.baseline_changes],
              ]) {
                if (!changes) continue
                comparison.append(el('b', '', name + ' → hiện hành'))
                if (!changes.length)
                  comparison.append(el('small', '', 'Không thấy khác biệt trên các trường có thể so sánh.'))
                for (const d of changes)
                  comparison.append(el('b', '', d.field), el('blockquote', '', d.before + ' → ' + d.after))
              }
            }
            comparison.previousElementSibling?.matches('select') && comparison.previousElementSibling.remove()
            if (!work.updates.length)
              return comparison.replaceChildren('Chưa có bản ghi nhận được phép so sánh.')
            const sets = select(
              work.updates.map((u) => [u.update_set_id, u.update_set_id]),
              null,
              'Update Set',
            )
            sets.onchange = () => show(work.updates.find((u) => u.update_set_id === sets.value))
            comparison.before(sets)
            show(work.updates[0])
          }),
          comparison,
        )
        details.append(changes)
        shortcuts.append(btn('Update Set', 'history', () => jump(changes), 'bare'))
      }
      const notes = box('notes')
      shortcuts.append(btn('Riêng tư', 'notebook-pen', () => jump(notes), 'bare'))
      details.append(el('h3', '', 'Riêng tư'), notes)
      const refresh = async () => {
        const overlay = await post('contexts/compose', { resource_id: id })
        const all = overlay.annotations
        if (seq !== inspection) return
        for (const [key, link] of privateLinks)
          if (link.from_id === id || link.to_id === id) privateLinks.delete(key)
        for (const a of all) {
          if (a.kind !== 'my_link' || ![a.from_id,a.to_id].includes(id)) continue
          const key = 'personal/' + a.annotation_id
          privateLinks.set(key, {id:key, from_id:a.from_id, to_id:a.to_id, relation:'my_link', private:true})
        }
        draw()
        const text = Object.assign(el('textarea'), { placeholder: 'Thêm ghi chú riêng', maxLength: 2000 })
        const add = async (kind, extra = {}) => {
          await api('/annotations', {
            body: {
              snapshot_id,
              kind,
              ...(kind === 'my_link' ? { from_id: id } : { target_id: id }),
              ...extra,
            },
          })
          await refresh()
        }
        notes.replaceChildren(
          text,
          box(
            'row',
            btn('Ghi chú', 'plus', () => text.value.trim() && add('note', { text: text.value.trim() })),
            btn('Đánh dấu', 'bookmark', () => add('bookmark')),
          ),
        )
        if (model.nodes.size > 1) {
          const dest = select(
            [...model.nodes.values()].filter((n) => n.id !== id).map((n) => [n.id, n.name]),
            null,
            'Đích liên kết',
          )
          notes.append(
            box(
              'row',
              dest,
              btn('Liên kết riêng', 'link-2', () => add('my_link', { to_id: dest.value })),
            ),
          )
        }
        if (overlay.truncated) notes.append(el('small', '', 'Đã rút gọn ngữ cảnh riêng theo giới hạn token.'))
        for (const f of overlay.files) {
          const file = el(
            'details',
            '',
            el('summary', '', f.name + ' · Tạm thời'),
            el('blockquote', '', f.text),
          )
          const remaining = Date.parse(f.expires_at) - Date.now()
          if (remaining > 0) {
            notes.append(file)
            const timer = setTimeout(() => file.remove(), remaining)
            ctx.signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
          }
        }
        for (const a of all.filter((a) => [a.target_id, a.from_id, a.to_id].includes(id))) {
          const endpoint = '/annotations/' + a.annotation_id
          const action = async (edit) => {
            const current = await api(endpoint)
            const changed = edit && prompt('Sửa ghi chú', current.text)
            if (edit && !changed) return
            await api(endpoint, {
              method: edit ? 'PATCH' : 'DELETE',
              headers: { 'If-Match': current.etag },
              body: edit ? { snapshot_id, kind: 'note', target_id: id, text: changed } : undefined,
            })
            await refresh()
          }
          notes.append(
            box(
              'line entry',
              a.text || (a.to_id ? label(a.from_id) + ' → ' + label(a.to_id) : 'Đã đánh dấu'),
              a.kind === 'my_link' && btn('Mở đầu kia', 'arrow-up-right',
                () => inspect(a.from_id === id ? a.to_id : a.from_id), 'bare'),
              a.text && btn('Sửa', 'square-pen', () => action(true), 'bare', true),
              btn('Xóa', 'trash-2', () => action(false), 'bare', true),
            ),
          )
        }
      }
      if (deferred) notes.append(btn('Mở ghi chú riêng', 'notebook-pen', refresh))
      else await refresh()
    }
  }
  report(snapshot)
  if (view) {
    for (let i = 0; i < view.resource_ids.length; i += 20) {
      const resource_ids = view.resource_ids.slice(i, i + 20)
      const data = await post('inspect', { resource_ids })
      if (data.nodes.length !== resource_ids.length) throw Error('Không thể mở đủ các nút đã lưu.')
      mergeGraph(model, data)
    }
    for (const p of view.positions || []) {
      const n = model.nodes.get(p.resource_id)
      if (n) Object.assign(n, { x: p.x, y: p.y })
    }
    for (let i = 0; i < view.resource_ids.length; i += 20) {
      const data = await post('graph/expand', {
        root_ids: view.resource_ids.slice(i, i + 20),
        depth: 1,
        ...options(),
      })
      mergeGraph(model, { nodes: [], edges: data.edges })
    }
    draw()
  } else {
    empty()
    if (sources.length) return overview(undefined, ctx.focusTable)
  }
  signal.throwIfAborted()
}

export function ruleIntent(question, node) {
  const text = question.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd')
  if (/^(?:(?:co |tong cong co )?bao nhieu|how many|dem|so luong) (active )?(business rules?|quy tac nghiep vu)( dang bat| dang hoat dong| active)?[?.!]*$/.test(text.trim())) return
  if (!/\b(?:business\s*rules?|rules?|quy tac)\b/.test(text)) return
  // Prefer an explicit table over prepositions. After accent folding,
  // "tôi" (I) and "tới" (to) are identical.
  const table = text.match(/\b(?:bang|table|tren|on|for|affecting|affect)\s+(?:bang\s+|table\s+)?[\x60"']?([a-z_]\w*)/)?.[1]
    || text.match(/\b(incident|task|problem|change_request|sc_task|sc_req_item|sc_request|cmdb_ci)\b/)?.[1]
    || text.match(/\b(?:den|anh huong toi|tac dong toi|cho|cua)\s+[\x60"']?([a-z_]\w*)/)?.[1]
    || text.match(/^\s*([a-z_]\w*)\s+business\s*rules?\b/)?.[1]
  const explicit = table && !['cac','list','all','the','nao','nay','this','co'].includes(table) && table
  const selected = node?.kind === 'table' && node
  if (selected && (!explicit || explicit === selected.name.toLowerCase()))
    return { table: selected.name, table_id: selected.id }
  if (explicit) return { table: explicit }
}

// A scenario can need both a configuration lookup and document evidence.
export function transferIntent(question) {
  const text = question.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replaceAll('đ', 'd')
  const table = text.match(/\b(incident|task|problem|change_request|sc_task|sc_req_item|sc_request)\b/)?.[1]
  if (table && /\b(?:chuyen|dieu chuyen|luan chuyen) (?:tu |qua |sang )?nhom\b|\bfrom group .{1,50} to group\b/.test(text))
    return { table, field: 'assignment_group' }
}

export function excerptTitle(hit) {
  if (hit.kind !== 'section') return hit.name
  // A Setext heading may have been indexed as the first line of the body.
  return hit.excerpt.match(/^([^\n]{1,160})\n(?:={3,}|-{3,})[ \t]*(?:\n|$)/)?.[1] || hit.name
}

export async function fieldDependencies(post, intent, sourceIds) {
  const { table, field } = intent
  const rules = await post('graph/rules', { table, ...(intent.table_id ? {table_id:intent.table_id} : {}) })
  const tables = rules.items.filter(n => n.category === 'table' && sourceIds.includes(n.source_id))
  if (tables.length !== 1 || (!intent.table_id && rules.items.filter(n => n.category === 'table').length !== 1))
    return { tables }
  const root = tables[0]
  const [lookup, ancestors] = await Promise.all([
    post('search', { mode: 'ranked', query: field, metadata_only: true, limit: 100,
      filters: { kinds: ['field'], source_ids: [root.source_id] } }),
    post('graph/expand', { root_ids: [root.id], direction: 'out', relations: ['extends'], depth: 1, limit_edges: 20 }),
  ])
  const parents = []
  const issues = new Set()
  const track = (step, page) => {
    if (page.partial || page.truncated) issues.add(step + ':' + (page.stop_reason || 'partial_coverage'))
  }
  track('rules',rules)
  track('lookup',lookup)
  const byName = name => lookup.items.filter(n => n.kind === 'field' && n.source_id === root.source_id &&
    n.name.toLowerCase() === name.toLowerCase() + '.' + field)
  let fields = byName(table)
  let current = root, links = ancestors
  while (true) {
    track('inheritance',links)
    const next = links.nodes.filter(n => n.kind === 'table' && n.source_id === root.source_id &&
      links.edges.some(e => e.from_id === current.id && e.to_id === n.id && e.relation === 'extends'))
    if (links.next_cursor || next.length > 1 || parents.length >= 16 ||
        next.some(n => n.id === root.id || parents.some(p => p.id === n.id))) {
      issues.add('inheritance:ambiguous_or_limited')
      break
    }
    if (!next.length) break
    current = next[0]
    parents.push(current)
    if (!fields.length) fields = byName(current.name)
    links = await post('graph/expand', {root_ids:[current.id],direction:'out',relations:['extends'],depth:1,limit_edges:20})
  }
  if (fields.length !== 1 || lookup.next_cursor)
    return { tables, missing: true }
  const target = fields[0]
  const applicable = new Map(rules.items.filter(r => r.source_id === root.source_id &&
    (r.category === 'direct' || r.category === 'parent')).map(r => [r.id, r]))
  const matches = new Map()
  let cursor, pages = 0
  do {
    const page = await post('graph/expand', { root_ids:[target.id], direction:'in', depth:1,
      relations:['reads','writes'], limit_edges:40, cursor })
    for (const edge of page.edges) {
      const rule = applicable.get(edge.from_id)
      if (!rule || edge.to_id !== target.id || !['reads','writes'].includes(edge.relation)) continue
      if (!matches.has(rule.id)) matches.set(rule.id, { ...rule, relations:new Set() })
      matches.get(rule.id).relations.add(edge.relation)
    }
    cursor = page.next_cursor
    if (!cursor || !['token_limit','edge_limit','node_limit'].includes(page.stop_reason)) track('dependencies',page)
  } while (cursor && ++pages < 48)
  if (cursor) issues.add('dependencies:page_limit')
  const rows = [...matches.values()].sort((a,b) => Number(b.active === true) - Number(a.active === true) ||
    Number(b.category === 'direct') - Number(a.category === 'direct'))
  return { tables, target, rows, parents, partial: !!issues.size, reasons:[...issues] }
}

// Summarize only patterns supported by the current rule's visible code and
// conditions. Unknown code stays available verbatim for inspection.
export function fieldEffect(field, record) {
  const evidence = record ? [record, ...(record.evidence || [])] : []
  const values = key => evidence.filter(p => p.locator?.includes('#' + key + '@')).map(p => p.excerpt || '')
  const script = values('script').join('\n')
  const condition = [...values('condition'), ...values('filter_condition')].join('\n')
  const facts = []
  if (values('action_update').includes('false')) facts.push('Rule không bật cho thao tác cập nhật.')
  if (values('abort_action').includes('true')) facts.push('Rule có cấu hình chặn thao tác khi thỏa điều kiện.')
  for (const template of values('template')) {
    const names = [...template.matchAll(/(?:[^^]|\^\^)+/g)].map(m => /^([a-z_][a-z_0-9]*)=/.exec(m[0])?.[1]).filter(Boolean)
    if (names.length) facts.push('Các trường được gán bằng cấu hình khi rule chạy gồm ' + [...new Set(names)].join(', ') + '.')
  }
  if (field === 'assignment_group' && condition.includes('assigned_toISNOTEMPTY') &&
      condition.includes('assignment_groupVALCHANGES') && condition.includes('assignment_groupISNOTEMPTY') &&
      script.includes('sys_user_grmember') && script.includes('current.assigned_to') &&
      script.includes('current.assignment_group') && /if\s*\(\s*!\w+\.hasNext\(\)\s*\)\s*\{[^;]*;\s*current\.setAbortAction\(true\)/.test(script))
    facts.push('Nếu đã có người xử lý và nhóm mới không rỗng, việc lưu có thể bị chặn khi người đó không thuộc nhóm mới.')
  if (condition.includes('current.' + field + '.changes()')) {
    const counter = script.match(/\bcurrent\.(\w+)\s*(?:\+=\s*1\b|\+\+)\s*;/)
    if (counter) facts.push('Khi trường thay đổi, rule có lệnh tăng ' + counter[1] + ' thêm 1.')
    else facts.push('Điều kiện kiểm tra thay đổi của ' + field + '.')
  }
  if (field === 'assignment_group' && condition.includes('assignment_groupISEMPTY') &&
      condition.includes('assigned_toISEMPTY') && condition.includes('cmdb_ciCHANGESFROM') &&
      condition.includes('service_offeringCHANGESFROM') &&
      /current\.assignment_group\s*=\s*current\.cmdb_ci\[/.test(script) &&
      /current\.assignment_group\s*=\s*current\.service_offering\[/.test(script))
    facts.push('Có thể tự điền nhóm từ CI hoặc Service Offering khi nhóm và người xử lý còn trống và điều kiện thay đổi CI hoặc dịch vụ thỏa mãn.')
  const events = /if\s*\(\s*!current\.(\w+)\.nil\(\)\s*&&\s*current\.\1\.changes\(\)\s*\)\s*\{\s*gs\.eventQueue\(\s*["']([\w.]+)["']/g
  for (const m of script.matchAll(events))
    if (m[1] === field) facts.push('Nếu giá trị mới không rỗng và đã thay đổi, mã đưa sự kiện ' + m[2] + ' vào hàng đợi.')
  return { facts, evidence: evidence.filter(p => p.excerpt && /#(?:script|condition|filter_condition|template|abort_action)@/.test(p.locator)) }
}

export function assistant({ post, signal, sources, personalIds = [], serviceIds, manageSources, sourceName, warning, current, open, onHide, locate, pick, upload }) {
  const panel = el('aside', 'assistant')
  panel.hidden = true
  panel.setAttribute('aria-label', 'Hỏi đáp theo nguồn')
  const log = box('conversation')
  log.setAttribute('role', 'log')
  const scope = box('ask-scope')
  const suggestions = box('suggestions')
  const input = el('input')
  input.placeholder = 'Hỏi về dữ liệu trong phạm vi này…'
  input.setAttribute('aria-label', 'Câu hỏi')
  input.maxLength = 600
  let pinned, previous, busy = false
  const toggle = btn('Hỏi AI', 'square-pen', () => panel.hidden || pinned ? show() : hide(), 'primary')
  function hide() {
    panel.hidden = true
    onHide()
    toggle.focus()
  }
  function show(node) {
    open()
    if (node?.id !== pinned?.id) previous = undefined
    pinned = node
    panel.hidden = false
    sync()
    if (sources.length) input.focus()
    else log.querySelector('button').focus()
    log.scrollTop = log.scrollHeight
  }
  function sync() {
    scope.replaceChildren(icon('layers'), el('span', 'grow', pinned
      ? 'Chỉ nút · ' + pinned.name : 'Toàn đồ thị · ' + sources.length + ' nguồn'))
    if (sources.length) input.placeholder = pinned ? 'Hỏi về nút này…' : 'Hỏi trên toàn đồ thị…'
    if (sources.length && !busy) scope.append(pinned
      ? btn('Toàn đồ thị', 'layers', () => show())
      : btn('Chọn nguồn', 'settings-2', pick, 'bare'))
    suggestions.replaceChildren()
    const node = pinned || current()
    if (!pinned && !busy && sources.length)
      suggestions.append(btn('Tổng quan', 'layers', () => ask('Đồ thị có bao nhiêu nút?')))
    if (!node || busy) return
    if (node.kind === 'table') suggestions.append(btn('Business Rule', 'workflow', () => rules(node)))
    if (!pinned) suggestions.append(btn('Hỏi về ' + node.name, 'network', () => show(node)))
    else suggestions.append(
      btn('Tóm tắt', 'file-text', () => ask('Nút này có nội dung gì?')),
      btn('Quan hệ trực tiếp', 'git-fork', () => ask('Nút này liên kết với những gì?', true)),
    )
  }
  const send = btn('Gửi câu hỏi', 'arrow-up-right', () => ask(input.value), 'primary', true)
  const reset = btn('Cuộc trò chuyện mới', 'plus', () => {
    previous = pinned = undefined
    log.replaceChildren()
    sync()
    input.focus()
  }, 'bare', true)
  if (!sources.length) {
    input.disabled = send.disabled = reset.disabled = true
    input.placeholder = 'Chọn nguồn trước khi hỏi…'
    log.append(box('chat-empty',
      el('h3', '', 'Chưa có nguồn để hỏi'),
      el('p', 'muted', 'Chọn nguồn trong phạm vi hoặc tải tài liệu riêng để tra cứu. Bạn có thể xem trích đoạn ngay cả khi mô hình AI đang tắt.'),
      btn('Chọn phạm vi', 'settings-2', pick, 'primary'),
      btn('Mở tài liệu riêng', 'upload', upload),
    ))
  }
  panel.append(
    box('line', el('h3', 'grow', 'Hỏi AI'), reset, btn('Đóng trò chuyện', 'x', hide, 'bare', true)),
    scope, log, suggestions, box('composer', input, send),
  )
  input.onkeydown = run(async (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault()
      await ask(input.value)
    }
  })
  panel.onkeydown = (e) => { if (e.key === 'Escape') hide() }

  function rules(node) {
    show(node)
    return ask('Các Business Rule nào ảnh hưởng đến bảng ' + node.name + '?', false,
      { table: node.name, table_id: node.id })
  }
  async function answerRules(intent, answer, reply) {
    const data = await post('graph/rules', intent)
    signal.throwIfAborted()
    const tables = data.items.filter((r) => r.category === 'table')
    const notice = warning({ warnings: data.warnings })
    if (notice) reply.append(el('small', '', notice))
    if (data.partial || data.truncated) reply.append(el('small', '',
      data.truncated ? 'Đã chạm giới hạn 500 mục. Số liệu chỉ tính các mục hiển thị.' : 'Nguồn mới có dữ liệu một phần.'))
    if (tables.length !== 1) {
      answer.textContent = tables.length ? 'Có nhiều bảng trùng tên. Chọn nguồn để xem rule.'
        : 'Chưa tìm thấy bảng ' + intent.table + ' trong phạm vi đọc. Kiểm tra nguồn và quyền đọc.'
      for (const t of tables) reply.append(btn(t.name + ' · ' + sourceName(t.source_id), 'database',
        () => rules({ ...t, kind: 'table' }), 'citation'))
      return
    }
    const table = tables[0]
    const direct = data.items.filter((r) => r.category === 'direct')
    const enabled = direct.filter((r) => r.active === true)
    const disabled = direct.filter((r) => r.active === false)
    const unknown = direct.filter((r) => r.active == null)
    answer.textContent = 'Trong phạm vi đọc, ' + table.name + ' có ' + enabled.length +
      ' Business Rule đang bật gắn trực tiếp' + (disabled.length ? ', ' + disabled.length + ' đã tắt' : '') +
      (unknown.length ? ', ' + unknown.length + ' chưa rõ trạng thái' : '') +
      '. Rule thực sự chạy còn tùy thao tác và điều kiện.'
    reply.append(btn(table.name + ' · ' + sourceName(table.source_id), 'database', () => locate(table.id), 'citation'))
    function group(title, items, expanded = false) {
      if (!items.length) return
      const section = el('details', 'rules', el('summary', '', title + ' (' + items.length + ')'))
      section.open = expanded
      for (const r of items) {
        const suffix = r.active == null ? ' · Chưa rõ trạng thái' : r.active ? '' : ' · Đã tắt'
        section.append(btn(r.name + suffix, 'arrow-up-right', () => locate(r.id), 'citation'))
      }
      reply.append(section)
    }
    const parents = data.items.filter((r) => r.category === 'parent')
    for (const parent of new Set(parents.map((r) => r.target))) {
      const rows = parents.filter((r) => r.target === parent)
      group('Bảng cha ' + parent + ' · ' + rows.filter((r) => r.active).length + ' đang bật, có thể áp dụng', rows)
    }
    group('Tham chiếu bảng, có thể trùng rule trực tiếp', data.items.filter((r) => r.category === 'reference'))
    group('Trực tiếp, đã tắt hoặc chưa rõ', [...disabled, ...unknown])
    group('Trực tiếp, đang bật', enabled, true)
  }
  async function answerField(intent, answer, reply) {
    const ids = sources.filter(s => serviceIds.includes(s.source_id)).map(s => s.source_id)
    if (!ids.length) {
      answer.textContent = 'Chưa có nguồn ServiceNow trong phạm vi đọc. Chọn nguồn chứa bảng ' + intent.table + ' hoặc xác minh quyền đọc.'
      reply.append(btn('Chọn nguồn', 'settings-2', pick), btn('Nguồn dữ liệu', 'database', manageSources))
      return
    }
    answer.textContent = 'Đang kiểm tra quan hệ của ' + intent.table + '.' + intent.field + '…'
    const requested = intent.fields ?? [intent.field]
    const report = ids.length === 1 ? await post('graph/analyze', {
      source_id: ids[0], table: intent.table, fields: requested, detail: 'evidence', depth: 1, max_tokens: 12000
    }) : null
    const data = report ? {
      target: report.fields.length ? { ...report.fields[0], source_id: ids[0] } : null,
      tables: report.lineage, missing: !report.fields.length, partial: report.partial,
      rows: report.objects.filter(o => o.kind === 'business_rule').map(o => ({
        ...o, target: o.table, category: o.inherited ? 'parent' : 'direct',
        relations: new Set(o.links.filter(e => report.fields.some(f => f.name === e.field)).map(e => e.relation))
      }))
    } : await fieldDependencies(post, intent, ids)
    signal.throwIfAborted()
    if (!data.target) {
      if (data.tables.length && !data.missing) {
        answer.textContent = 'Chọn nguồn chứa bảng ' + intent.table + ' để phân tích riêng.'
        for (const t of data.tables) reply.append(btn(sourceName(t.source_id), 'database', async () => {
          if (busy) return
          await ask('Tác động của ' + intent.table + '.' + intent.field + '?', false, { field: intent.field, table: intent.table, table_id: t.id })
        }))
      } else {
        answer.textContent = data.missing
          ? 'Chưa xác định được trường ' + intent.field + ' trên ' + intent.table + ' hoặc bảng cha. Kiểm tra đồng bộ bảng và trường.'
          : 'Chưa thấy bảng ' + intent.table + ' trong các nguồn ServiceNow được đọc.'
        reply.append(btn('Kiểm tra nguồn', 'database', manageSources))
      }
      return
    }
    const { target, rows } = data
    const enabled = rows.filter(r => r.active === true)
    const direct = enabled.filter(r => r.category === 'direct').length
    const parent = enabled.length - direct
    const resolved = report?.fields ?? [target]
    const names = resolved.map(f => f.name.split('.').at(-1))
    const missing = requested.filter(name => !names.includes(name))
    if (missing.length) reply.append(el('small', '', 'Chưa phân tích được ' + missing.join(', ') + '.'))
    answer.textContent = rows.length
      ? 'Đổi ' + names.join(', ') + ' trên ' + intent.table + ' liên quan đến ' + enabled.length +
        ' Business Rule đang bật (' + direct + ' trực tiếp, ' + parent + ' từ bảng cha).'
      : 'Chưa tìm thấy Business Rule đọc hoặc ghi trường này trong phần đồ thị đã kiểm tra.'
    for (const field of resolved)
      reply.append(btn(field.name + ' · ' + sourceName(target.source_id), 'database', () => locate(field.id), 'citation'))
    if (data.partial) reply.append(el('small', '', 'Chưa kiểm tra được toàn bộ quan hệ. Kết quả có thể thiếu.'))
    for (const o of report?.objects || []) {
      if (o.kind !== 'business_rule') reply.append(btn(o.kind + ' · ' + o.name, 'arrow-up-right', () => locate(o.id), 'citation'))
    }
    if (!rows.length) return
    const details = new Map()
    if (report) for (const o of rows) {
      details.set(o.id, { evidence: o.evidence.map(e => ({
        locator: e.locator, excerpt: e.text ?? o.values[e.locator.split('#').at(-1).split('@')[0]]
      })).filter(e => e.excerpt) })
    }
    // Keep conditions and script together. Each rule gets its own token
    // budget so a long script cannot displace another rule's conditions.
    let incomplete = !report && enabled.length > 6
    for (let i = 0; !report && i < Math.min(6, enabled.length); i += 2) {
      await Promise.all(enabled.slice(i, i + 2).map(async rule => {
        const inspected = await post('inspect', { resource_ids: [rule.id] })
        signal.throwIfAborted()
        const n = inspected.nodes.find(item => item.id === rule.id && item.source_id === target.source_id)
        if (n) details.set(n.id, n)
        if (!n || inspected.truncated) incomplete = true
      }))
    }
    if (incomplete) reply.append(el('small', '', 'Chỉ phân tích tối đa 6 rule đang bật. Một số đoạn mã hoặc điều kiện có thể bị thiếu.'))
    for (const rule of rows) {
      const record = details.get(rule.id)
      const effects = names.map(name => fieldEffect(name, record))
      const facts = new Set(effects.flatMap(e => e.facts))
      const evidence = effects[0].evidence
      const label = rule.active === true ? '' : rule.active === false ? ' · Đã tắt' : ' · Chưa rõ trạng thái'
      const item = box('effect-item', btn(rule.name, 'arrow-up-right', () => locate(rule.id), 'citation'),
        el('small', '', rule.target + ' · ' + [...rule.relations].map(r => r === 'writes' ? 'Ghi' : 'Đọc').join(' và ') + label))
      for (const fact of facts) item.append(el('p', '', fact))
      if (evidence.length) {
        const proof = el('details', '', el('summary', '', 'Xem mã và điều kiện'))
        for (const p of evidence) proof.append(el('small', '', p.locator), el('blockquote', '', p.excerpt))
        item.append(proof)
      }
      reply.append(item)
    }
    reply.append(el('small', '', 'Đây là phân tích Business Rule từ mã và cấu hình. Rule thực tế còn phụ thuộc điều kiện chạy và việc lưu thành công.'))
  }
  async function ask(text, relations = false, target) {
    const question = text.trim()
    if (!sources.length || busy || !question) return
    const node = pinned
    const last = previous?.id === node?.id ? previous?.question : undefined
    busy = send.disabled = reset.disabled = true
    if (text === input.value) input.value = ''
    sync()
    const answer = el('p', '', 'Đang tìm bằng chứng…')
    const reply = box('reply', answer)
    log.append(box('question', el('small', '', node ? node.name : 'Toàn đồ thị'), question), reply)
    log.scrollTop = log.scrollHeight
    try {
      const normalized = question.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replaceAll('đ', 'd')
        .replace(/[?.!]+$/, '').replace(/\s+/g, ' ')
      if (!node && /^(?:(?:tong quan|tom tat) (?:toan bo |toan )?(?:do thi|graph)|(?:(?:toan bo |toan )?(?:do thi|graph) )?(?:co bao nhieu|bao nhieu|dem|so luong|tong so) (?:nut|nodes?)(?: (?:trong|tren) (?:toan bo |toan )?(?:do thi|graph))?)$/.test(normalized)) {
        previous = undefined
        const data = await post('overview', {})
        signal.throwIfAborted()
        const total = data.items.reduce((sum, group) => sum + group.count, 0)
        answer.textContent = (data.truncated ? 'Phần đã kiểm tra có ' : 'Trong phạm vi được đọc có ') +
          total.toLocaleString('vi-VN') + ' nút từ ' + data.items.length + ' nguồn.'
        const notice = warning(data)
        if (notice) reply.append(el('small', 'muted', notice))
        for (const group of data.items)
          reply.append(el('small', '', sourceName(group.source_id) + ' · ' + group.count.toLocaleString('vi-VN') + ' nút'))
        return
      }
      const transfer = !node && !target && !relations && transferIntent(question)
      const field = target?.field ? target : !target && !node && !relations && !transfer && fieldIntent(question)
      const review = !target && field && /\b(?:co nen|toi dinh|toi muon|de xuat|trien khai|tu dong|cai thien|rui ro|khuyen nghi|should|recommend\w*|risks?|plan to)\b/.test(normalized)
      if (field && !review) {
        previous = undefined
        await answerField(field, answer, reply)
        return
      }
      const intent = target || (!review && !transfer && !relations && ruleIntent(question, node))
      if (intent) {
        previous = undefined
        await answerRules(intent, answer, reply)
        return
      }
      if (transfer || review) {
        const summary = el('p')
        const rules = el('details', 'rule-details', el('summary', '', 'Xem cấu hình và bằng chứng ServiceNow'))
        reply.append(summary, rules)
        try {
          await answerField(transfer || field, summary, rules)
          signal.throwIfAborted()
        } catch (error) {
          if (signal.aborted) return
          summary.textContent = 'Chưa kiểm tra được cấu hình ServiceNow. ' + error.message
        }
      }
      const data = relations
        ? await post('graph/expand', { root_ids: [node.id], direction: 'both', depth: 1, limit_edges: 8 })
        : await post('evidence', { question, resource_ids: node ? [node.id] : undefined, max_tokens: 3000 })
      signal.throwIfAborted()
      previous = { id: node?.id, question }
      const notice = warning(data)
      if (notice) reply.append(el('small', 'muted', notice))
      if (relations) {
        const names = new Map(data.nodes.map((n) => [n.id, n.name]))
        answer.textContent = data.edges.length ? 'Liên kết tìm thấy' : 'Chưa thấy liên kết trong phạm vi này.'
        for (const edge of data.edges) {
          const target = edge.from_id === node.id ? edge.to_id : edge.from_id
          reply.append(btn([names.get(edge.from_id), edge.relation, names.get(edge.to_id)].join(' → '),
            'network', () => locate(target), 'citation'))
        }
        return
      }
      if (data.aggregate) {
        const { kind, count, active, unknown } = data.aggregate
        answer.textContent = 'Trong phạm vi được đọc có ' + count + ' ' + kindInfo(kind)[0] +
          (active ? ' đang bật' : '') + '.' + (unknown ? ' Chưa xác định trạng thái của ' + unknown + ' đối tượng.' : '')
        reply.append(el('small', 'muted', 'Đếm trực tiếp theo phiên dữ liệu hiện tại.'))
        return
      }
      if (!data.items.length) {
        answer.textContent = 'Chưa có đoạn nguồn phù hợp. Thử tên đối tượng hoặc chọn một nút khác.'
        return
      }
      const passages = data.items.map((hit, i) => {
        const passage = hit.excerpt
        const state = hit.validity
        const personal = personalIds.includes(hit.source_id) ? 'Cá nhân · ' : ''
        const label = state && ({ draft: 'Bản nháp', expired: 'Hết hiệu lực', future: 'Chưa có hiệu lực',
          current: 'Có hiệu lực' + (state.from ? ' từ ' + state.from.split('-').reverse().join('/') : '') })[state.status]
        const link = btn('[' + (i + 1) + '] ' + personal + (label ? label + ' · ' : '') + excerptTitle(hit), 'arrow-up-right', () => locate(hit.id), 'citation')
        const detail = el('details', '', el('summary', '', sourceName(hit.source_id) + ' · ' + (hit.locator || 'Trích đoạn')),
          el('blockquote', '', passage))
        detail.open = !review && (i === 0 || hit.match === 'reference')
        reply.append(link, detail)
        return passage
      })
      answer.textContent = 'Đã tìm thấy nguồn. Đang tổng hợp…'
      log.scrollTop = reply.offsetTop - 64
      try {
        const result = await post('local/answer', { question, previous: last, passages, ticket: data.ticket })
        answer.textContent = result.answer
          ? result.answer + ' [' + result.citation + ']'
          : 'Chưa đủ bằng chứng để kết luận. Bạn có thể kiểm tra các đoạn dưới đây.'
        if (review && result.answer) {
          reply.prepend(el('small', 'muted', 'Phân tích của AI · đối chiếu với nguồn bên dưới'))
          answer.style.whiteSpace = 'pre-line'
        }
        if (!review && result.citation) reply.querySelectorAll(':scope > details:not(.rule-details)').forEach((d, i) =>
          d.open = i + 1 === result.citation || data.items[i]?.match === 'reference')
      } catch (err) {
        if (signal.aborted) return
        answer.textContent = err.code === 'RATE_LIMITED' ? 'AI đang bận. Xem nguồn bên dưới.'
          : ['UNSUPPORTED_CAPABILITY', 'SOURCE_UNAVAILABLE'].includes(err.code)
            ? 'AI cục bộ chưa sẵn sàng. Đây là các đoạn tìm được.'
            : err.message
      }
    } catch (err) {
      if (!signal.aborted) answer.textContent = err.message
    } finally {
      busy = send.disabled = reset.disabled = false
      sync()
      log.scrollTop = reply.offsetTop - 64
    }
  }
  return { panel, toggle, show, sync, rules }
}
