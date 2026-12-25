import { dependencies } from './neighbors.ts'
import type { Sql } from '../db/transaction.ts'
import type { Snapshot } from '../context/resolve.ts'
import { parseGraph, type GraphRow, type Node } from '../graph/visibility.ts'

// Only join visible endpoints. A script reference alone does not prove a write.
export async function tableRules(db: Sql, snapshot: Snapshot, body: Record<string, unknown>) {
  const { rows } = await db.query<{
    id: string; name: string; source_id: string; category: string; target: string; active: boolean | null
  }>(
    `with recursive visible as materialized (
       select item from jsonb_array_elements($2::jsonb) p
       cross join lateral lake.focused_analysis($1,jsonb_build_array(p),lower($3),false)
       where item->>'kind' in ('table','business_rule')
          or item->>'relation' in ('extends','applies_to','uses_table')
     ), tables as materialized (
       select item->>'id' id,item->>'label' name,item->>'source' source_id
       from visible where item->>'kind'='table'
     ), roots as materialized (
       select * from tables where lower(name)=lower($3) and ($4::text is null or id=$4)
       order by id limit 501
     ), lineage as (
       select id,name,source_id from roots
       union
       select t.id,t.name,t.source_id from lineage r join visible e on e.item->>'from'=r.id
       join tables t on t.id=e.item->>'to' and t.source_id=r.source_id where e.item->>'relation'='extends'
     ), targets as (
       select id,name,id in (select id from roots) direct from lineage
     ), matches as (
       select distinct n.item->>'id' id,n.item->>'label' name,n.item->>'source' source_id,
         case when e.item->>'relation'='uses_table' then 'reference'
              when t.direct then 'direct' else 'parent' end category,
         t.name target,(n.item->>'active')::boolean active
       from targets t join visible e on e.item->>'to'=t.id
       join visible n on n.item->>'id'=e.item->>'from'
       where (select count(*) from roots)=1 and n.item->>'kind'='business_rule'
       and (e.item->>'relation'='applies_to' or (t.direct and e.item->>'relation'='uses_table'))
     )
     select * from (
       select id,name,source_id,'table' category,name target,null::boolean active from roots
       union all select id,coalesce(name,'Business Rule'),source_id,category,target,active from matches
     ) results order by (category='table') desc,category,active desc nulls last,name,id limit 501`,
    [snapshot.workspace_id, JSON.stringify(snapshot.sources), body.table, body.table_id],
  )
  return {
    snapshot_id: snapshot.snapshot_id, warnings: snapshot.warnings,
    partial: snapshot.sources.some((s) => s.coverage !== 'complete'),
    truncated: rows.length > 500, items: rows.slice(0, 500),
  }
}

// Apply limits after field visibility, before transferring JSON to the API.
export async function overview(db: Sql, snapshot: Snapshot) {
  if (snapshot.summary) return new Map(snapshot.summary.map(row => [row.source, row]))
  const { rows } = await db.query<{ source: string; count: number; kinds: string[] }>(
    `select item->>'source' as source, count(*)::int as count,
      (array_agg(distinct item->>'kind' order by item->>'kind'))[1:100] as kinds
     from lake.context_items($1,$2) group by 1`,
    [snapshot.workspace_id, JSON.stringify(snapshot.sources)],
  )
  return new Map(rows.map((row) => [row.source, row]))
}

// Aggregate only the authorized snapshot. The client receives one row per
// source, even when the underlying graph contains millions of assertions.
export async function groupedOverview(db: Sql, snapshot: Snapshot) {
  const { rows } = await db.query<{
    source: string; count: number; kinds: string[]; totals: number[]
    links: { origin: string; destination: string; relation: string; count: number }[]
  }>(
    `with visible as materialized (
       select item->>'id' id,item->>'kind' kind,item->>'source' source,
              item->>'from' a,item->>'to' b,item->>'relation' relation
       from lake.context_graph($1,$2)
     ), nodes as materialized (
       select id,kind,source from visible where id is not null
     ), classes as (
       select source,kind,count(*)::int n from nodes group by source,kind
     ), flows as (
       select a.source,a.kind origin,b.kind destination,e.relation,count(distinct (e.a,e.b))::int n
       from visible e join nodes a on e.a=a.id join nodes b on e.b=b.id and a.source=b.source
       where e.relation is not null group by 1,2,3,4
     ), ranked as (
       select *,row_number() over(partition by source order by n desc,origin,destination,relation) pos from flows
     ), links as (
       select source,jsonb_agg(jsonb_build_object('origin',origin,'destination',destination,
         'relation',relation,'count',n) order by pos) as items from ranked where pos<=12 group by source
     )
     select source,sum(n)::int count,(array_agg(kind order by n desc,kind))[1:100] kinds,
       (array_agg(n order by n desc,kind))[1:100] totals,coalesce(links.items,'[]') links
     from classes left join links using(source) group by source,links.items`,
    [snapshot.workspace_id, JSON.stringify(snapshot.sources)],
  )
  return new Map(rows.map((row) => [row.source, row]))
}

export async function listPage(db: Sql, snapshot: Snapshot, body: Record<string, unknown>, after?: string) {
  const filters = body.filters as { source_ids?: string[]; kinds?: string[] } | undefined
  const { rows } = await db.query<{ item: Node }>(
    `select item from lake.list_items($1,$2,$3,$4,$5)`,
    [snapshot.workspace_id, JSON.stringify(snapshot.sources.filter(s =>
      !filters?.source_ids || filters.source_ids.includes(s.source_id))), filters?.kinds,
      after, Number(body.limit ?? 20) + 1],
  )
  return rows.map(({ item }) => item)
}

// Page whole evidence groups, never individual assertions. Snapshot-bound offsets
// count groups because multiple locators can prove the same directed edge.
export async function neighborhood(db: Sql, snapshot: Snapshot, body: Record<string, unknown>, skip: number) {
  const roots = body.root_ids as string[] | undefined
  const pair = body.endpoints as string[] | undefined
  const take = pair ? 200 : Number(body.limit_edges ?? 200)
  const { rows } = await db.query<GraphRow & { ordinal: number }>(
    `with visible as materialized (select item from lake.graph_window($1,$2,coalesce($3::text[],$6::text[]),1,null)),
     adjacent as not materialized (
       select item from visible where item ? 'from'
       and ($3::text[] is null or
         ($4 <> 'in' and item->>'from'=any($3)) or ($4 <> 'out' and item->>'to'=any($3)))
       and ($5::text[] is null or item->>'relation'=any($5))
       and ($6::text[] is null or (item->>'from'=$6[1] and item->>'to'=$6[2]))
     ), ranked as (
       select item, dense_rank() over(order by item->>'from',item->>'to',item->>'relation',
          item->>'method',item->>'private')::int as ordinal
       from adjacent
     ), page as materialized (
       select * from ranked where ordinal > $7 and ordinal <= $8
     ), ids as (
       select unnest($3::text[]) union select item->>'from' from page
       union select item->>'to' from page union select item->>'owner' from page
     ), reached(id) as (
       select unnest($3::text[]) union select item->>'from' from adjacent
       union select item->>'to' from adjacent
     )
     select item,ordinal from page
     union all select item,0 from visible where item->>'id' in (select * from ids)
     union all (select item,0 from visible where item ? 'incomplete'
       and item->>'owner' in (select id from reached)
       and ($5::text[] is null or $5::text[] <> array['extends'] or item->>'locator' like '%#super_class%') limit 1)
     union all select null,-1 where $6 is null and not exists(select from page where ordinal=$8)
       and exists (
         select from visible v
         left join reached a(id) on a.id=v.item->>'from'
         left join reached b(id) on b.id=v.item->>'to'
         where v.item ? 'from' and ($5 is null or v.item->>'relation'=any($5))
         and (($4 <> 'in' and a.id is not null and b.id is null)
           or ($4 <> 'out' and b.id is not null and a.id is null))
       )
     limit 20001`,
    [snapshot.workspace_id, JSON.stringify(snapshot.sources), roots, body.direction ?? 'both',
      body.relations, pair, skip, skip + take + 1],
  )
  const depth = rows.at(-1)?.ordinal === -1
  if (depth) rows.pop()
  const graph = parseGraph(rows)
  const key = (e: { from: string; to: string; relation: string; method: string; private: boolean }) =>
    JSON.stringify([e.from, e.to, e.relation, e.method, e.private])
  const order = new Map<string, number>()
  for (const { item, ordinal } of rows) if ('from' in item) order.set(key(item), ordinal)
  graph.edges.sort((a, b) => order.get(key(a))! - order.get(key(b))!)
  return { ...graph, depth }
}

// Traverse only ACL-filtered assertions. UNION deduplicates (id, hop) even
// on cycles. Include the boundary's outgoing edges for hop/depth reporting.
// Keep all proofs for each edge so its digest matches inspect and expand.
export async function reachable(db: Sql, snapshot: Snapshot, path: string, body: Record<string, unknown>) {
  const impact = path === '/impact'
  const roots = body.root_ids ?? [body.from_id ?? body.resource_id]
  const { rows } = await db.query<GraphRow>(
    `with recursive visible as materialized (select item from lake.graph_window($1,$2,$6::text[],$7::int,$8::text)),
     links as materialized (
       select item, item->>'from' a, item->>'to' b from visible
       where item ? 'from' and ($3::text[] is null or item->>'relation'=any($3))
       and ($4::text[] is null or (item->>'private'='false' and item->>'relation'=any($4)))
     ), arcs as (
       select a src,b dst from links where $5 <> 'in'
       union select b,a from links where $5 <> 'out'
     ), walk(id,hop) as (
       select unnest($6::text[]),0
       union
       select dst,hop+1 from walk join arcs on src=id where hop < $7
     ), reached as (select distinct id from walk),
     relevant as materialized (
       select item from links where ($5 <> 'in' and a in (select id from reached))
                                or ($5 <> 'out' and b in (select id from reached))
     ), ids as (
       select id from reached union select $8::text
       union select item->>'from' from relevant union select item->>'to' from relevant
       union select item->>'owner' from relevant
     )
     select item from relevant
     union all select item from visible where item->>'id' in (select * from ids)
     union all (select item from visible where item ? 'incomplete' and item->>'owner' in (select id from reached) limit 1)
     limit 20001`,
    [snapshot.workspace_id, JSON.stringify(snapshot.sources), body.relations,
      impact ? [...dependencies] : null, body.direction ?? (impact ? 'in' : 'both'),
      roots, body.depth ?? body.max_hops ?? (body.to_id ? 6 : 1), body.to_id],
  )
  return parseGraph(rows)
}
