// SDK v1. Internal DTOs, never an authorization boundary.
export type Id = string
export type Mode = 'initial' | 'delta' | 'full' | 'reconcile'
export type Capabilities = Readonly<{
  delta: boolean
  inventory: boolean
  explicitDeletes: boolean
  historicalRead: boolean
  events: boolean
  verify: boolean
  acl: 'approved_domain' | 'delegated' | 'replicated' | 'local'
}>
export type Context = Readonly<{
  tenantId: Id
  connectionId: Id
  configVersion: string
  accessDomainId: Id
  deadlineMs: number
  maxBytes: number
  maxRows: number
  signal: AbortSignal
}>
export type Target = Context &
  Readonly<{
    sourceId: Id
    epoch: string
    partition: Id
    fields: readonly string[]
    filterVersion: string
    scopeDigest: string
  }>
export type Part = {
  partition: Id
  fields: readonly string[]
  estimatedRows?: number
  status: 'available' | 'blocked' | 'unsupported' | 'unknown'
}
export type Key = { kind: string; externalId: string }
export type Proof = { nativeVersion: string; observedAt: string; locator: string }
export type Access = { policyRef: Id; version: string; validUntil: string }
export type Decision = { key: Key } & (
  { decision: 'allow'; access: Access; fields: readonly string[] } | { decision: 'deny' | 'unknown' }
)
export type Row =
  | { op: 'upsert'; key: Key; proof: Proof; access: Access; fields: Record<string, unknown>; contentRef?: Id }
  | { op: 'delete'; key: Key; proof: Proof; deletionProof: Id }
  | { op: 'unavailable'; key: Key; reason: 'acl' | 'missing' | 'unknown' }
export type Fault = {
  code:
    | 'auth'
    | 'forbidden'
    | 'throttled'
    | 'transient'
    | 'bad_cursor'
    | 'invalid_data'
    | 'scope_changed'
    | 'incomplete'
    | 'budget'
  correlationId: Id
  retryAfterMs?: number
}
export type Checkpoint = { cursor: string; coveredThrough: string }
export type WindowSpec = { lower?: string; upper: string; consistency: 'snapshot' | 'bounded' }
export type Scan = { mode: Mode; window: WindowSpec; from?: Checkpoint; page?: string }
export type Page = { rows: readonly Row[]; scopeDigest: string } & (
  | { state: 'more'; nextPage: string }
  | { state: 'complete'; checkpoint: Checkpoint; completionProof: Id }
  | { state: 'partial'; faults: readonly Fault[]; resumePage?: string }
)
export type ChangeSignal = {
  eventId: Id
  partition: Id
  externalId: string
  action: 'create' | 'update' | 'delete' | 'acl'
}
export interface PullConnector {
  readonly provider: string
  readonly contractVersion: '1'
  readonly capabilities: Capabilities
  probe(c: Context): Promise<{ containerId: Id; scopeDigest: string }>
  discover(c: Context): AsyncIterable<Part>
  begin(t: Target, mode: Mode, from?: Checkpoint): Promise<WindowSpec>
  scan(t: Target, s: Scan): Promise<Page>
  authorize(t: Target, actorRef: Id, keys: readonly Key[]): Promise<readonly Decision[]>
  read?(t: Target, keys: readonly Key[], actorRef: Id, nativeRef?: string): Promise<readonly Row[]>
  decodeEvent?(c: Context, authenticatedBody: Uint8Array): Promise<ChangeSignal>
}
export interface FileConnector {
  readonly provider: 'file'
  readonly contractVersion: '1'
  parse(
    input: AsyncIterable<Uint8Array>,
    profile: Id,
    signal: AbortSignal,
  ): AsyncIterable<{
    sectionKey: string
    locator: string
    text: string
    ordinal: number
  }>
}
