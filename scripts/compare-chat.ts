import { generate, verifiedCitation } from '../src/http/localAnswer.ts'

// Synthetic facts only. This isolates synthesis from retrieval and avoids reading the user's data.
const question = 'Nhóm nào phê duyệt hoàn tiền cho dự án Vân Hồ 732?'
const facts = ['Dự án Vân Hồ 732 do nhóm Lam 49 phê duyệt hoàn tiền.', 'Nhóm Đỏ 12 tiếp nhận phản hồi.']
for (const passages of [[], facts, facts, [facts[1]]]) {
  const start = performance.now()
  const raw = await generate({ question, passages })
  const candidate = JSON.parse(raw)
  const { answer } = verifiedCitation(raw, passages, question)
  const pass = passages === facts ? answer?.includes('Lam 49') && candidate.citation === 1 : !answer
  if (!pass) process.exitCode = 1
  console.log({ sources: passages.length, ms: Math.round(performance.now() - start), pass: !!pass, candidate })
}
