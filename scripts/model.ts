import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises'
import { modelHash, modelPath } from '../src/enrichment/e5.ts'
const hash = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')
const cached = await readFile(modelPath).catch(() => null)
if (!cached || hash(cached) !== modelHash) {
  const res = await fetch(
    'https://huggingface.co/Xenova/multilingual-e5-small/resolve/761b726dd34fb83930e26aab4e9ac3899aa1fa78/onnx/model_quantized.onnx',
    { signal: AbortSignal.timeout(300000) },
  )
  if (!res.ok) throw Error('model_download_failed')
  const data = new Uint8Array(await res.arrayBuffer())
  if (hash(data) !== modelHash) throw Error('e5_digest_mismatch')
  await mkdir(new URL('.', modelPath), { recursive: true })
  const part = new URL('e5-' + process.pid + '.part', modelPath)
  await writeFile(part, data)
  await rename(part, modelPath)
}
