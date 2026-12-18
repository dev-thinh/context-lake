import { it, expect } from 'vitest'
import { createJob, validateJob } from '../../src/connectors/jobs.js'

const base = { schema_version: '1', job_id: 'job1', operation_id: 'op1', tenant_id: 't1' }
const connection = { connection_id: 'cn1', config_version: '1' }
const epoch = { source_id: 's1', epoch: '1' }
const scan = {
  ...connection,
  ...epoch,
  partition: 'incident',
  run_id: 'r1',
  filter_version: '1',
  requested_seq: '0',
}
const samples = {
  discover: { ...connection, discovery_id: 'd1' },
  sync: { ...scan, mode: 'full' },
  refresh: { ...scan, resource_ids: ['r2', 'r1'] },
  ingest_document: { ...epoch, document_id: 'doc', upload_id: 'up', expected_version: null },
  enrich: { ...epoch, published_revision: '2', manifest_id: 'm', profile_id: 'p' },
}
it.each(Object.entries(samples))('validates and binds %s with the v1 job schema', (job_kind, payload) => {
  const job = createJob({ ...base, job_kind, payload })
  expect(validateJob(job, 't1')).toEqual(job)
  expect(() => validateJob(job, 't2')).toThrow()
  for (const patch of [
    { schema_version: '2' },
    { tenant_id: 't2' },
    { job_kind: job_kind === 'sync' ? 'refresh' : 'sync' },
    { payload: { ...payload, secret: 'secret' } },
    { dedupe_key: '0'.repeat(64) },
  ])
    expect(() => validateJob({ ...job, ...patch }, 't1')).toThrow()
})
it('rejects unbounded counters, altered scope and malformed jobs, dedupes unordered refresh IDs', () => {
  const refresh = { ...base, job_kind: 'refresh', payload: samples.refresh }
  expect(createJob(refresh).dedupe_key).toBe(
    createJob({ ...refresh, job_id: 'job2', payload: { ...scan, resource_ids: ['r1', 'r2'] } }).dedupe_key,
  )
  for (const delta of [
    { mode: 'bad' },
    { epoch: 1 },
    { epoch: '9223372036854775808' },
    { partition: undefined },
  ]) {
    expect(() => createJob({ ...base, job_kind: 'sync', payload: { ...samples.sync, ...delta } })).toThrow()
  }
  expect(() => createJob({ ...refresh, payload: { ...scan, resource_ids: ['x', 'x'] } })).toThrow()
})
