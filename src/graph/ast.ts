import { Worker } from 'node:worker_threads'
export type Observation = {
  relation: 'reads' | 'writes' | 'calls' | 'uses_table' | 'unknown' | 'emits' | 'effect'
  table?: string
  purpose?: string
  receiver?: string
  name: string
  locator: string
}
export type Analysis = { observations: Observation[]; error?: 'syntax' | 'limit' | 'binding' }

// Reuse a warm compiler for sequential records, never share an in-flight
// request. The worker retains no source cache, credentials or DB handles.
let idle: Worker | undefined
let expiry: NodeJS.Timeout | undefined
export async function analyze(script: string, timeout = 4000): Promise<Analysis> {
  const limited: Analysis = { observations: [], error: 'limit' }
  if (Buffer.byteLength(script) > 256 * 1024) return limited
  const worker =
    idle ??
    new Worker(new URL('./parser.ts', import.meta.url), {
      env: {},
      execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 128, stackSizeMb: 4 },
    })
  idle = undefined
  clearTimeout(expiry)
  worker.ref()
  return new Promise((resolve) => {
    const timer = setTimeout(fail, timeout)
    function fail() {
      finish(limited, false)
    }
    function received(result: Analysis) {
      finish(result, true)
    }
    function finish(result: Analysis, keep: boolean) {
      clearTimeout(timer)
      worker.off('message', received).off('error', fail).off('exit', fail)
      if (keep && !idle) {
        idle = worker
        expiry = setTimeout(() => {
          idle = undefined
          void worker.terminate()
        }, 1500).unref()
        worker.unref()
      } else void worker.terminate()
      resolve(result)
    }
    worker.once('message', received).once('error', fail).once('exit', fail)
    worker.postMessage(script)
  })
}
