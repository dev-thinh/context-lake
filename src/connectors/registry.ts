import type { FileConnector, PullConnector } from '../sources/contract.js'
import { checkCapabilities } from './capabilities.js'

export type Pins = Readonly<{ implementation: string; normalization: string }>
export type Registration = Pins & { readonly adapter: Readonly<PullConnector> }

const required = ['probe', 'discover', 'begin', 'scan', 'authorize'] as const
const methods = [...required, 'read', 'decodeEvent'] as const
const allowed = new Set<string>(['provider', 'contractVersion', 'capabilities', ...methods])

// Only module objects from the trusted build. No loaders, discovery or source creation.
export class ConnectorRegistry {
  readonly #entries = new Map<string, Registration>()
  #file?: Pins & { readonly adapter: Readonly<FileConnector> }

  registerFile(adapter: FileConnector, pins: Pins) {
    if (
      this.#file ||
      adapter.provider !== 'file' ||
      adapter.contractVersion !== '1' ||
      typeof adapter.parse !== 'function' ||
      !pins.implementation.trim() ||
      !pins.normalization.trim() ||
      Reflect.ownKeys(adapter).some((k) => !['provider', 'contractVersion', 'parse'].includes(String(k)))
    )
      throw new Error('Incompatible or duplicate file connector')
    this.#file = Object.freeze({
      implementation: pins.implementation,
      normalization: pins.normalization,
      adapter: Object.freeze({ provider: 'file', contractVersion: '1', parse: adapter.parse.bind(adapter) }),
    })
    return this.#file
  }

  getFile() {
    if (!this.#file) throw new Error('Unregistered file connector')
    return this.#file
  }

  register(adapter: PullConnector, pins: Pins): Registration {
    const { provider, contractVersion, capabilities } = adapter
    const key = JSON.stringify([provider, contractVersion])
    checkCapabilities(capabilities)
    if (
      contractVersion !== '1' ||
      provider === 'file' ||
      typeof provider !== 'string' ||
      !provider.trim() ||
      this.#entries.has(key) ||
      !pins.implementation.trim() ||
      !pins.normalization.trim() ||
      Reflect.ownKeys(adapter).some((k) => typeof k !== 'string' || !allowed.has(k)) ||
      required.some((k) => typeof adapter[k] !== 'function') ||
      methods.some((k) => adapter[k] !== undefined && typeof adapter[k] !== 'function') ||
      ((capabilities.verify || capabilities.historicalRead) && !adapter.read) ||
      (capabilities.events && !adapter.decodeEvent)
    ) {
      throw new Error('Incompatible or duplicate connector')
    }
    const pinned: PullConnector = {
      provider,
      contractVersion,
      capabilities: Object.freeze({ ...capabilities }),
      probe: adapter.probe.bind(adapter),
      discover: adapter.discover.bind(adapter),
      begin: adapter.begin.bind(adapter),
      scan: adapter.scan.bind(adapter),
      authorize: adapter.authorize.bind(adapter),
      read: adapter.read?.bind(adapter),
      decodeEvent: adapter.decodeEvent?.bind(adapter),
    }
    const entry = Object.freeze({
      implementation: pins.implementation,
      normalization: pins.normalization,
      adapter: Object.freeze(pinned),
    })
    this.#entries.set(key, entry)
    return entry
  }

  get(provider: string, contractVersion: string): Registration {
    const entry = this.#entries.get(JSON.stringify([provider, contractVersion]))
    if (!entry) throw new Error('Unregistered connector')
    return entry
  }
}
