import { randomUUID } from 'node:crypto'
import { S3Client, GetObjectCommand, PutObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3'
import type { Sql } from '../db/transaction.ts'
import { contentDigest, type ObjectStore, type Scope } from './contract.ts'
import { localStore } from './local.ts'
import { check } from '../connections/manage.ts'
export type Generation = { bucket: string; object_key: string; generation: string }
let shared: S3Client | undefined
function sdk() {
  return (shared ??= new S3Client({
    maxAttempts: 2,
    followRegionRedirects: false,
    ignoreConfiguredEndpointUrls: true,
  }))
}
function params(g: Generation, bucket: string) {
  check(g.bucket === bucket && g.generation && g.generation !== 'null')
  return { Bucket: g.bucket, Key: g.object_key, VersionId: g.generation }
}
export async function remoteRead(
  g: Generation,
  digest: string,
  bucket = process.env.S3_BUCKET!,
  client = sdk(),
) {
  const response = await client.send(new GetObjectCommand(params(g, bucket)))
  check(
    response.Body &&
      response.VersionId === g.generation &&
      response.ContentLength !== undefined &&
      response.ContentLength <= 10485760,
  )
  const bytes = Buffer.from(await response.Body.transformToByteArray())
  check(contentDigest(bytes) === digest)
  return bytes
}
const args = (s: Scope, digest: string) => [s.tenant, s.source, s.epoch, digest]
const where = "tenant_id=$1 and source_id=$2 and epoch=$3 and digest=decode($4,'hex')"
async function find(db: Sql, s: Scope, digest: string) {
  return (
    await db.query<Generation>(
      'select bucket,object_key,generation from lake.remote_objects where ' + where,
      args(s, digest),
    )
  ).rows[0]
}
// Workers publish while holding the source lock. The database pins an immutable generation.
export function publicationStore(
  db: Sql,
  root: string,
  bucket = process.env.S3_BUCKET,
  client?: S3Client,
): ObjectStore {
  if (!bucket) return localStore(root)
  const s3 = client ?? sdk()
  return {
    async get(s, digest) {
      const row = await find(db, s, digest)
      check(row)
      return remoteRead(row, digest, bucket, s3)
    },
    async put(s, bytes) {
      const digest = contentDigest(bytes)
      const prior = await find(db, s, digest)
      if (prior) {
        await remoteRead(prior, digest, bucket, s3)
        return digest
      }
      const key = randomUUID()
      const result = await s3.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: bytes,
          IfNoneMatch: '*',
          ServerSideEncryption: 'AES256',
          ChecksumSHA256: Buffer.from(digest, 'hex').toString('base64'),
        }),
      )
      check(result.VersionId && result.VersionId !== 'null')
      await remoteRead({ bucket, object_key: key, generation: result.VersionId }, digest, bucket, s3)
      await db.query("insert into lake.remote_objects values($1,$2,$3,decode($4,'hex'),$5,$6,$7)", [
        ...args(s, digest),
        bucket,
        key,
        result.VersionId,
      ])
      return digest
    },
  }
}
export async function removeRemote(db: Sql, s: Scope, digest: string) {
  const g = await find(db, s, digest)
  if (!g) return false
  await sdk().send(new DeleteObjectCommand(params(g, process.env.S3_BUCKET!)))
  await db.query('delete from lake.remote_objects where ' + where + ' and generation=$5', [
    ...args(s, digest),
    g.generation,
  ])
  return true
}
