import type { Sql } from '../db/transaction.ts'
import type { Snapshot } from './resolve.ts'
import type { Hit } from '../retrieval/pinned.ts'

import type { FieldIntent } from './intent.js'
export { fieldIntent } from './intent.js'

// Operate on the projected graph. Never combine same-named tables across
// instances or infer inheritance just because a parent field exists.
export async function fieldRuleHits(db: Sql, pin: Snapshot, intent: FieldIntent) {
  const { rows } = await db.query<Hit>(
    `
    with recursive projected as materialized (
      select item from jsonb_array_elements($2::jsonb) p
      cross join lateral lake.focused_analysis($1,jsonb_build_array(p),lower($3),true)
    ), visible as materialized (
      select item - 'analysis' as item, item->>'id' id, item->>'source' src, item->>'kind' kind,
        lower(item->>'label') label, item->>'relation' rel, item->>'from' a, item->>'to' b
      from projected
      where item->>'kind' in ('table','field','business_rule')
        or item->>'relation' in ('extends','applies_to','reads','writes','uses_table')
    ), roots as (
      select * from visible where kind='table' and label=$3
    ), scope as (
      select id,src,label,0 distance,array[id] seen from roots where (select count(*) from roots)=1
      union
      select p.id,p.src,p.label,r.distance+1,r.seen||p.id from scope r join visible e on e.a=r.id and e.rel='extends'
        join visible p on p.id=e.b and p.kind='table' and p.src=r.src
        where r.distance<16 and not (p.id=any(r.seen))
    ), children as (
      select id,src,0 distance,array[id] seen from roots where (select count(*) from roots)=1
      union
      select c.id,c.src,r.distance+1,r.seen||c.id from children r join visible e on e.b=r.id and e.rel='extends'
      join visible c on c.id=e.a and c.kind='table' and c.src=r.src
      where r.distance<16 and not (c.id=any(r.seen))
    ), family as (
      select id,src,distance from scope union select id,src,16+distance from children where distance>0
    ), target as (
      select f.id,f.src from projected d join visible f on f.id=d.item->>'resolved'
      join roots r on r.src=f.src where split_part(d.item->>'name','.',2)=any($4::text[])
        and (select count(*) from roots)=1
    ), matches as (
      select r.item as node,min(case when applies.rel='uses_table' then 33 else s.distance end) as distance
      from target t join visible e on e.b=t.id and e.rel in ('reads','writes')
      join visible r on r.id=e.a and r.kind='business_rule' and r.src=t.src
      join visible applies on applies.a=r.id and applies.rel in ('applies_to','uses_table')
      join family s on s.id=applies.b and s.src=t.src
      where r.item->>'active'='true'
      group by r.item
    )
    select node,case when distance=0 then 'field_direct' when distance=33 then 'field_cross_table' when distance>16 then 'field_descendant' else 'field_parent' end as match
    from matches order by distance,node->>'id' limit 13`,
    [pin.workspace_id, JSON.stringify(pin.sources), intent.table, intent.fields ?? [intent.field]],
  )
  return rows
}
