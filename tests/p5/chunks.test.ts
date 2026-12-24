import { expect, it } from 'vitest'
import { isolated } from '../../src/documents/parse.ts'
import { chunks, countTokens, countBodyTokens } from '../../src/chunking/manifest.ts'

it('keeps heading ancestry and fenced Markdown intact across a leading insertion', async () => {
  const doc = '# A\n## B\nCafe\u0301 😀\n\nCafé 😀\n\n```md\n# literal\n\n[no](hidden.md)\n```'
  const parse = (text: string) => isolated(Buffer.from(text), 'guide.md')
  const before = await parse(doc)
  const after = await parse('# Intro\nNew\n' + doc)
  expect(before.map((s) => s.heading)).toEqual(['A / B', 'A / B', 'A / B'])
  expect(before[2].links).toEqual([])
  expect(before[2].body).toContain('# literal\n\n[no]')
  const manifest = (sections: typeof before) =>
    sections.flatMap((s) =>
      chunks('section', { body: s.body }, 'document/' + s.id + '#L' + s.line + '-L' + s.end),
    )
  const a = manifest(before)
  const b = manifest(after).slice(1)
  expect(a[0].text).toBe('Café 😀')
  expect(a[0].hash).toBe(a[1].hash)
  expect(a[0].parent).not.toBe(a[1].parent)
  expect(a.map((c) => c.hash)).toEqual(b.map((c) => c.hash))
  expect(a[0].locator).not.toBe(b[0].locator)
})

it('bounds E5 body tokens, preserves Unicode spans and only repeats short whole sentences', async () => {
  const sentence = 'the '.repeat(18) + 'end. '
  const text = sentence.repeat(64) + '湖😀'.repeat(650)
  const [section] = await isolated(Buffer.from(text), 'notes.txt')
  const parts = chunks('section', { body: section.body }, 'notes#L1-L1')
  expect(parts.length).toBeGreaterThan(4)
  expect(parts[1].start).toBeLessThan(parts[0].end)
  let end = 0
  for (const c of parts) {
    expect(c.start).toBeLessThanOrEqual(end)
    expect(c.end).toBeGreaterThan(end)
    if (c.start < end) {
      const repeated = text.slice(c.start, end)
      expect(repeated.trim()).toMatch(/end\.$/)
      expect(countBodyTokens(repeated)).toBeLessThanOrEqual(48)
    }
    expect(c.text).toBe(text.slice(c.start, c.end))
    expect(c.text).not.toMatch(/[\ud800-\udfff]/u)
    expect(c.tokens).toBe(countBodyTokens(c.text))
    expect(c.tokens).toBeGreaterThan(0)
    expect(c.tokens).toBeLessThanOrEqual(416)
    end = c.end
  }
  expect(end).toBe(text.length)
  expect(countTokens('word '.repeat(300))).toBe(300)
  expect(countBodyTokens(Array(300).fill('the').join(' '))).toBe(300)
  expect(countBodyTokens('hello')).toBeGreaterThan(1)
})

it('preserves escaped JSON Pointers and field-relative spans without crossing array elements', async () => {
  const nested = { rows: [{ 'a/b~': 'x '.repeat(820) }, { other: 'something' }] }
  const [s] = await isolated(Buffer.from(JSON.stringify({ result: [nested] })), 'notes.json')
  const parts = chunks('section', { body: s.body, location: s.pointer, links: '[]' }, 'notes#L1-L1')
  expect(parts.map((c) => c.text).join('')).toBe(s.body)
  expect(parts.map((c) => c.ordinal)).toEqual(parts.map((_, i) => i))
  expect(parts.length).toBeGreaterThan(3)
  expect(parts.at(-1)!.locator).toContain('/result/0/rows/1/other')
  for (const c of parts.slice(0, -1)) {
    expect(c.locator).toContain('/result/0/rows/0/a~1b~0')
    expect(c.tokens).toBeLessThanOrEqual(384)
    expect(c.text).toBe(s.body.slice(c.start, c.end))
    expect(c.text).not.toContain('something')
  }
  await expect(isolated(Buffer.from('{"x":{"a":1,"\\u0061":2}}'), 'bad.json')).rejects.toThrow()
})

it('keeps fields independently grantable and uses AST statement boundaries for long functions', () => {
  const script =
    'function first(){return 1;}\nfunction second(){\n' + 'current.status = "assigned";\n'.repeat(220) + '}'
  const fields = { name: 'safe', script, empty: '   ', excluded: null }
  const all = chunks('business_rule', fields, 'sys_script/abc')
  expect(all.filter((c) => c.field !== 'script').map((c) => c.text)).toEqual(['safe'])
  const code = all.filter((c) => c.field === 'script')
  expect(code.length).toBeGreaterThan(3)
  expect(code[0].text.trim()).toBe('function first(){return 1;}')
  expect(code.map((c) => c.text).join('')).toBe(script)
  for (const c of code.slice(1, -1)) {
    expect(c.text.trim().endsWith(';')).toBe(true)
    expect(c.parser).toContain('script')
    expect(c.tokens).toBeLessThanOrEqual(416)
    expect(c.text).toBe(script.slice(c.start, c.end))
  }
  expect(chunks('business_rule', { script: 'function (' }, 'bad')[0].parser).toContain('script-text')
})

it('keeps a fitting long section whole and never copies a restricted heading into its body', () => {
  const body = Array(350).fill('world').join(' ')
  const parts = chunks('section', { body, heading: 'confidential' }, 'document/foo#L2-L2')
  const visible = parts.filter((c) => c.field === 'body')
  expect(visible).toHaveLength(1)
  expect(visible[0].tokens).toBe(350)
  expect(JSON.stringify(visible)).not.toContain('confidential')
})

it('groups separate class methods independently without losing the class declaration', () => {
  const script = 'class Rules { first() {return 1;} second() {return 2;} }'
  const parts = chunks('script_include', { script }, 'sys_script_include/1')
  expect(parts.map((c) => c.text).join('')).toBe(script)
  expect(parts.some((c) => c.text.includes('first') && c.text.includes('second'))).toBe(false)
})

it('skips metadata that normalizes to zero E5 tokens', () => {
  expect(chunks('field', { description: '\u0002' }, 'sys_dictionary/1')).toEqual([])
})
