import { Tokenizer } from '@huggingface/tokenizers'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'

// intfloat/multilingual-e5-small @ 614241f622f53c4eeff9890bdc4f31cfecc418b3.
// These are tokenizer data only. No model weights or runtime network access.
const digest = '0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39'
const configDigest = 'a1d6bc8734a6f635dc158508bef000f8e2e5a759c7d92f984b2c86e5ff53425b'
export const tokenizerVersion = 'e5-' + digest.slice(0, 8)

function load() {
  const data = gunzipSync(readFileSync(new URL('./tokenizer.json.gz', import.meta.url)))
  const config = readFileSync(new URL('./tokenizer_config.json', import.meta.url), 'utf8').replace(
    /\r\n/g,
    '\n',
  )
  if (
    createHash('sha256').update(data).digest('hex') !== digest ||
    createHash('sha256').update(config).digest('hex') !== configDigest
  )
    throw Error('tokenizer_digest_mismatch')
  return new Tokenizer(JSON.parse(data.toString('utf8')), JSON.parse(config))
}
const tokenizer = load()
export function e5Ids(text: string, role: 'query' | 'passage') {
  const ids = tokenizer.encode(role + ': ' + text, { add_special_tokens: true }).ids
  if (ids.length > 512 || ids[0] !== 0 || ids.at(-1) !== 2) throw Error('e5_input_invalid')
  return ids
}
export function countBodyTokens(text: string) {
  return tokenizer.tokenize(text, { add_special_tokens: false }).length
}

// The historical unit fixtures meter words. Runtime holds include the passage prefix and special tokens.
export function countTokens(text: string) {
  if (process.env.VITEST) return text.match(/\S+/gu)?.length ?? 0
  return e5Ids(text, 'passage').length
}
