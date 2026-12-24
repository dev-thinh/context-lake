import { expect, it } from 'vitest'
import { isolated } from '../../src/documents/parse.ts'
import { eligible, localDay, scopes, validity } from '../../src/documents/validity.ts'

const today = '2026-10-01'
it('uses Vietnam midnight and distinguishes start, end, drafts and invalid dates', () => {
  expect(localDay(new Date('2026-09-30T17:00:00Z'))).toBe(today)
  expect(validity('Có hiệu lực từ 01/10/2026', today).status).toBe('current')
  expect(validity('Hiệu lực 02/10/2026', today).status).toBe('future')
  expect(validity('Hết hiệu lực từ 01/10/2026', today).status).toBe('expired')
  expect(validity('Hiệu lực đến 01/10/2026', today).status).toBe('current')
  expect(validity('Hiệu lực 31/02/2026', today).status).toBe('undated')
  expect(validity('Nhập thông tin', today).status).toBe('undated')
  const draft = validity('BẢN NHÁP — hiệu lực 2026-01-01', today)
  expect(draft.status).toBe('draft')
  expect(eligible(draft,'Có nên triển khai?')).toBe(false)
  expect(eligible(draft,'Tìm bản nháp')).toBe(true)
})

it('resets a legacy draft at a new Setext root and keeps the reference table in scope', () => {
  const block = { source:'a', heading:'NHÁP — đã ngừng sử dụng từ 01/10/2026' }
  const index = scopes([
    {...block,id:'old',line:1,body:'Old rule'},
    {...block,id:'new',line:3,body:'Sổ mới\n====\nHiệu lực từ 1/10/2026.'},
    {...block,id:'table',line:7,heading:block.heading+' / Bảng',body:'Codes'},
    {...block,id:'other',source:'b',line:8,body:'Other'},
  ],today)
  expect(index.get('old')?.validity.status).toBe('expired')
  expect(index.get('new')?.validity.status).toBe('current')
  expect(index.get('table')).toMatchObject({heading:'Sổ mới / Bảng',validity:{from:today}})
  expect(index.get('other')?.validity.status).toBe('expired')
})

it('parses mixed Markdown headings without changing body line numbers or fences', async () => {
  const sections = await isolated(Buffer.from('# NHÁP\nCũ\n\nMới\n====\nNội dung\n\nBảng\n----\nMã\n\n```md\nA\n===\n```'),'test.md')
  expect(sections.map(s=>[s.heading,s.line])).toEqual([['NHÁP',2],['Mới',6],['Mới / Bảng',10],['Mới / Bảng',12]])
})
