import { existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { it } from 'vitest'

// Run the native addon outside Vitest's VM realm, using the same Node runtime as the worker.
it.skipIf(!existsSync('artifacts/models/e5.onnx'))(
  'preserves E5 row order, masking and normalization',
  () => {
    execFileSync(process.execPath, [
      '--input-type=module',
      '-e',
      `import assert from 'node:assert/strict'
     import {loadE5,embedBatch,embed} from './src/enrichment/e5.ts'
     import {e5Ids} from './src/chunking/tokenizer.ts'
     await loadE5()
     const texts=['reset','The approval process is waiting for a supervisor','Danh sách yêu cầu']
     const vectors=await embedBatch(texts.map(t=>e5Ids(t,'passage')))
     for(const [i,t] of texts.entries()){
       const single=await embed(t,'passage')
       assert(Math.abs(Math.hypot(...vectors[i])-1)<1e-6)
       // INT8 activation scales can vary with the batch.
       assert(single.reduce((sum,x,j)=>sum+x*vectors[i][j],0)>0.98)
     }`,
    ])
  },
  30000,
)
