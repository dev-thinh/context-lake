import { readFileSync } from 'node:fs'
import { sign } from 'node:crypto'
const tenant = readFileSync('/run/login/tenant', 'utf8')
const sub = process.argv[2] ?? 'owner'
if (process.env.PGDATABASE !== 'lake_test' && sub !== 'owner') throw Error('owner_only')
const encode = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
const data =
  encode({ alg: 'RS256' }) +
  '.' +
  encode({ iss: 'local', aud: 'lake', sub, exp: Math.floor(Date.now() / 1000) + 28800 })
const token =
  data + '.' + sign('RSA-SHA256', Buffer.from(data), readFileSync('/run/login/key')).toString('base64url')
console.log(
  'http://127.0.0.1:' + (process.env.PGDATABASE === 'lake_test' ? 8788 : 8787) + '/#' + tenant + '/' + token,
)
