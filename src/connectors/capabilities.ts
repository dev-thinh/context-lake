import type { Capabilities } from '../sources/contract.js'

export type Limits = { instance: Capabilities; partition: Capabilities; tenant: Capabilities }
const flags = ['delta', 'inventory', 'explicitDeletes', 'historicalRead', 'events', 'verify'] as const

export function checkCapabilities(c: Capabilities) {
  if (
    !c ||
    !['approved_domain', 'delegated', 'replicated'].includes(c.acl) ||
    !Object.hasOwn(c, 'acl') ||
    Reflect.ownKeys(c).length !== flags.length + 1 ||
    flags.some((flag) => !Object.hasOwn(c, flag) || typeof c[flag] !== 'boolean')
  ) {
    throw new Error('Invalid pull capabilities')
  }
}

export function effectiveCapabilities(module: Capabilities, limits: Limits): Capabilities {
  const result = { ...module }
  for (const scope of [limits.instance, limits.partition, limits.tenant]) {
    checkCapabilities(scope)
    if (scope.acl !== module.acl) throw new Error('Incompatible access domain')
    for (const flag of flags) result[flag] &&= scope[flag]
  }
  return Object.freeze(result)
}
