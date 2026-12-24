import type { Citation } from './citations.ts'
export type Branch = 'id' | 'fts' | 'alias' | 'vector' | 'graph'
export type Candidate = { citation: Citation; document: string; method: Branch; rank: number; phrase?: boolean }

// Reciprocal rank fusion, with hard priority for identity matches.
export function fuse(rows: Candidate[], limit: number) {
  const scored = new Map<string, Citation & { methods: Branch[]; score: number }>()
  const phrases = new Set<string>()
  const documents = new Map<string, string>()
  for (const { citation, method, rank, document, phrase } of rows) {
    const hit = scored.get(citation.id) ?? { ...citation, methods: [] as Branch[], score: 0 }
    if (phrase) phrases.add(citation.id)
    if (hit.methods.includes(method)) continue
    hit.methods.push(method)
    hit.score += 1 / (60 + rank)
    scored.set(hit.id, hit)
    documents.set(hit.id, document)
  }
  const counts = new Map<string, number>()
  return [...scored.values()]
    .sort(
      (a, b) =>
        Number(b.methods.includes('id')) - Number(a.methods.includes('id')) ||
        Number(b.methods.includes('alias')) - Number(a.methods.includes('alias')) ||
        Number(phrases.has(b.id)) - Number(phrases.has(a.id)) ||
        b.score - a.score ||
        a.id.localeCompare(b.id),
    )
    .filter((hit) => {
      const doc = documents.get(hit.id)!
      const n = counts.get(doc) ?? 0
      counts.set(doc, n + 1)
      return n < 3
    })
    .slice(0, limit)
}
