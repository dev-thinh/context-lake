import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { InferenceSession } from 'onnxruntime-node'
import { e5Ids } from '../chunking/tokenizer.ts'

export const modelHash = 'f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193'
export const modelPath = new URL('../../artifacts/models/e5.onnx', import.meta.url)
let session: InferenceSession | undefined
export const semanticEnabled = () => !!session
export async function loadE5() {
  if (session) return
  const bytes = await readFile(modelPath)
  if (createHash('sha256').update(bytes).digest('hex') !== modelHash) throw Error('e5_digest_mismatch')
  const ort = await import('onnxruntime-node')
  session = await ort.InferenceSession.create(bytes, {
    executionProviders: ['cpu'],
    intraOpNumThreads: 2,
    interOpNumThreads: 1,
  })
}
export async function embed(text: string, role: 'query' | 'passage') {
  return (await embedBatch([e5Ids(text, role)]))[0]
}

// XLM-R uses pad id 1. Mask padding in attention and exclude it from mean pooling.
export async function embedBatch(rows: number[][]) {
  if (!session) throw Error('e5_not_loaded')
  if (!rows.length || rows.length > 8 || rows.some((r) => !r.length || r.length > 512))
    throw Error('e5_input_invalid')
  const { Tensor } = await import('onnxruntime-node')
  const width = Math.max(...rows.map((r) => r.length))
  const size = width * rows.length
  const ids = new BigInt64Array(size).fill(1n)
  const mask = new BigInt64Array(size)
  for (const [i, row] of rows.entries()) {
    ids.set(BigInt64Array.from(row, BigInt), i * width)
    mask.fill(1n, i * width, i * width + row.length)
  }
  const tensor = (v: BigInt64Array) => new Tensor('int64', v, [rows.length, width])
  const result = await session.run({
    input_ids: tensor(ids),
    attention_mask: tensor(mask),
    token_type_ids: tensor(new BigInt64Array(size)),
  })
  const data = result.last_hidden_state.data
  if (!(data instanceof Float32Array) || data.length !== size * 384) throw Error('e5_shape')
  return rows.map((row, i) => {
    const pooled = Array<number>(384).fill(0)
    const offset = i * width * 384
    for (let j = 0; j < row.length * 384; j++) pooled[j % 384] += data[offset + j]
    const norm = Math.hypot(...pooled)
    if (!Number.isFinite(norm) || !norm) throw Error('e5_output_invalid')
    return pooled.map((x) => x / norm)
  })
}
