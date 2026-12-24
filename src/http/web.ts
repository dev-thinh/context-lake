import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
const assets = new Set([
  'index.html',
  'app.js',
  'graph.js',
  'src/context/intent.js',
  'impact.js',
  'graph-renderer.js',
  'console.js',
  'main.css',
  'console.css',
  'ui.js',
  'icons.svg',
])
let sprite: string
function icons() {
  const names =
    'plus upload refresh-cw file-text database plug users lock activity search network history trash-2 x shield-check chevron-right folder layers log-out chevrons-up-down settings-2 layout-grid bookmark list arrow-left arrow-right arrow-up-right minus maximize-2 save route git-fork panel-right-close circle-help library filter menu workflow clock-3 notebook-pen square-pen check link-2 circle-alert scan-eye'.split(
      ' ',
    )
  return (
    '<svg xmlns="http://www.w3.org/2000/svg">' +
    names
      .map((n) => {
        const raw = readFileSync(
          new URL('../../node_modules/lucide-static/icons/' + n + '.svg', import.meta.url),
          'utf8',
        )
        return (
          '<symbol id="' +
          n +
          '" viewBox="0 0 24 24">' +
          raw.split(/<svg[^>]*>/)[1].split('</svg>')[0] +
          '</symbol>'
        )
      })
      .join('') +
    '</svg>'
  )
}
export async function web(req: IncomingMessage, res: ServerResponse) {
  if (req.url === '/favicon.ico') {
    res.writeHead(204).end()
    return true
  }
  const path = req.url?.split('?')[0]
  const name = path === '/' ? 'index.html' : path?.slice(1)
  if (req.method !== 'GET' || !name || !assets.has(name)) return false
  try {
    const content =
      name === 'icons.svg'
        ? (sprite ??= icons())
        : await readFile(new URL(name === 'src/context/intent.js' ? '../context/intent.js' : '../../apps/web/' + name, import.meta.url))
    res.setHeader(
      'content-security-policy',
      "default-src 'self'; style-src 'self' 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; object-src 'none'",
    )
    res.setHeader('referrer-policy', 'no-referrer')
    // Only these allowlisted, actor-independent assets may be revalidated.
    const tag = '"' + createHash('sha256').update(content).digest('base64url') + '"'
    res.setHeader('cache-control', 'private, no-cache')
    res.setHeader('etag', tag)
    if (req.headers['if-none-match'] === tag) {
      res.writeHead(304).end()
      return true
    }
    res.setHeader(
      'content-type',
      (name.endsWith('.svg')
        ? 'image/svg+xml'
        : name.endsWith('.js')
          ? 'text/javascript'
          : name.endsWith('.css')
            ? 'text/css'
            : 'text/html') + '; charset=utf-8',
    )
    res.end(content)
  } catch {
    res.writeHead(404).end('{}')
  }
  return true
}
