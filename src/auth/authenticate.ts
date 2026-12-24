import { verify, createPublicKey } from 'node:crypto'

export type Trust = { issuer: string; audience: string; publicKey: string }
const keys = new WeakMap<Trust, { pem: string; key: ReturnType<typeof createPublicKey> }>()
export function authenticate(token: string, trust: Trust) {
  try {
    const [header, payload, sig, ...extra] = token.split('.')
    const decode = (s: string) => JSON.parse(Buffer.from(s, 'base64url').toString())
    const h = decode(header)
    const cached = keys.get(trust)
    const key = cached?.pem === trust.publicKey ? cached.key : createPublicKey(trust.publicKey)
    if (cached?.key !== key) keys.set(trust, { pem: trust.publicKey, key })
    if (
      !trust.issuer ||
      !trust.audience ||
      extra.length ||
      !sig ||
      h.alg !== 'RS256' ||
      h.crit ||
      key.asymmetricKeyType !== 'rsa' ||
      (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048 ||
      !verify('RSA-SHA256', Buffer.from(header + '.' + payload), key, Buffer.from(sig, 'base64url'))
    )
      throw Error()
    const c = decode(payload)
    const now = Date.now() / 1000
    if (
      c.iss !== trust.issuer ||
      c.aud !== trust.audience ||
      typeof c.sub !== 'string' ||
      !c.sub ||
      !Number.isSafeInteger(c.exp) ||
      c.exp <= now ||
      (c.nbf !== undefined && (!Number.isSafeInteger(c.nbf) || c.nbf > now))
    )
      throw Error()
    return Object.freeze({ issuer: trust.issuer, subject: c.sub as string, expires: c.exp as number })
  } catch {
    throw Error('invalid_identity')
  }
}
export type Identity = ReturnType<typeof authenticate>
