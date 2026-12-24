export function el(tag, cls, ...kids) {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  e.append(...kids.flat().filter((x) => x != null && x !== false))
  return e
}
export const box = (...args) => el('div', ...args)
export function svg(tag, attrs) {
  const e = document.createElementNS('http://www.w3.org/2000/svg', tag)
  for (const [key, value] of Object.entries(attrs)) e.setAttribute(key, value)
  return e
}
export function icon(name) {
  const e = svg('svg', { 'aria-hidden': true, class: 'glyph', width: 18, height: 18 })
  e.append(svg('use', { href: '/icons.svg#' + name }))
  return e
}
let timer
export function toast(msg) {
  const bar = document.getElementById('notice')
  bar.textContent = msg
  clearTimeout(timer)
  timer = setTimeout(() => bar.replaceChildren(), 5000)
}
export const run = (fn) => async (e) => {
  try {
    await fn(e)
  } catch (err) {
    if (err.name !== 'AbortError') toast(err.message)
  }
}
export function btn(text, name, fn, cls = '', compact = false) {
  const b = el('button', cls, name && icon(name), !compact && text)
  b.type = 'button'
  b.title = text
  if (compact) b.setAttribute('aria-label', text)
  b.onclick = run(fn)
  return b
}
export function select(items, current, label) {
  const s = el('select')
  s.setAttribute('aria-label', label)
  items.forEach(([v, title]) => s.add(new Option(title, v, false, v === current)))
  return s
}
export const field = (label, input) => el('label', 'field', label, input)
export const input = (placeholder, value = '', type = 'text') =>
  Object.assign(el('input'), { type, placeholder, value, autocomplete: 'off' })
export function dialog(title, ...kids) {
  const d = el(
    'dialog',
    'popup',
    box(
      'line',
      el('h2', '', title),
      btn('Đóng', 'x', () => d.close(), 'bare', true),
    ),
    ...kids,
  )
  d.onclose = () => d.remove()
  document.body.append(d)
  d.showModal()
  return d
}
export function artwork() {
  const s = svg('svg', { viewBox: '0 0 260 154', class: 'art', 'aria-hidden': true })
  const shape = (tag, attrs) => s.append(svg(tag, attrs))
  for (const y of [40, 25, 10]) {
    shape('path', {
      d: 'M62 ' + (y + 39) + ' l61 -32 q7 -4 14 0 l61 32 q6 4 0 8 l-61 32 q-7 4 -14 0 l-61 -32 q-6 -4 0 -8Z',
      fill: y === 40 ? '#16877b' : y === 25 ? '#a1e1d3' : '#f7fffd',
      stroke: '#20796e',
      'stroke-width': 1.6,
    })
  }
  for (const [x, y] of [
    [28, 42],
    [93, 58],
    [128, 37],
    [167, 52],
    [226, 23],
    [226, 92],
    [40, 105],
  ]) {
    shape('path', {
      d: 'M130 55 L' + x + ' ' + y,
      stroke: '#287f77',
      'stroke-dasharray': '4 3',
      fill: 'none',
    })
    shape('circle', { cx: x, cy: y, r: 5, fill: '#fff', stroke: '#288979', 'stroke-width': 2 })
  }
  shape('circle', { cx: 130, cy: 55, r: 10, fill: '#0a796c', stroke: 'white', 'stroke-width': 3 })
  return s
}
