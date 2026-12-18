import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { link, lstat, open, unlink } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { contentDigest, type Scope, type ObjectStore } from './contract.ts'

export async function privateStore(root: string) {
  const stat = await lstat(root)
  if (
    !isAbsolute(root) ||
    !stat.isDirectory() ||
    stat.uid !== process.getuid?.() ||
    (stat.mode & 0o777) !== 0o700
  )
    throw Error('unsafe_store')
}

function path(root: string, scope: Scope, digest: string) {
  const { tenant, source, epoch } = scope
  if (
    ![tenant, source].every((id) => /^[a-f0-9-]{36}$/i.test(id)) ||
    !/^[1-9]\d{0,18}$/.test(epoch) ||
    !/^[a-f0-9]{64}$/.test(digest)
  )
    throw Error('invalid_object')
  return join(root, [tenant, source.toLowerCase(), epoch, digest].join('-'))
}

async function verified(file: string, digest: string) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    if (!(await handle.stat()).isFile()) throw Error('invalid_object')
    const bytes = await handle.readFile()
    if (contentDigest(bytes) !== digest) throw Error('corrupt_object')
    return bytes
  } finally {
    await handle.close()
  }
}

// Compatibility for P0's tenant-only, manually bound inline fixtures.
export async function readLegacy(root: string, tenant: string, digest: string) {
  await privateStore(root)
  if (!/^[a-f0-9-]{36}$/.test(tenant) || !/^[a-f0-9]{64}$/.test(digest)) throw Error('invalid_object')
  return verified(join(root, tenant + '-' + digest), digest)
}

export function localStore(root: string): ObjectStore {
  return {
    async get(scope, digest) {
      await privateStore(root)
      return verified(path(root, scope, digest), digest)
    },
    async put(scope, bytes) {
      await privateStore(root)
      const digest = contentDigest(bytes)
      const dest = path(root, scope, digest)
      try {
        await verified(dest, digest)
        return digest
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
      }
      const tmp = join(root, randomUUID() + '.tmp')
      const file = await open(tmp, 'wx', 0o600)
      try {
        try {
          await file.writeFile(bytes)
          await file.sync()
        } finally {
          await file.close()
        }
        // A hard link publishes complete bytes without replacing a concurrent winner.
        try {
          await link(tmp, dest)
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
          await verified(dest, digest)
        }
        const dir = await open(root, 'r')
        try {
          await dir.sync()
        } finally {
          await dir.close()
        }
        return digest
      } finally {
        await unlink(tmp)
      }
    },
  }
}
