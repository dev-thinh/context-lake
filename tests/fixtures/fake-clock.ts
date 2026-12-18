export const now = Date.parse('2026-01-01T00:00:00Z')

export function fakeClock() {
  let time = now
  const timers = new Map<() => void, number>()
  return {
    now: () => time,
    schedule(callback: () => void, delay: number) {
      timers.set(callback, time + delay)
      return () => {
        timers.delete(callback)
      }
    },
    advance(ms: number) {
      time += ms
      for (const [callback, deadline] of timers) {
        if (deadline <= time) {
          timers.delete(callback)
          callback()
        }
      }
    },
  }
}
