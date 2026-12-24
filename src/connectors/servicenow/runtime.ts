import { publicationStore } from '../../storage/s3.ts'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { privateStore } from '../../storage/local.ts'
import { ConnectorRegistry, type Registration } from '../registry.ts'
import { ensure } from '../validation.ts'
import { adapter, capabilities, fieldsFor, profile, relation, type Instance } from './adapter.ts'
import { httpsWire, TokenCache, type Credential, type Wire } from './client.ts'
import { tables, codeField } from './tables.ts'
import { publish, type Item } from '../../publish/commit.ts'
import type { Worker } from '../../sync/scan.ts'
import type { Principal } from '../../db/transaction.ts'
import type { Dispatch } from '../../runtime/dispatch.ts'
import { normalizeBatch, digest } from '../../resources/normalize.ts'

export type ConfirmedDelete = {
  source: string
  epoch: string
  externalId: string
  nativeVersion: string
  proof: string
}
export type Config = {
  local?: import('./local.ts').LocalSnow
  actor: Principal
  instances: Instance[]
  vaultRoot: string
  confirmedDeletes?: ConfirmedDelete[]
}
export async function credential(root: string, i: Instance): Promise<Credential> {
  await privateStore(root)
  const name = i.ref.slice(('vault://' + i.tenant + '/').length)
  ensure(
    i.ref === 'vault://' + i.tenant + '/' + name &&
      /^[\w-]{1,160}$/.test(name) &&
      /^[a-f0-9-]{36}$/.test(i.tenant),
    'auth',
  )
  const file = await open(
    join(root, i.tenant + '-' + name + '.json'),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  )
  try {
    const stat = await file.stat()
    ensure(
      stat.uid === process.getuid?.() && stat.isFile() && (stat.mode & 0o077) === 0 && stat.size <= 8192,
      'auth',
    )
    const data = JSON.parse(await file.readFile('utf8'))
    ensure(
      data.origin === i.origin &&
        data.connection === i.connection &&
        data.tenant === i.tenant &&
        data.configVersion === i.version,
      'auth',
    )
    return data
  } finally {
    await file.close()
  }
}
type ScopedTransport = {
  version: string
  get(path: string, signal: AbortSignal, cap: number, wire: Wire): ReturnType<ReturnType<TokenCache['client']>>
}
export function environment(
  config: Config,
  root: string,
  credentials = (i: Instance) => credential(config.vaultRoot, i),
  transport: (i: Instance) => Wire = (i) => httpsWire(i.origin, i.addresses),
  now = Date.now,
  scope?: ScopedTransport | ((instance: Instance) => ScopedTransport | undefined),
): Worker {
  const cache = new TokenCache()
  const proofs = new WeakMap<Registration, Map<string, string>>()
  const configs = new Map(config.instances.map((i) => [i.connection, i]))
  ensure(
    configs.size === config.instances.length &&
      config.instances.every((i) => i.tenant === config.actor.tenantId),
  )
  const instance = (id: string) => {
    const i = config.local?.instances.get(id) ?? configs.get(id)
    ensure(i && Date.parse(i.validUntil) > now(), 'forbidden')
    return i
  }
  return {
    origins: config.local?.origins ?? new Map(config.instances.map((i) => [i.origin, i.container])),
    catalog: tables,
    scopedCatalog(id) {
      const rules = instance(id).rules
      return tables.map((t) => {
        const rule = rules.find((r) => r.partition === t.partition)
        return rule?.itsm ? { ...t, filters: ['itsm-core'], mandatory: rule.fields } : t
      })
    },
    clock: {
      now,
      schedule(fn, ms) {
        const timer = setTimeout(fn, ms)
        return () => clearTimeout(timer)
      },
    },
    async open(binding, budget) {
      const i = instance(binding.connection)
      ensure(
        binding.tenant === i.tenant &&
          binding.origin === i.origin &&
          binding.ref === i.ref &&
          binding.version === i.version,
        'scope_changed',
      )
      const scoped = typeof scope === 'function' ? scope(i) : scope
      const local = !scoped && config.local?.instances.has(i.connection) ? config.local : undefined
      const secret = scoped || local ? undefined : await credentials(i)
      const send = transport(i)
      const wire: Wire = async (path, headers, body, signal, cap) => {
        const available = budget ? await budget.before() : cap
        signal.throwIfAborted()
        const response = await send(path, headers, body, signal, Math.min(available, cap))
        budget?.charge(response.bytes ?? Buffer.byteLength(JSON.stringify(response.data)))
        return response
      }
      const { connector, independent } = adapter(
        i,
        local
          ? local.get(i, binding, wire)
          : scoped
            ? (path, signal, cap) => scoped.get(path, signal, cap, wire)
            : cache.client(binding, secret!, wire),
        local ? i.version : (scoped?.version ?? secret!.version),
        now,
        budget?.includes,
      )
      const entry = new ConnectorRegistry().register(connector, {
        implementation: 'snow-table-v1',
        normalization: '1',
      })
      proofs.set(entry, independent)
      return entry
    },
    core: {
      current(t) {
        const i = instance(t.connectionId)
        fieldsFor(i, t)
        const c = { ...capabilities, delta: i.delta === true }
        return { tenant: c, instance: c, partition: c }
      },
      verifyCompletion: (_t, _s, page) => /^[a-f0-9]{64}$/.test(page.completionProof),
    },
    expected(_t, _s, entry) {
      const rows = proofs.get(entry)
      ensure(rows, 'incomplete')
      return rows
    },
    profile: (t) => profile(instance(t.connectionId), t, now()),
    async commit(db, l, t, base, changes, scan) {
      const i = instance(t.connectionId)
      const schema = fieldsFor(i, t)
      const readers = Object.fromEntries(
        Object.entries(i.readers).map(([actor, allowed]) => [
          actor,
          t.fields.filter((f) => allowed.includes(t.partition + '.' + f)),
        ]),
      )
      const items: Item[] = changes.map((change) => {
        ensure(change.op === 'upsert')
        const edges = Object.entries(change.fields).flatMap(([field, value]) => {
          const rel = relation(t.partition, field)
          if (!rel || typeof value !== 'string' || !value) return []
          ensure(value.length <= 256)
          return [{ field, target: value, relation: rel, locator: change.key.externalId + '#' + field }]
        })
        const visible = Object.fromEntries(
          Object.entries(readers).map(([actor, fields]) => [
            actor,
            fields.filter((f) => !codeField(f) || change.fields[f] !== null),
          ]),
        )
        return { change, edges, policy: { state: 'verified', validUntil: i.validUntil, readers: visible } }
      })
      const removed: string[] = []
      if (scan.mode !== 'delta' && !l.requested_id) {
        const ids = new Set(changes.map((c) => c.key.externalId))
        const old = await db.query<{ external_id: string; native_version: string }>(
          `select external_id,native_version from lake.resources r join lake.resource_versions v using(tenant_id,source_id,epoch,resource_id)
 where r.source_id=$1 and r.epoch=$2 and r.retired_at is null and v.valid_to is null and v.evidence->>'partition'=$3`,
          [t.sourceId, t.epoch, t.partition],
        )
        for (const oldRow of old.rows) {
          if (ids.has(oldRow.external_id)) continue
          const confirmation = config.confirmedDeletes?.find(
            (c) =>
              c.source === t.sourceId &&
              c.epoch === t.epoch &&
              c.externalId === oldRow.external_id &&
              c.nativeVersion === oldRow.native_version,
          )
          ensure(confirmation?.proof, 'forbidden')
          const key = { kind: schema.kind, externalId: oldRow.external_id }
          const batch = normalizeBatch(
            [
              {
                op: 'delete',
                key,
                proof: {
                  locator: key.externalId,
                  nativeVersion: 'deleted',
                  observedAt: new Date(now()).toISOString(),
                },
                deletionProof: confirmation.proof,
              },
            ],
            { ...profile(i, t, now()), verifyDelete: (r) => r.deletionProof === confirmation.proof },
          )
          ensure(batch.changes.length === 1)
          items.push({
            change: {
              ...batch.changes[0],
              binding: {
                tenantId: t.tenantId,
                sourceId: t.sourceId,
                epoch: t.epoch,
                connectionId: t.connectionId,
                configVersion: t.configVersion,
                accessDomainId: t.accessDomainId,
                complete: true,
              },
            },
          })
          removed.push(digest([key.kind, key.externalId]))
        }
      }
      await publish(
        db,
        { sourceId: t.sourceId, epoch: t.epoch },
        base,
        l.generation + '/' + t.partition,
        items,
        publicationStore(db, root),
      )
      return removed
    },
  }
}
export function serviceNow(config: Config, root: string): Dispatch {
  return {
    actor: config.actor,
    environment: environment(config, root),
    eventKey: () => {
      throw Error('unsupported')
    },
  }
}
