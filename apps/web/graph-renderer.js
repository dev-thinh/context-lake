// All coordinates passed to the backends are in CSS pixels. Labels and hit targets
// share screen rectangles, even when the GPU is unavailable or loses its context.
function gpu(canvas) {
  const gl = canvas.getContext('webgl2', { antialias: true })
  if (!gl) return
  const program = gl.createProgram()
  function attach(type, source) {
    const shader = gl.createShader(type)
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
    gl.deleteShader(shader)
  }
  attach(
    gl.VERTEX_SHADER,
    `#version 300 es
    layout(location=0) in vec3 position;
    layout(location=1) in vec3 rgb;
    uniform vec3 screen;
    out vec3 color;
    void main(){
      gl_Position=vec4(position.xy/screen.xy*vec2(2.,-2.)+vec2(-1.,1.),0.,1.);
      gl_PointSize=position.z*screen.z;
      color=rgb;
    }`,
  )
  attach(
    gl.FRAGMENT_SHADER,
    `#version 300 es
    precision mediump float;
    uniform bool roundPoint;
    in vec3 color;
    out vec4 pixel;
    void main(){
      if(roundPoint && distance(gl_PointCoord, vec2(.5))>.5) discard;
      pixel=vec4(color,1.);
    }`,
  )
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return
  gl.useProgram(program)
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
  for (let i = 0; i < 2; i++) {
    gl.enableVertexAttribArray(i)
    gl.vertexAttribPointer(i, 3, gl.FLOAT, false, 24, i * 12)
  }
  const screen = gl.getUniformLocation(program, 'screen')
  const roundPoint = gl.getUniformLocation(program, 'roundPoint')
  return (width, height, ratio, lines, points) => {
    gl.viewport(0, 0, canvas.width, canvas.height)
    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.uniform3f(screen, width, height, ratio)
    for (const data of [lines, points]) {
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STREAM_DRAW)
      gl.uniform1i(roundPoint, Number(data === points))
      gl.drawArrays(data === points ? gl.POINTS : gl.LINES, 0, data.length / 6)
    }
  }
}

function fallback(ctx, lines, points) {
  for (const data of [lines, points]) {
    for (let i = 0; i < data.length; i += data === points ? 6 : 12) {
      const color =
        'rgb(' +
        data
          .slice(i + 3, i + 6)
          .map((c) => c * 255)
          .join(',') +
        ')'
      ctx.beginPath()
      if (data === points) {
        ctx.arc(data[i], data[i + 1], data[i + 2] / 2, 0, 2 * Math.PI)
        ctx.fillStyle = color
        ctx.fill()
      } else {
        ctx.moveTo(data[i], data[i + 1])
        ctx.lineTo(data[i + 6], data[i + 7])
        ctx.strokeStyle = color
        ctx.stroke()
      }
    }
  }
}

const styles = new Map([
  ['reads', ['#527cb0', 6]],
  ['writes', ['#ae503a', 0]],
  ['calls', ['#7754ae', 10]],
  ['extends', ['#377a71', 0]],
  ['governs', ['#ae4164', 3]],
  ['controls', ['#007d90', 4]],
  ['my_link', ['#99651d', 3]],
])
export function edgeStyle(relation, disabled) {
  return disabled ? ['#abb3c1', 4] : (styles.get(relation) ?? ['#889ebc', 0])
}

export function visibleGraph(model, { hidden, kind, source, relation }) {
  const nodes = new Map(),
    edges = new Map()
  for (const [id, n] of model.nodes)
    if (!hidden.has(id) && (!kind || kind === n.kind) && (!source || source === n.source_id)) nodes.set(id, n)
  const linked = new Set()
  for (const [id, e] of model.edges)
    if (nodes.has(e.from_id) && nodes.has(e.to_id) && (!relation || relation === e.relation)) {
      edges.set(id, e)
      linked.add(e.from_id)
      linked.add(e.to_id)
    }
  if (relation) for (const id of nodes.keys()) if (!linked.has(id)) nodes.delete(id)
  return { nodes, edges }
}

export function renderer(stage, kindInfo, refresh) {
  const canvas = document.createElement('canvas')
  const overlay = document.createElement('canvas')
  canvas.className = overlay.className = 'graph-canvas'
  const ctx = overlay.getContext('2d')
  stage.prepend(canvas, overlay)
  let render = gpu(canvas)
  canvas.addEventListener('webglcontextlost', () => {
    render = null
    canvas.hidden = true
    refresh()
  })
  const hits = []
  const segments = []
  return {
    hide() {
      canvas.hidden = overlay.hidden = true
      hits.length = 0
      segments.length = 0
    },
    hit(event) {
      if (overlay.hidden) return
      const rect = overlay.getBoundingClientRect()
      const x = event.clientX - rect.left,
        y = event.clientY - rect.top
      const hit = hits.findLast((h) => Math.abs(h.x - x) <= h.w && Math.abs(h.y - y) <= h.h)
      if (hit) return hit
      let closest,
        distance = 16
      for (const { p, q, id } of segments) {
        const dx = q.x - p.x,
          dy = q.y - p.y
        const t = Math.max(0, Math.min(1, ((x - p.x) * dx + (y - p.y) * dy) / (dx * dx + dy * dy || 1)))
        const d = (x - p.x - t * dx) ** 2 + (y - p.y - t * dy) ** 2
        if (d < distance) {
          distance = d
          closest = { id, edge: true }
        }
      }
      return closest
    },
    draw({ nodes, edges }, viewport, lanes, selected, marked, route) {
      const width = stage.clientWidth,
        height = stage.clientHeight
      if (!width || !height) return
      const ratio = Math.min(devicePixelRatio, 2)
      canvas.hidden = !render
      overlay.hidden = false
      overlay.dataset.renderer = render ? 'webgl2' : 'canvas'
      for (const layer of [canvas, overlay]) {
        if (layer.width !== Math.round(width * ratio)) layer.width = Math.round(width * ratio)
        if (layer.height !== Math.round(height * ratio)) layer.height = Math.round(height * ratio)
      }
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
      ctx.clearRect(0, 0, width, height)
      ctx.textBaseline = 'middle'
      ctx.font = '600 12px system-ui'
      hits.length = 0
      segments.length = 0
      const lines = [],
        points = [],
        labels = [],
        locations = new Map()
      const z = viewport.zoom
      const radius = Math.min(10, Math.max(3, 12 * z))
      const inside = (x, y, dx, dy) => x >= -dx && y >= -dy && x <= width + dx && y <= height + dy
      const active = new Set(marked)
      active.add(selected)
      for (const n of nodes.values())
        locations.set(n.id, {
          x: width / 2 + viewport.x + (n.x + 102) * z,
          y: height / 2 + viewport.y + (n.y + 34) * z,
        })
      for (const edge of edges.values()) {
        const { from_id, to_id, id, relation } = edge
        const a = locations.get(from_id),
          b = locations.get(to_id)
        const lane = lanes.get(id)
        const loop = a === b
        const r = (45 + 32 * lane.index) * z
        const offset = lane.offset * 36 * z
        const padding = loop ? r * 2 : Math.abs(offset)
        if (
          !inside(
            (a.x + b.x) / 2,
            (a.y + b.y) / 2,
            Math.abs(a.x - b.x) / 2 + padding,
            Math.abs(a.y - b.y) / 2 + padding,
          )
        )
          continue
        const lit = route?.has(id) || (!route && (active.has(from_id) || active.has(to_id)))
        const [stroke, dash] = edgeStyle(
          relation,
          nodes.get(from_id).active === false || nodes.get(to_id).active === false,
        )
        const color = parseInt(stroke.slice(1), 16)
        const rgb = lit
          ? [0.12, 0.33, 0.76]
          : [(color >> 16) / 255, ((color >> 8) & 255) / 255, (color & 255) / 255]
        const line = (p, q) => {
          segments.push({ p, q, id })
          const dx = q.x - p.x,
            dy = q.y - p.y
          // Bound the vertex budget for edges spanning a zoomed viewport.
          const count = dash && z >= 0.35 ? Math.min(32, Math.ceil(Math.hypot(dx, dy) / (dash + 4))) : 1
          for (let i = 0; i < count; i++) {
            const t = i / count,
              u = count === 1 ? 1 : (i + dash / (dash + 4)) / count
            lines.push(p.x + dx * t, p.y + dy * t, 1, ...rgb, p.x + dx * u, p.y + dy * u, 1, ...rgb)
          }
        }
        const angle = Math.atan2(b.y - a.y, b.x - a.x)
        const shift = from_id < to_id ? offset : -offset
        const mid = loop
          ? { x: a.x + 2 * r, y: a.y }
          : {
              x: (a.x + b.x) / 2 - Math.sin(angle) * shift,
              y: (a.y + b.y) / 2 + Math.cos(angle) * shift,
            }
        let prev = a
        if (loop) {
          for (let i = 1; i < 16; i++) {
            const t = (Math.PI * i) / 8
            const p = { x: a.x + r * (1 - Math.cos(t)), y: a.y + r * Math.sin(t) }
            line(prev, p)
            prev = p
          }
        } else if (offset) {
          line(a, mid)
          prev = mid
        }
        line(prev, b)
        if (z >= 0.35 || lit) {
          const theta = Math.atan2(b.y - prev.y, b.x - prev.x)
          const tip = { x: b.x - radius * Math.cos(theta), y: b.y - radius * Math.sin(theta) }
          for (const t of [theta - 0.5, theta + 0.5])
            line(tip, { x: tip.x - 8 * Math.cos(t), y: tip.y - 8 * Math.sin(t) })
        }
        if ((z >= 0.82 || (lit && z >= 0.38)) && inside(mid.x, mid.y, 0, 0))
          labels.push({
            ...mid,
            id,
            edge: true,
            text: relation,
            priority: lit ? 2 : 0,
            color: lit ? '#1949ae' : '#425579',
          })
      }
      for (const n of nodes.values()) {
        const { x, y } = locations.get(n.id)
        if (!inside(x, y, 12, 12)) continue
        const [type, , color] = kindInfo(n.kind)
        const rgb = n.active === false ? 0xabb3c1 : parseInt(color.slice(1), 16)
        const lit = active.has(n.id)
        if (lit || n.pinned)
          points.push(x, y, radius * 2 + 7, 0.05, 0.12, 0.25, x, y, radius * 2 + 4, 1, 1, 1)
        points.push(x, y, radius * 2, (rgb >> 16) / 255, ((rgb >> 8) & 255) / 255, (rgb & 255) / 255)
        hits.push({ x, y, w: Math.max(6, radius), h: Math.max(6, radius), id: n.id })
        if (z >= 0.3 || lit || n.pinned)
          labels.push({
            x,
            y: y + radius + 15,
            id: n.id,
            text: (n.pinned ? '◆ ' : '') + n.name + (n.active === false ? ' · Đã tắt' : ''),
            type: z >= 0.9 ? type : null,
            priority: lit ? 5 : n.pinned ? 4 : 3,
            color,
          })
      }
      if (render) render(width, height, ratio, lines, points)
      else fallback(ctx, lines, points)
      const occupied = []
      for (const l of labels.sort((a, b) => b.priority - a.priority)) {
        let text = l.text
        const max = l.edge ? 126 : 175
        if (text.length > 32) text = text.slice(0, 31) + '…'
        while (text.length > 2 && ctx.measureText(text).width > max) text = text.slice(0, -2) + '…'
        const w =
          Math.max(ctx.measureText(text).width, l.type ? Math.min(max, ctx.measureText(l.type).width) : 0) /
            2 +
          7
        const h = l.type ? 19 : 11
        const x = Math.max(w, Math.min(width - w, l.x)),
          y = l.y + (l.type ? 8 : 0)
        if (occupied.some((b) => Math.abs(x - b.x) < w + b.w + 3 && Math.abs(y - b.y) < h + b.h + 2)) continue
        const box = { ...l, x, y, w, h }
        hits.push(box)
        occupied.push(box)
        ctx.fillStyle = '#ffffffef'
        ctx.beginPath()
        ctx.roundRect(x - w, y - h, w * 2, h * 2, 5)
        ctx.fill()
        ctx.textAlign = 'center'
        ctx.fillStyle = l.color
        if (l.type) ctx.fillText(l.type, x, y - 8, max)
        if (!l.edge) ctx.fillStyle = '#13274a'
        ctx.fillText(text, x, y + (l.type ? 8 : 0))
      }
    },
  }
}
