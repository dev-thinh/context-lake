import { createHash } from 'node:crypto'

// Internal only. The caller resolves scope from authenticated DB state.
export type Scope = Readonly<{ tenant: string; source: string; epoch: string }>
export interface ObjectStore {
  // Return the SHA-256 digest only after publishing immutable bytes.
  put(scope: Scope, bytes: Buffer): Promise<string>
  get(scope: Scope, digest: string): Promise<Buffer>
}

export function contentDigest(bytes: Buffer) {
  return createHash('sha256').update(bytes).digest('hex')
}
