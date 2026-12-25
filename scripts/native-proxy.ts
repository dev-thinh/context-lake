import { connect, createServer } from 'node:net'

// Podman publishes this container port only on the SSH host's loopback.
const target = Number(process.env.LAKE_NATIVE_PORT ?? 8787)
createServer(client => {
  const api = connect(target, '127.0.0.1')
  client.on('error', () => client.destroy())
  api.on('error', () => api.destroy())
  client.on('close', () => api.destroy())
  api.on('close', () => client.destroy())
  client.pipe(api).pipe(client)
}).listen(Number(process.env.LAKE_NATIVE_PROXY), '0.0.0.0')
