import { serve } from './server.ts'
import { simulation } from './simulation.ts'

const config = process.env.P2_SIMULATION
if (config && new URL(process.env.WORKER_DATABASE_URL!).pathname !== '/lake_test')
  throw Error('test_database_required')
serve(true, config ? simulation(config) : undefined)
