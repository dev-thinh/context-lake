// Resolve a technical field before looking for prose. Do not use the focused
// table for a global question or guess an inheritance chain from a field name.
export function fieldIntent(question) {
  const text = question.toLowerCase().normalize('NFD').replace(/\p{M}/gu,'').replaceAll('đ','d')
    .replace(/[\x60"']/g,'').replace(/\s+/g,' ').trim()
  if (!/\b(?:anh huong|tac dong|thay doi|doi|cap nhat|impact|affect\w*|chang\w*|update|rule\w*|ghi|doc)\b/.test(text)) return
  const qualified = text.match(/\b([a-z][a-z0-9_]*)\.([a-z][a-z0-9_]*)\b/)
  if (qualified && !['current','previous'].includes(qualified[1]))
    return { table: qualified[1], field: qualified[2] }
  const table = text.match(/\b(incident|task|problem|change_request|sc_task|sc_req_item|sc_request|cmdb_ci)\b/)?.[1]
    ?? text.match(/\b(?:bang|table|tren|on)\s+(?:bang |table )?([a-z][a-z0-9_]*)\b/)?.[1]
  const aliases = [
    ['assignment_group', /\b(?:assignment[ _-]+group|nhom (?:phan cong|duoc giao|xu ly))\b/],
    ['assigned_to', /\b(?:assigned[ _-]+to|nguoi (?:duoc giao|xu ly))\b/],
    ['work_notes', /\bwork[ _-]+notes?\b/],
    ['comments', /\b(?:additional[ _-]+)?comments\b/],
    ['short_description', /\bshort[ _-]+description\b/],
    ['cmdb_ci', /\b(?:configuration item|cmdb_ci)\b/],
    ['priority', /\b(?:priority|do uu tien)\b/],
    ['state', /\b(?:state|trang thai)\b/],
  ]
  const fields = aliases.map(([name, pattern]) => ({ name, index: text.search(pattern) }))
    .filter(f => f.index >= 0 && f.name !== table)
    .sort((a,b) => a.index - b.index).map(f => f.name)
  if (table && fields.length > 1) return {table, field: fields[0], fields}
  const field = fields[0]
    ?? text.match(/\b(?:field|truong) ([a-z][a-z0-9_]*)\b/)?.[1]
    ?? text.match(/\b[a-z][a-z0-9]*_\w+\b/g)?.find(k => k !== table)
    ?? text.match(/\b(?:thay doi|doi|change|changing|update) ([a-z][a-z0-9_]*) (?:tren|on|in)\b/)?.[1]
  if (field && table && field !== table) return { table, field }
}
