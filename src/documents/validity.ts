import type { Sql } from '../db/transaction.ts'
import type { Snapshot } from '../context/resolve.ts'

export type Validity = {
  status: 'current' | 'draft' | 'expired' | 'future' | 'undated'
  from?: string
  until?: string // exclusive
}
type Scope = { heading: string; validity: Validity }
export type ScopeIndex = Map<string, Scope>
type Block = { id: string; source: string; heading: string; body: string; line: number }

const clean = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replaceAll('đ','d')
export function localDay(now = new Date()) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' }).format(now)
}

function date(value?: string) {
  if (!value) return
  const parts = value.split(/[./-]/)
  if (parts[0].length !== 4) parts.reverse()
  const iso = parts.map(n => n.padStart(2,'0')).join('-')
  const ms = Date.parse(iso)
  if (Number.isFinite(ms) && new Date(ms).toISOString().startsWith(iso)) return iso
}

const stamp = '(\\d{1,2}[./-]\\d{1,2}[./-]\\d{4}|\\d{4}-\\d{2}-\\d{2})\\b'
const begin = new RegExp('(?:^|[^a-z])(?:co hieu luc|hieu luc|ap dung|effective|valid)\\s*(?:tu ngay|tu|ngay|from|on)?\\s*[:：]?\\s*' + stamp)
const end = new RegExp('(?:ngung (?:su dung|ap dung)|het hieu luc|bi huy bo|expires?|retired|deprecated)\\s*(?:tu ngay|ngay|tu|on|from)?\\s*:?\\s*' + stamp)
const through = new RegExp('(?:hieu luc den|den het|valid through)\\s*(?:het ngay|ngay)?\\s*:?\\s*' + stamp)
export function validity(text: string, today: string): Validity {
  const s = clean(text.replace(/nhập/giu, 'input'))
  let until = date(end.exec(s)?.[1])
  const last = date(through.exec(s)?.[1])
  if (!until && last) until = new Date(Date.parse(last) + 86400000).toISOString().slice(0,10)
  const from = date(begin.exec(s.replace(end, ''))?.[1])
  const draft = /(?:^|[\n/|[(—:-])\s*(?:ban )?(?:nhap|du thao|draft)\b/m.test(s)
  const retired = !until && /\b(?:da ngung su dung|da het hieu luc|het hieu luc|retired|deprecated)\b/.test(s)
  const status = retired || (until && today >= until) ? 'expired' : draft ? 'draft' :
    from && today < from ? 'future' : from || until ? 'current' : 'undated'
  return { status, ...(from && {from}), ...(until && {until}) }
}

export function eligible(value: Validity, question: string) {
  return /(?:^|\s)nháp\b/iu.test(question) || value.status === 'current' || value.status === 'undated' ||
    /\b(?:ban nhap|du thao|da het hieu luc|ngung su dung|phien ban cu|quy dinh cu|tai lieu cu|truoc day|sap co hieu luc|draft|expired|historical|obsolete)\b/.test(clean(question))
}

// Older publications stored Setext titles in the body. Reconstruct only from
// authorized rows of this revision, without rewriting any signed citations.
export function scopes(blocks: Block[], today: string): ScopeIndex {
  const index: ScopeIndex = new Map()
  const state = new Map<string, { old?: string; title?: string; level?: number; declarations: Map<string,string> }>()
  for (const b of blocks.sort((a,b) => a.line-b.line)) {
    const context = state.get(b.source) ?? { declarations: new Map<string,string>() }
    state.set(b.source, context)
    const title = /^([^\n]{1,512})\n {0,3}(={3,}|-{3,})[ \t]*(?:\n|$)/.exec(b.body)
    const parts = b.heading.split(' / ')
    if (title) {
      context.level = title[2][0] === '=' ? 0 : 1
      context.old = b.heading
      context.title = [...parts.slice(0,context.level), title[1].trim()].filter(Boolean).join(' / ')
      context.declarations.clear()
    }
    let heading = b.heading
    if (context.title && context.old !== undefined) {
      if (context.old === b.heading) heading = context.title
      else if (context.old.split(' / ')[0] === parts[0] && parts.length > 1)
        heading = [context.title, ...parts.slice(Math.max(1, (context.level ?? 0)+1))].join(' / ')
      else context.title = undefined
    }
    for (const key of context.declarations.keys()) {
      if (heading !== key && !heading.startsWith(key + ' / ')) context.declarations.delete(key)
    }
    const header = b.body.slice(title?.[0].length ?? 0).split('\n')[0]
    if (validity(header,today).status !== 'undated') context.declarations.set(heading, header)
    const declaration = [...context.declarations.values()].at(-1) ?? ''
    index.set(b.id, { heading, validity: validity(heading + '\n' + declaration,today) })
  }
  return index
}

export async function loadScopes(db: Sql, pin: Snapshot, sources: Set<string>, index: ScopeIndex) {
  if (!sources.size) return
  const {rows} = await db.query<Block>(`
    select resource::text id, citation->>'source' as source,
      coalesce(max(body) filter(where field='heading'),'') heading,
      coalesce(max(left(body,2048)) filter(where field='body'),'') body,
      min(substring(citation->>'locator' from '#L([0-9]+)')::int) line
    from lake.context_rows($1,$2,null,null,null,array['section'],null)
    where field in ('body','heading') and citation->>'start'='0'
    group by resource,citation->>'source'`,
    [pin.workspace_id, JSON.stringify(pin.sources.filter(s => sources.has(s.source_id)))])
  for (const [id, scope] of scopes(rows,localDay())) index.set(id, scope)
}
