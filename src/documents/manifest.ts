import { normalizeBatch, digest } from '../resources/normalize.ts'
import type { Profile } from '../resources/validate.ts'
import type { Section } from './parse.ts'
import type { Item } from '../publish/commit.ts'
import { check } from '../connections/manage.ts'

const fields = {
  body: { type: 'text', semantic: true },
  heading: { type: 'text' },
  location: { type: 'id' },
  links: { type: 'code', link: true },
} as const
export const selection = [{ partition: 'document', fields: Object.keys(fields) }]
export function documentItems(sections: Section[], old: string[], owner: string, now = Date.now()) {
  const profile: Profile = {
    partition: 'document',
    kind: 'section',
    now,
    file: true,
    fields,
    verifyAccess: (r) => r.access.policyRef === owner,
    verifyDelete: (r) => r.deletionProof === 'replacement',
  }
  const observedAt = new Date(now).toISOString()
  const validUntil = '9999-01-01T00:00:00Z'
  const byId = new Map(sections.map((s) => [s.id, s]))
  const live = sections.map((s) => {
    const locator = 'document/' + s.id + '#L' + s.line + '-L' + s.end
    const data = {
      body: s.body,
      heading: s.heading,
      location: s.pointer || locator,
      links: JSON.stringify(s.links),
    }
    return {
      op: 'upsert',
      key: { kind: 'section', externalId: s.id },
      fields: data,
      access: { policyRef: owner, version: '1', validUntil },
      proof: { observedAt, nativeVersion: digest(data), locator },
    }
  })
  const gone = old
    .filter((id) => !byId.has(id))
    .map((id) => ({
      op: 'delete',
      key: { kind: 'section', externalId: id },
      deletionProof: 'replacement',
      proof: { observedAt, nativeVersion: 'deleted', locator: 'document/' + id },
    }))
  const batch = normalizeBatch([...live, ...gone], profile)
  check(!batch.faults.length && batch.changes.length === live.length + gone.length)
  return batch.changes.map(
    (change): Item => ({
      change,
      policy: { state: 'verified', validUntil, readers: { [owner]: Object.keys(fields) } },
      edges: byId
        .get(change.key.externalId)
        ?.links.map((edge) => ({ ...edge, field: edge.field ?? 'links' })),
    }),
  )
}
