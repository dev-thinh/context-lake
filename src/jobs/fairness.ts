type Lane = 'control' | 'publish' | 'personal' | 'optional'
type Work = () => Promise<unknown>

// One turn per tenant within a lane. The worker bounds each round to one
// task per tenant and lane so new arrivals cannot starve the current round.
export function fairQueue() {
  const lanes: Record<Lane, Map<string, Work[]>> = {
    control: new Map(),
    publish: new Map(),
    personal: new Map(),
    optional: new Map(),
  }
  return {
    add(lane: Lane, tenant: string, run: Work) {
      const tasks = lanes[lane].get(tenant) ?? []
      tasks.push(run)
      lanes[lane].set(tenant, tasks)
    },
    async next() {
      for (const lane of Object.values(lanes)) {
        const first = lane.entries().next().value
        if (!first) continue
        const [tenant, tasks] = first
        const task = tasks.shift()!
        lane.delete(tenant)
        if (tasks.length) lane.set(tenant, tasks)
        return task()
      }
    },
    get pending() {
      return Object.values(lanes).some((l) => l.size)
    },
  }
}
