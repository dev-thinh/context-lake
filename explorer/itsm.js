// Positions belong to the snapshot. Filters, the camera and selection never rearrange it.
function openItsm(bundle) {
  const index = new Map(bundle.nodes.map((n) => [n.id, n]))
  const tables = bundle.nodes.filter((n) => n.type === 'table')
  const start = tables.find((n) => n.name === 'incident') || tables[0] || bundle.nodes[0]
  const owner = new Map(tables.map((n) => [n.id, n.id]))
  const anchors = new Map()
  const adjacent = new Map(bundle.nodes.map((n) => [n.id, []]))
  for (const { a, b, type } of bundle.edges) {
    adjacent.get(a).push(b)
    adjacent.get(b).push(a)
    if (type === 'defines') owner.set(b, a)
    if (
      ['applies_to', 'targets', 'governs', 'governs_fields'].includes(type) &&
      index.get(b).type === 'table'
    )
      owner.set(a, b)
    if (index.get(b).type === 'field') {
      const list = anchors.get(a) || []
      if (type === 'writes') list.unshift(b)
      else list.push(b)
      anchors.set(a, list)
    }
  }
  // Prefer the declared table. A reference to an inherited field still points
  // to the original dictionary node, even across clusters.
  for (const [id, fields] of anchors)
    if (!owner.has(id) && owner.has(fields[0])) owner.set(id, owner.get(fields[0]))
  for (let pass = 0; pass < 2; pass++) {
    const next = new Map()
    for (const n of bundle.nodes) {
      if (owner.has(n.id)) continue
      const votes = new Map()
      for (const neighbor of adjacent.get(n.id)) {
        const parent = owner.get(neighbor)
        if (parent) votes.set(parent, (votes.get(parent) || 0) + 1)
      }
      if (votes.size) next.set(n.id, [...votes].sort((a, b) => b[1] - a[1])[0][0])
    }
    for (const [id, parent] of next) owner.set(id, parent)
  }
  const clusters = new Map()
  for (const n of bundle.nodes) {
    const key = owner.get(n.id) || 'other'
    if (!clusters.has(key)) clusters.set(key, { table: index.get(key), members: [] })
    if (n.id !== key) clusters.get(key).members.push(n)
  }
  const turn = Math.PI * 2
  for (const c of clusters.values()) {
    const angles = new Map()
    const fields = c.members.filter((n) => n.type === 'field')
    const others = c.members.filter((n) => n.type !== 'field')
    let radius = 0
    function rings(nodes) {
      let offset = 0
      while (offset < nodes.length) {
        radius += 148
        const count = Math.min(nodes.length - offset, Math.floor((turn * radius) / 150))
        const shift = offset * 2.4
        for (let i = 0; i < count; i++) {
          const angle = (turn * i) / count + shift
          const n = nodes[offset + i]
          angles.set(n.id, angle % turn)
          n.x = radius * Math.cos(angle)
          n.y = radius * Math.sin(angle)
        }
        offset += count
      }
    }
    rings(fields)
    // Give records near each other in the dictionary nearby angular positions.
    const direction = (n) => angles.get(anchors.get(n.id)?.find((id) => angles.has(id))) ?? Infinity
    others.sort((a, b) => direction(a) - direction(b) || a.type.localeCompare(b.type))
    rings(others)
    c.radius = radius + 130
  }
  // Pack circles close to the shared task table, preserving space for every node.
  const packed = []
  for (const c of [...clusters.values()].sort(
    (a, b) => Number(b.table?.name === 'task') - Number(a.table?.name === 'task') || b.radius - a.radius,
  )) {
    let best = Infinity
    c.x = c.y = 0
    for (const p of packed) {
      for (let i = 0; i < 96; i++) {
        const angle = (turn * i) / 96
        const cx = p.x + (p.radius + c.radius) * Math.cos(angle),
          cy = p.y + (p.radius + c.radius) * Math.sin(angle)
        const score = Math.hypot(cx, cy * 1.15)
        if (score >= best || packed.some((q) => Math.hypot(cx - q.x, cy - q.y) < c.radius + q.radius - 0.1))
          continue
        best = score
        c.x = cx
        c.y = cy
      }
    }
    packed.push(c)
    if (c.table) {
      c.table.x = c.x
      c.table.y = c.y
    }
    for (const n of c.members) {
      n.x += c.x
      n.y += c.y
    }
  }

  const colors = { writes: '#c83f54', reads: '#078578', defines: '#347ac4', extends: '#b75c14' }
  const controls = document.createElement('div')
  controls.className = 'section'
  controls.innerHTML =
    '<h3>ITSM · DEV</h3>' +
    '<select id="tablePicker" aria-label="Tới bảng" style="width:100%"><option value="">Tới bảng…</option>' +
    tables.map((n) => '<option value="' + n.id + '">' + esc(n.name) + '</option>').join('') +
    '</select>' +
    '<select id="relationPicker" aria-label="Lọc quan hệ" style="margin:8px 0;width:100%"><option value="">Mọi quan hệ</option>' +
    [...new Set(bundle.edges.map((e) => e.type))]
      .sort()
      .map((t) => '<option value="' + esc(t) + '">' + esc(t) + '</option>')
      .join('') +
    '</select>' +
    Object.entries({
      defines: 'Bảng → trường',
      writes: 'Ghi vào trường',
      reads: 'Đọc trường',
      extends: 'Kế thừa',
    })
      .map(([key, label]) => '<div style="color:' + colors[key] + ';line-height:1.65">⟶ ' + label + '</div>')
      .join('')
  filters.insertBefore(controls, filters.children[1])
  const picker = $('relationPicker')
  $('tablePicker').onchange = (e) => {
    if (e.target.value) select(e.target.value)
  }
  picker.onchange = () => refresh()
  function append() {
    G.nodes.push(...bundle.nodes)
    G.edges.push(...bundle.edges)
  }
  function layout(v, full) {
    $('tablePicker').selectedIndex = tables.findIndex((n) => n.id === selected) + 1
    if (picker.value) v.edges = v.edges.filter((e) => e.type === picker.value)
    if (full) return v
    if (focus && selected && !path.length) {
      const ids = new Set([selected])
      for (const e of v.edges)
        if (e.a === selected || e.b === selected) {
          ids.add(e.a)
          ids.add(e.b)
        }
      v.nodes = v.nodes.filter((n) => ids.has(n.id))
      v.edges = v.edges.filter((e) => ids.has(e.a) && ids.has(e.b))
    }
    return v
  }
  const scene = $('scene')
  const radius = (n) =>
    n.type === 'table' ? 57 : n.type === 'field' ? 27 : n.type === 'business_rule' ? 22 : 17
  const palette = (n) =>
    n.type === 'business_rule'
      ? '#7648b4'
      : n.type === 'acl'
        ? '#74869b'
        : n.type === 'script_include'
          ? '#9876bb'
          : kinds[n.kind][0]
  const labels = []
  function camera() {
    scene.setAttribute('transform', 'translate(' + x + ' ' + y + ') scale(' + scale + ')')
    $('scale').textContent = Math.round(scale * 100) + '%'
    scene.setAttribute('class', scale < 0.23 ? 'overview' : scale < 0.55 ? 'medium' : 'detail')
    for (const el of labels) el.setAttribute('font-size', Math.min(160, Math.max(21, 13 / scale)))
  }
  function center(id) {
    const n = pos(lookup(id))
    scale = Math.max(scale, lookup(id).type === 'table' ? 0.32 : 0.8)
    x = map.clientWidth / 2 - n.x * scale
    y = map.clientHeight / 2 - n.y * scale
    draw()
  }
  function render(v) {
    const hot = new Set(path.length ? path : edge ? [edge.a, edge.b] : [selected])
    const strong = [],
      normal = [],
      marked = new Set()
    const multiplicity = new Map()
    for (const e of v.edges) {
      const key = [e.a, e.b].sort().join(':')
      multiplicity.set(key, (multiplicity.get(key) || 0) + 1)
    }
    const offsets = new Map()
    v.edges.forEach((e, i) => {
      const a = pos(lookup(e.a)),
        b = pos(lookup(e.b))
      const key = [e.a, e.b].sort().join(':')
      const offset = offsets.get(key) || 0
      offsets.set(key, offset + 1)
      const dx = b.x - a.x,
        dy = b.y - a.y,
        d = Math.hypot(dx, dy) || 1
      const bend = (offset - (multiplicity.get(key) - 1) / 2) * 56 * (e.a < e.b ? 1 : -1)
      const cx = (a.x + b.x) / 2 - (dy / d) * bend,
        cy = (a.y + b.y) / 2 + (dx / d) * bend
      function tip(p, id) {
        const f = (radius(lookup(id)) + (hot.has(id) ? 14 : 4)) / (Math.hypot(cx - p.x, cy - p.y) || 1)
        return [p.x + (cx - p.x) * f, p.y + (cy - p.y) * f].join(' ')
      }
      const lit = path.length
        ? hot.has(e.a) && hot.has(e.b) && Math.abs(path.indexOf(e.a) - path.indexOf(e.b)) === 1
        : edge
          ? e === edge
          : hot.has(e.a) || hot.has(e.b)
      if (lit) {
        marked.add(e.a)
        marked.add(e.b)
      }
      const rel = Object.hasOwn(colors, e.type) ? e.type : 'other'
      const color = e.private ? '#b0528b' : colors[rel] || (lit ? '#286960' : '#98a8b2')
      const desc = esc(lookup(e.a).name + ' → ' + e.type + ' → ' + lookup(e.b).name)
      const route = 'M' + tip(a, e.a) + ' Q' + cx + ' ' + cy + ' ' + tip(b, e.b)
      const label = lit && (edge || path.length || rel === 'reads' || rel === 'writes') && d > 185
      const bucket = lit ? strong : normal
      const caption = label
        ? `<text class="label caption" text-anchor="middle" x="${cx / 2 + (a.x + b.x) / 4}" y="${cy / 2 + (a.y + b.y) / 4 - 5}">${esc(e.type)}</text>`
        : ''
      bucket.push(`<g class="edge" data-e="${i}" role="button" tabindex="0" aria-label="${desc}">
        <title>${desc} · ${esc(e.proof)}</title>
        <path d="${route}" fill="none" stroke="transparent" stroke-width="16"></path>
        <path class="shaft" d="${route}" fill="none" stroke="${color}" stroke-width="${lit ? 4 : rel === 'other' ? 1.3 : 2.4}"
          opacity="${lit ? 1 : rel === 'other' ? 0.32 : 0.58}" marker-end="url(#tip-${rel})"></path>${caption}</g>`)
    })
    const nodes = [...v.nodes].sort((a, b) => Number(a.type === 'table') - Number(b.type === 'table'))
    const defs = Object.entries({ ...colors, other: '#778c97' })
      .map(
        ([k, c]) =>
          `<marker id="tip-${k}" markerUnits="userSpaceOnUse" markerWidth="15" markerHeight="14" refX="14" refY="7" orient="auto"><path d="M0 0L15 7L0 14Z" fill="${c}"></path></marker>`,
      )
      .join('')
    const symbols = nodes.map((n) => {
      const p = pos(n),
        r = radius(n),
        c = palette(n),
        table = n.type === 'table'
      const title = esc(n.name + ' · ' + n.ref)
      const name = n.type === 'field' ? n.name.split('.').at(-1) : n.name
      const text = table ? esc(name) : esc(name.length > 18 ? name.slice(0, 17) + '…' : name)
      const near = hot.has(n.id) || marked.has(n.id)
      const ring = hot.has(n.id)
        ? `<circle r="${r + 9}" fill="white" stroke="${c}" stroke-width="4"></circle>`
        : ''
      return `<g tabindex="0" role="button" aria-label="${title}" class="node" data-id="${n.id}" transform="translate(${p.x} ${p.y})" opacity="${path.length && !hot.has(n.id) ? 0.22 : 1}">
        <title>${title}</title>${ring}
        <circle class="disc" r="${r}" fill="${c}" stroke="white" stroke-width="2"></circle>
        <g class="symbol" transform="translate(-11 -11)" color="white">${icon(n.kind, 22)}</g>
        <text text-anchor="middle" class="label ${table ? 'tableName' : 'caption' + (near ? ' near' : '')}" font-size="13" y="${r + 18}">${text}</text></g>`
    })
    const dim = edge || path.length || (selected && lookup(selected)?.type !== 'table')
    scene.innerHTML = `<defs>${defs}</defs><style>
      .overview .caption,.overview .symbol,.medium .caption:not(.near){display:none}
      .overview .shaft{stroke-width:5}.medium .shaft{stroke-width:3}
      .edge:hover .shaft{stroke-width:5;opacity:1}.caption{pointer-events:none}
      .overview .tableName{stroke-width:48;fill:#87400b}
    </style><g opacity="${dim ? 0.24 : 1}">${normal.join('')}</g>${strong.join('')}${symbols.join('')}`
    labels.length = 0
    labels.push(...scene.querySelectorAll('.tableName'))
    camera()
  }
  snapshotView = {
    layout,
    append,
    index,
    render,
    center,
    camera,
    clear() {
      controls.remove()
      scene.removeAttribute('class')
    },
    reset() {
      picker.selectedIndex = 0
    },
    showLink() {
      picker.selectedIndex = 0
    },
  }
  append()
  selected = start.id
  focus = false
  refresh()
}
