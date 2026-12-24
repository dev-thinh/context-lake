import type pg from 'pg'
import { inTransaction, type Principal, type Sql } from '../../db/transaction.ts'
import { ensure, liveAction, uuid } from '../../http/manageCommon.ts'
import { hash } from '../../connections/manage.ts'
import { acceptDecision, type Decision } from './decisions.ts'
import { values, type Instance } from './adapter.ts'
import { httpsWire, selfPath, type Wire } from './client.ts'
import { tables } from './tables.ts'

type Login = { identifier: string; secret: string; origin: string }
type Source = {
  connection_id: string; config_version: string; epoch: string; revision: string
  verified_until: Date; selection: { partition: string; fields: string[] }[]
}
type Published = { external_id: string; resource_id: string; version_id: string; native_version: string }

export async function checkPersonal(
  wire: Wire, login: Login, selection: Source['selection'], published: Published[], signal: AbortSignal,
) {
  ensure(login.identifier.trim() && login.secret && !/[\r\n:]/.test(login.identifier) && !/[\r\n]/.test(login.secret))
  const Authorization = 'Basic ' + Buffer.from(login.identifier + ':' + login.secret).toString('base64')
  async function read(path: string) {
    const response = await wire(path, { Authorization }, undefined, signal, 8 * 1024 * 1024)
      .catch(() => { throw Error('SOURCE_UNAVAILABLE') })
    if (response.status === 401) throw Error('SN_AUTH_FAILED')
    if (response.status === 429) throw Error('RATE_LIMITED')
    if (response.status === 403) return []
    const rows = (response.data as { result?: Record<string, unknown>[] })?.result
    ensure(response.status === 200 && Array.isArray(rows), 'SOURCE_UNAVAILABLE')
    return rows
  }
  const users = await read(selfPath)
  const sys_id = users[0]?.sys_id
  ensure(users.length === 1 && typeof sys_id === 'string' && /^[a-f0-9]{32}$/.test(sys_id) &&
    users[0].user_name === login.identifier, 'SN_ACCESS_DENIED')
  const records: Decision['records'] = []
  for (const { partition, fields } of selection) {
    ensure(tables.some(t => t.partition === partition) && fields.every(f => /^[a-z0-9_]+$/.test(f)))
    const items = published.filter(r => r.external_id.startsWith(partition + '/'))
    for (let i = 0; i < items.length; i += 50) {
      signal.throwIfAborted()
      const batch = new Map(items.slice(i, i + 50).map(r => [r.external_id.slice(partition.length + 1), r]))
      ensure([...batch.keys()].every(id => /^[a-f0-9]{32}$/.test(id)))
      const params = new URLSearchParams({
        sysparm_query: 'sys_idIN' + [...batch.keys()].join(','),
        sysparm_fields: fields.join(','), sysparm_limit: String(batch.size),
        sysparm_display_value: 'false', sysparm_exclude_reference_link: 'true',
      })
      const rows = await read('/api/now/table/' + partition + '?' + params)
      for (const row of rows) {
        const target = batch.get(String(row.sys_id))
        if (!target || fields.some(f => !Object.hasOwn(row, f))) continue
        // Match the exact sync fingerprint. Omitted, masked or changed fields
        // must never authorize a previously visible version.
        let current
        try { current = values(row, fields) } catch { continue }
        if (target.native_version !== current.sys_updated_on + '-' + hash(current)) continue
        batch.delete(String(row.sys_id))
        records.push({ resource_id: target.resource_id, version_id: target.version_id,
          fields, history: false, compare: false })
      }
    }
  }
  return { sys_id, records }
}

export function personalVerifier(pool: pg.Pool, owner: Principal, instances: Map<string, Instance>,
  transport: typeof httpsWire = httpsWire) {
  let busy = false
  let next = 0
  return async (source: string, expires: number, login?: Login) => {
    uuid(source)
    async function transaction<T>(work: (db: Sql) => Promise<T>) {
      const client = await pool.connect()
      try { return await inTransaction(client, owner, work) } finally { client.release() }
    }
    async function binding(db: Sql) {
      const { rows: [s] } = await db.query<Source>(`
        select t.connection_id,t.config_version,t.epoch,h.revision,c.verified_until,s.selection
        from lake.sources s join lake.streams t using(tenant_id,source_id)
        join lake.heads h using(tenant_id,source_id,epoch)
        join lake.connections c on c.tenant_id=t.tenant_id and c.connection_id=t.connection_id
        where s.tenant_id=$1 and s.source_id=$2 and s.status='active' and not t.paused
        and c.state='verified' and c.verified_until>now() and c.config_version=c.verified_version
        and c.config_version=t.config_version and c.probe_hash=t.probe_hash
        and exists(select from lake.source_grants g join lake.memberships m using(tenant_id,workspace_id,principal_id)
                   where g.source_id=s.source_id and ${liveAction})`, [owner.tenantId, source])
      ensure(s, 'AUTHZ_UNAVAILABLE')
      const instance = instances.get(s.connection_id)
      ensure(instance && instance.tenant === owner.tenantId && instance.version === s.config_version &&
        /^https:\/\/dev[0-9]+\.service-now\.com$/.test(instance.origin), 'UNSUPPORTED_CAPABILITY')
      ensure(s.selection.every(p => instance.rules.some(r => r.partition === p.partition &&
        p.fields.every(f => r.fields.includes(f)))), 'VERSION_CONFLICT')
      return { s, instance }
    }
    const { s, instance } = await transaction(binding)
    const origin = instance.origin
    if (!login) return { origin }
    ensure(origin === login.origin, 'VERSION_CONFLICT')
    ensure(!busy && Date.now() >= next, 'RATE_LIMITED')
    busy = true
    next = Date.now() + 5000
    try {
      const readPublished = async (db: Sql, revision: string) => (await db.query<Published>(`
        select r.external_id,v.resource_id,v.version_id,v.native_version from lake.resources r
        join lake.resource_versions v using(tenant_id,source_id,epoch,resource_id)
        where v.tenant_id=$1 and v.source_id=$2 and v.epoch=$3 and v.state='live'
        and v.valid_from<=$4 and (v.valid_to is null or v.valid_to>$4) limit 50001`,
        [owner.tenantId,source,s.epoch,revision])).rows
      const published = await transaction(db => readPublished(db, s.revision))
      ensure(published.length && published.length <= 50000, 'UNSUPPORTED_CAPABILITY')
      const start = Date.now()
      const verified = await checkPersonal(transport(origin, instance.addresses), login, s.selection, published,
        AbortSignal.timeout(120000))
      const until = new Date(Math.min(start + 30 * 60000, s.verified_until.getTime(), expires))
      await transaction(async db => {
        // Serialize only the final check and write with publication. Never hold
        // the source lock while contacting the PDI.
        await db.query('select source_id from lake.sources where tenant_id=$1 and source_id=$2 for update',
          [owner.tenantId, source])
        const current = await binding(db)
        ensure(current.instance === instance && current.s.epoch === s.epoch &&
          current.s.connection_id === s.connection_id && current.s.config_version === s.config_version &&
          JSON.stringify(current.s.selection) === JSON.stringify(s.selection), 'VERSION_CONFLICT')
        ensure(until.getTime() > Date.now(), 'AUTHZ_UNAVAILABLE')
        if (current.s.revision !== s.revision) {
          const latest = await readPublished(db, current.s.revision)
          ensure(latest.length <= 50000, 'UNSUPPORTED_CAPABILITY')
          verified.records = stillPublished(verified.records, published, latest)
        }
        await acceptDecision(db, {
          tenant_id: owner.tenantId, actor_id: owner.actorId, source_id: source, epoch: s.epoch,
          connection_id: s.connection_id, config_version: s.config_version,
          verified_at: new Date(start).toISOString(), valid_until: until.toISOString(), ...verified,
        })
        if (!verified.records.length)
          await db.query('update lake.developer_access set revoked=true where tenant_id=$1 and source_id=$2 and epoch=$3 and actor_id=$4',
            [owner.tenantId, source, s.epoch, owner.actorId])
      })
      return { origin, readable: verified.records.length, valid_until: until.toISOString() }
    } catch (error) {
      const code = (error as { code?: string }).code
      if (code === '57014' || code === '55P03') throw Error('VERIFICATION_BUSY')
      throw error
    } finally { busy = false }
  }
}
export type PersonalVerifier = ReturnType<typeof personalVerifier>

// A sync advances the source revision even for unchanged records. Intersect
// the PDI result with the latest publication, never promoting a new version.
export function stillPublished(records: Decision['records'], before: Published[], after: Published[]) {
  const original = new Map(before.map(row => [row.resource_id, row]))
  const current = new Map(after.map(row => [row.resource_id, row]))
  return records.filter(record => {
    const a = original.get(record.resource_id)
    const b = current.get(record.resource_id)
    return a && b && a.version_id === record.version_id && b.version_id === record.version_id &&
      a.native_version === b.native_version && a.external_id === b.external_id
  })
}
