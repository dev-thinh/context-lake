import { createHash } from 'node:crypto'

// Immutable local feature-hashing profiles. A change in tokenization,
// normalization, model, revision or dimensions requires a new profile ID.
export const dimensions = { 'fake-v1': 64, 'fake-v2': 96, 'e5-small-int8-v1': 384 } as const
export type Profile = keyof typeof dimensions

export function fakeVector(text: string, profile: Profile): number[] {
  if (!process.env.VITEST || profile === 'e5-small-int8-v1' || !Object.hasOwn(dimensions, profile))
    throw Error('unknown_profile')
  const v = Array<number>(dimensions[profile]).fill(0)
  const words = text
    .normalize('NFC')
    .toLowerCase()
    .match(/[\p{L}\p{M}\p{N}]+/gu) ?? [text]
  for (const word of words) {
    const hash = createHash('sha256').update(profile).update('\0').update(word).digest()
    v[hash.readUInt32BE() % v.length]++
  }
  const norm = Math.hypot(...v)
  return v.map((x) => x / norm)
}
