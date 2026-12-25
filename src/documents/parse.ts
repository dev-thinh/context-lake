import { createHash } from 'node:crypto'
import { Worker, parentPort, workerData } from 'node:worker_threads'
import type { FileConnector } from '../sources/contract.ts'

export const limit = 10 * 1024 * 1024
const key = (s: string) => createHash('sha256').update(s).digest('hex')
export function clean(s: string) {
  if (
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f]|-----BEGIN [^\n]*PRIVATE KEY-----|\b(?:password|passwd|secret|client_secret|api[_-]?key|access_token|authorization)["']?\s*[:=]\s*\S|\bbearer\s+[\w.-]+/i.test(
      s,
    )
  )
    throw Error('sensitive_or_binary')
}
export function extension(name: string) {
  if (!/^[^/\\\x00-\x1f]{1,150}\.(md|txt|json)$/i.test(name) || name.includes('..'))
    throw Error('invalid_name')
  return name.split('.').at(-1)!.toLowerCase()
}
export type Edge = { field?: string; target: string; relation: string; locator: string }
export type Section = {
  id: string
  body: string
  heading: string
  line: number
  end: number
  pointer: string
  links: Edge[]
}
function parse(bytes: Uint8Array, name: string) {
  const ext = extension(name)
  if (bytes.length > limit) throw Error()
  const text = new TextDecoder('utf-8', { fatal: true })
    .decode(bytes)
    .replace(/\r\n?/g, '\n')
    .normalize('NFC')
  clean(text)
  if (!text.trim() || /^\s*(?:%PDF-|<!doctype\s+html|<html\b)/i.test(text)) throw Error()
  const result: Section[] = []
  const seen = new Map<string, number>()
  const push = (body: string, line: number, end: number, heading = '', pointer = '', id?: string) => {
    if (!body.trim()) return
    if (result.length >= 2000 || Buffer.byteLength(body) > 512 * 1024 || heading.length > 512) throw Error()
    const hash = key(body)
    const n = seen.get(hash) ?? 0
    seen.set(hash, n + 1)
    result.push({ body, line, end, heading, pointer, id: id ?? hash + '-' + n, links: [] })
  }
  if (ext !== 'json') {
    if (/^\s*[[{]/.test(text)) {
      let json = false
      try {
        JSON.parse(text)
        json = true
      } catch {}
      if (json) throw Error()
    }
    let start = 1,
      heading = '',
      block: string[] = []
    function flush() {
      push(block.join('\n'), start, start + block.length - 1, heading)
      block = []
    }
    const headings: string[] = []
    let openFence = ''
    const lines = text.split('\n')
    for (const [i, line] of lines.entries()) {
      const mark = ext === 'md' && /^ {0,3}(```+|~~~+)/.exec(line)?.[1]
      if (openFence || mark) {
        if (!openFence) {
          flush()
          start = i + 1
          openFence = mark || ''
        } else if (mark && mark.startsWith(openFence) && line.trim() === mark) openFence = ''
        block.push(line)
        if (!openFence) flush()
        continue
      }
      const underline = ext === 'md' && block.length === 1 && /^ {0,3}(={3,}|-{3,})[ \t]*$/.exec(line)
      if (underline) {
        headings.length = underline[1][0] === '=' ? 0 : 1
        headings.push(block[0].trim())
        heading = headings.filter(Boolean).join(' / ')
        block = []
        continue
      }
      const h = ext === 'md' && /^ {0,3}(#{1,6})\s+(.+)/.exec(line)
      if (h) {
        flush()
        headings.length = h[1].length - 1
        headings.push(h[2].trim())
        heading = headings.filter(Boolean).join(' / ')
        continue
      }
      if (!line.trim()) {
        flush()
        continue
      }
      if (!block.length) start = i + 1
      block.push(line)
    }
    flush()
    if (ext === 'md') {
      for (const section of result) {
        if (/^ {0,3}(```+|~~~+)/.test(section.body)) continue
        for (const [offset, value] of section.body.split('\n').entries()) {
          const line = value.replace(/`[^`]*`/g, (s) => ' '.repeat(s.length))
          for (const match of line.matchAll(/(?<![!\\])\[\[([a-z_]\w{0,159}\.[a-z_]\w{0,159})\]\]/g)) {
            if (section.links.length >= 500) throw Error()
            section.links.push({
              field: 'body', target: 'lake://mapped/field/' + match[1], relation: 'references',
              locator: 'document/' + section.id + '#L' + (section.line + offset) + ':' + (match.index + 1),
            })
          }
          for (const match of line.matchAll(/(?<![!\\])\[[^\]\n]{0,512}\]\(([^\s()]{1,512})\)/g)) {
            let target = match[1]
            if (!target.startsWith('lake://')) {
              try {
                target = decodeURIComponent(target).replace(/^\.\//, '').normalize('NFC')
              } catch {
                continue
              }
              if (!/^[^:#?%/\\\x00-\x1f]{1,150}\.(md|txt|json)$/i.test(target) || target.includes('..'))
                continue
            }
            if (section.links.length >= 500) throw Error()
            section.links.push({
              field: 'body',
              target,
              relation: 'references',
              locator: 'document/' + section.id + '#L' + (section.line + offset) + ':' + (match.index + 1),
            })
          }
        }
      }
    }
  } else {
    const data = JSON.parse(text)
    // JSON.parse accepts duplicate keys, which would make a Pointer ambiguous.
    const objects: Set<string>[] = []
    for (const [token] of text.matchAll(/[{}]|"(?:[^"\\]|\\.)*"(?:\s*:)?/g)) {
      if (token === '{') objects.push(new Set())
      else if (token === '}') objects.pop()
      else if (token.endsWith(':')) {
        const name = JSON.parse(token.slice(0, -1))
        const keys = objects.at(-1)!
        if (keys.has(name)) throw Error()
        keys.add(name)
      }
    }
    let count = 0
    function visit(v: unknown, depth: number) {
      if (++count > 100000 || depth > 32) throw Error()
      if (typeof v === 'string') clean(v)
      if (v && typeof v === 'object') for (const child of Object.values(v)) visit(child, depth + 1)
    }
    visit(data, 0)
    if (!data || typeof data !== 'object') throw Error()
    const graph = Object.hasOwn(data, 'nodes') || Object.hasOwn(data, 'edges')
    const wrapper = Object.hasOwn(data, 'result')
    const records = graph ? data.nodes : wrapper ? data.result : Array.isArray(data) ? data : [data]
    if (!Array.isArray(records) || (graph && !Array.isArray(data.edges))) throw Error()
    const ids = new Map<string, Section>()
    function identity(v: unknown) {
      if ((typeof v !== 'string' && !Number.isSafeInteger(v)) || !String(v).trim() || String(v).length > 256)
        throw Error()
      return String(v)
    }
    for (const [i, record] of records.entries()) {
      if (!record || typeof record !== 'object' || Array.isArray(record)) throw Error()
      const id = record.id ?? record.sys_id
      const ref = id === undefined && !graph ? undefined : identity(id)
      if (ref && ids.has(ref)) throw Error()
      const pointer = graph ? '/nodes/' + i : wrapper ? '/result/' + i : Array.isArray(data) ? '/' + i : ''
      const body = JSON.stringify(record)
      clean(body)
      push(body, 1, 1, '', pointer, ref ? 'id-' + key(ref) : undefined)
      if (ref) ids.set(ref, result.at(-1)!)
    }
    if (graph)
      for (const [i, edge] of data.edges.entries()) {
        const from = ids.get(identity(edge.source ?? edge.from))
        const to = identity(edge.target ?? edge.to)
        const relation = edge.type ?? edge.relation ?? 'references'
        if (
          !from ||
          typeof relation !== 'string' ||
          !relation.trim() ||
          relation.length > 100 ||
          from.links.length >= 500
        )
          throw Error()
        from.links.push({
          target: ids.get(to)?.id ?? 'unresolved-' + key(to),
          relation,
          locator: '/edges/' + i,
        })
      }
  }
  if (!result.length) throw Error()
  return result
}
if (workerData?.parser === 'lake-document-v1' && parentPort) {
  try {
    parentPort.postMessage(parse(workerData.bytes, workerData.name))
  } catch {
    parentPort.postMessage(null)
  }
}
export async function isolated(bytes: Uint8Array, name: string, timeout = 5000): Promise<Section[]> {
  if (bytes.length > limit) throw Error('too_large')
  const thread = new Worker(new URL('./parse.ts', import.meta.url), {
    workerData: { parser: 'lake-document-v1', bytes, name },
    resourceLimits: { maxOldGenerationSizeMb: 96, stackSizeMb: 3 },
    env: {},
    execArgv: [],
  })
  let timer: NodeJS.Timeout | undefined
  try {
    return await new Promise((resolve, reject) => {
      const fail = () => reject(Error('invalid_document'))
      timer = setTimeout(fail, timeout)
      thread.once('error', fail)
      thread.once('exit', fail)
      thread.once('message', (v) => (Array.isArray(v) ? resolve(v) : fail()))
    })
  } finally {
    clearTimeout(timer)
    await thread.terminate()
  }
}
export const files: FileConnector = {
  provider: 'file',
  contractVersion: '1',
  async *parse(input, name, signal) {
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of input) {
      signal.throwIfAborted()
      size += chunk.length
      if (size > limit) throw Error('too_large')
      chunks.push(Buffer.from(chunk))
    }
    const sections = await isolated(Buffer.concat(chunks), name)
    for (const [ordinal, s] of sections.entries()) {
      signal.throwIfAborted()
      yield {
        sectionKey: s.id,
        locator: 'document/' + s.id + '#L' + s.line + '-L' + s.end,
        text: s.body,
        ordinal,
      }
    }
  },
}
