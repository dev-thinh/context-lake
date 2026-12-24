import type { Sql } from '../db/transaction.ts'
import type { Snapshot } from './resolve.ts'
import type { Hit } from '../retrieval/pinned.ts'

import type { FieldIntent } from './intent.js'
export { fieldIntent } from './intent.js'

// Operate on the projected graph. Never combine same-named tables across
// instances or infer inheritance just because a parent field exists.
export async function fieldRuleHits(db: Sql, pin: Snapshot, intent: FieldIntent) {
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
      select f.id,f.src,s.distance,field_name from scope s cross join unnest($4::text[]) as requested(field_name)
      join visible f on f.src=s.src
        and f.kind='field' and f.label=s.label||'.'||field_name
    ), target as (
      select * from fields f where distance=(select min(distance) from fields where field_name=f.field_name)
    ), matches as (
      select r.item as node,min(s.distance) as distance
      from target t join visible e on e.b=t.id and e.rel in ('reads','writes')
      join visible r on r.id=e.a and r.kind='business_rule' and r.src=t.src
      join visible applies on applies.a=r.id and applies.rel='applies_to'
      join scope s on s.id=applies.b and s.src=t.src
      where (select count(*) from target where field_name=t.field_name)=1 and r.item->>'active'='true'
      group by r.item
    )
    select node,case when distance=0 then 'field_direct' else 'field_parent' end as match
    from matches order by distance,node->>'id' limit 13`,
    [pin.workspace_id, JSON.stringify(pin.sources), intent.table, intent.fields ?? [intent.field]])
  return rows
}
