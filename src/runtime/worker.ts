import { serviceNow } from '../connectors/servicenow/runtime.ts'
import { readFileSync } from 'node:fs'
import { serve } from './server.ts'
import { simulation } from './simulation.ts'

const config = process.env.P2_SIMULATION
if (config && new URL(process.env.WORKER_DATABASE_URL!).pathname !== '/lake_test')
  throw Error('test_database_required')
const manifest = process.env.SERVICENOW_MANIFEST
if (config && manifest) throw Error('conflicting_dispatch')
serve(
  true,
  config
    ? simulation(config)
    : manifest
      ? serviceNow(JSON.parse(readFileSync(manifest, 'utf8')), process.env.OBJECT_ROOT!)
      : undefined,
)
