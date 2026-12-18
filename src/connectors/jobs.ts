import { readFileSync } from 'node:fs'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { digest } from '../resources/normalize.js'

const schema = JSON.parse(
  readFileSync(new URL('../../docs/contracts/jobs.schema.json', import.meta.url), 'utf8'),
)
const run = [
  'source_id',
  'epoch',
  'connection_id',
  'config_version',
  'partition',
  'filter_version',
  'run_id',
  'requested_seq',
]
const identity = {
  discover: ['connection_id', 'config_version', 'discovery_id'],
  sync: [...run, 'mode'],
  refresh: [...run, 'resource_ids'],
  ingest_document: ['source_id', 'epoch', 'document_id', 'upload_id', 'expected_version'],
  enrich: ['source_id', 'epoch', 'published_revision', 'manifest_id', 'profile_id'],
}
type Job = {
  schema_version: '1'
  job_id: string
  tenant_id: string
  operation_id: string
  job_kind: keyof typeof identity
  payload: Record<string, string | string[] | null>
  dedupe_key: string
}
const check = new Ajv2020({ strict: true, ownProperties: true }).compile<Job>(schema)
const counts = new Set(['epoch', 'config_version', 'filter_version', 'requested_seq', 'published_revision'])

function checked(input: unknown): Job {
  if (!check(input)) throw new Error('invalid_job')
  for (const [name, value] of Object.entries(input.payload)) {
    if (counts.has(name) && BigInt(String(value)) > 9223372036854775807n) throw new Error('invalid_counter')
  }
  return input
}
function fingerprint(job: Job) {
  const parts = identity[job.job_kind].map((k) => {
    const value = job.payload[k]
    return Array.isArray(value) ? [...value].sort() : value
  })
  return digest([job.schema_version, job.tenant_id, job.job_kind, ...parts])
}
export function createJob(input: Record<string, unknown>): Job {
  const job = checked({ ...structuredClone(input), dedupe_key: '0'.repeat(64) })
  job.dedupe_key = fingerprint(job)
  return job
}
// The worker must additionally resolve operation, foreign keys and lease from trusted DB state.
export function validateJob(input: unknown, tenantId: string): Job {
  const job = checked(structuredClone(input))
  if (job.tenant_id !== tenantId || fingerprint(job) !== job.dedupe_key) throw new Error('invalid_job')
  return job
}
