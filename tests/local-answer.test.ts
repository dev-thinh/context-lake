import { expect, it } from 'vitest'
import { prompt, citedReview, verifiedCitation, localAnswer, conflictingPassages } from '../src/http/localAnswer.ts'

const passages = ['Hoàn tiền do nhóm Kế toán phê duyệt.', 'Bộ phận Hỗ trợ tiếp nhận yêu cầu.']
const response = { citation: 1, quote: 'nhóm Kế toán', answer: 'Nhóm Kế toán.' }

it('abstains before inference on conflicting facts and preserves English summary evidence', async () => {
  const sources = ['Finance can approve requests.', 'Finance can not approve requests.']
  expect(await localAnswer({ question: 'Who approves?', passages: sources })).toEqual({answer:null, citation:null})
  expect(conflictingPassages(['Thời hạn là 5 ngày.', 'Thời hạn là 7 ngày.'])).toBe(true)
  const raw = JSON.stringify({ citation: 1, quote: sources[0], answer: 'Finance' })
  expect(verifiedCitation(raw, [sources[0]], 'Nút này có nội dung gì?').answer).toBe(sources[0])
})

it('keeps excerpts in the user message and bounds local inference', () => {
  const request = prompt({ question: 'Ai duyệt?', passages })
  expect(request.messages[0].content).not.toContain(passages[0])
  expect(request.options.num_predict).toBeLessThan(256)
  expect(request.think).toBe(false)
})

it('rejects an unsupported quote, a different passage and an absent reference', () => {
  for (const change of [{ quote: 'Tài chính' }, { citation: 2 }, { citation: 3 }, { citation: 0 }])
    expect(verifiedCitation(JSON.stringify({ ...response, ...change }), passages).answer).toBeNull()
  expect(verifiedCitation(JSON.stringify(response), passages)).toEqual({ answer: passages[0], citation: 1 })
})

it('keeps negation and refuses ambiguous quotes and mismatching identifiers', () => {
  const sentence = 'Nhóm 12 không được phép hoàn tiền.'
  const raw = JSON.stringify({ citation: 1, quote: 'được phép hoàn tiền', answer: 'được phép' })
  expect(verifiedCitation(raw, ['Quy định\n' + sentence], 'Nhóm 12 có được hoàn tiền?').answer).toBe(sentence)
  expect(verifiedCitation(raw, [sentence], 'Nhóm 13 có được hoàn tiền?').answer).toBeNull()
  expect(verifiedCitation(raw, [sentence + ' Nhóm 13 được phép hoàn tiền.']).answer).toBeNull()
})

it('rejects an invented assignment even if the citation is real', () => {
  const quote = 'Bộ phận Hỗ trợ tiếp nhận yêu cầu.'
  const raw = JSON.stringify({ citation: 2, quote, answer: 'Bộ phận Hỗ trợ duyệt hoàn tiền.' })
  expect(verifiedCitation(raw, passages, 'Ai duyệt hoàn tiền?').answer).toBeNull()
})

it('allows generated advice about different fields but binds its evidence to an original sentence', () => {
  const quote = 'Chỉ khi có xác nhận mới được đổi priority.'
  const question = 'Tôi định thay đổi incident.priority tự động, có nên triển khai?'
  const input = {question, passages: ['Cấm sửa state.', quote]}
  const advice = 'Nên kiểm tra xác nhận trước khi cập nhật.'
  expect(prompt(input).format.required).toContain('advice')
  expect(prompt({...input,question:'Rule nào đọc incident.priority?'}).format.required).not.toContain('advice')
  expect(citedReview(JSON.stringify({quote,advice}),input)).toEqual({answer:advice+'\n\n“'+quote+'”',citation:2})
  for (const invalid of [{quote:'được đổi priority.'},{advice:'Đợi 30 ngày.'},{advice:'Bật u_unverified.'},{advice:'Xem [3].'}])
    expect(citedReview(JSON.stringify({quote,advice,...invalid}),input).answer).toBeNull()
})
