import type { Sql } from '../db/transaction.ts'
import type { Snapshot } from './resolve.ts'
import type { Hit } from '../retrieval/pinned.ts'

// Resolve a technical field before looking for prose. Do not use the focused
// table for a global question or guess an inheritance chain from a field name.
export function fieldIntent(question: string) {
  const text = question.toLowerCase().normalize('NFD').replace(/\p{M}/gu,'').replaceAll('đ','d')
    .replace(/[\x60"']/g,'').replace(/\s+/g,' ').trim()
  if (!/\b(?:anh huong|tac dong|thay doi|doi|cap nhat|impact|affect\w*|chang\w*|update|rule\w*|ghi|doc)\b/.test(text)) return
  const qualified = text.match(/\b([a-z][a-z0-9_]*)\.([a-z][a-z0-9_]*)\b/)
  if (qualified && !['current','previous'].includes(qualified[1]))
    return { table: qualified[1], field: qualified[2] }
  const table = text.match(/\b(incident|task|problem|change_request|sc_task|sc_req_item|sc_request|cmdb_ci)\b/)?.[1]
    ?? text.match(/\b(?:bang|table|tren|on)\s+(?:bang |table )?([a-z][a-z0-9_]*)\b/)?.[1]
  const aliases: [string, RegExp][] = [
    ['assignment_group', /\b(?:assignment[ _-]+group|nhom (?:phan cong|duoc giao|xu ly))\b/],
    ['assigned_to', /\b(?:assigned[ _-]+to|nguoi (?:duoc giao|xu ly))\b/],
    ['short_description', /\bshort[ _-]+description\b/],
    ['cmdb_ci', /\b(?:configuration item|cmdb_ci)\b/],
    ['priority', /\b(?:priority|do uu tien)\b/],
    ['state', /\b(?:state|trang thai)\b/],
  ]
  const field = aliases.find(([, pattern]) => pattern.test(text))?.[0]
    ?? text.match(/\b(?:field|truong) ([a-z][a-z0-9_]*)\b/)?.[1]
    ?? text.match(/\b[a-z][a-z0-9]*_\w+\b/g)?.find(k => k !== table)
    ?? text.match(/\b(?:thay doi|doi|change|changing|update) ([a-z][a-z0-9_]*) (?:tren|on|in)\b/)?.[1]
  if (field && table && field !== table) return { table, field }
}


// Operate on the projected graph. Never combine same-named tables across
// instances or infer inheritance just because a parent field exists.
export async function fieldRuleHits(db: Sql, pin: Snapshot, intent: {table: string; field: string}) {
  const { rows } = await db.query<Hit>(`
    with recursive visible as materialized (
      select item, item->>'id' id, item->>'source' src, item->>'kind' kind,
        lower(item->>'label') label, item->>'relation' rel, item->>'from' a, item->>'to' b
      from lake.context_graph($1,$2)
      where item->>'kind' in ('table','field','business_rule')
        or item->>'relation' in ('extends','applies_to','reads','writes')
    ), roots as (
      select * from visible where kind='table' and label=$3
    ), scope as (
      select id,src,label,0 distance,array[id] seen from roots where (select count(*) from roots)=1
      union
      select p.id,p.src,p.label,r.distance+1,r.seen||p.id from scope r join visible e on e.a=r.id and e.rel='extends'
        join visible p on p.id=e.b and p.kind='table' and p.src=r.src
        where r.distance<16 and not (p.id=any(r.seen))
    ), fields as (
      select f.id,f.src,s.distance from scope s join visible f on f.src=s.src
        and f.kind='field' and f.label=s.label||'.'||$4
    ), target as (
      select * from fields where distance=(select min(distance) from fields)
    ), matches as (
      select r.item as node,min(s.distance) as distance
      from target t join visible e on e.b=t.id and e.rel in ('reads','writes')
      join visible r on r.id=e.a and r.kind='business_rule' and r.src=t.src
      join visible applies on applies.a=r.id and applies.rel='applies_to'
      join scope s on s.id=applies.b and s.src=t.src
      where (select count(*) from target)=1 and r.item->>'active'='true'
      group by r.item
    )
    select node,case when distance=0 then 'field_direct' else 'field_parent' end as match
    from matches order by distance,node->>'id' limit 13`,
    [pin.workspace_id, JSON.stringify(pin.sources), intent.table, intent.field])
  return rows
}
