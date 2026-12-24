import { digest } from '../resources/normalize.ts'
import { analyze } from './ast.ts'
import { encoded } from './encoded.ts'

export type Input = {
  kind: string
  externalId: string
  fields: Record<string, unknown>
  locator: string
  readers: Readonly<Record<string, readonly string[]>>
}
type Term = { term: string; required: string[] }
type Ref = Term & {
  namespace: string
  relation: string
  method: string
  locator: string
  reverse: boolean
  proof: string
}
export const scriptFields = [
  'script',
  'condition',
  'assignment_script',
  'advanced_condition',
  'script_true',
  'script_false',
  'client_script_v2',
  'calculation',
]
export const extractor = 'structure-v5'
const technical = /^[a-zA-Z_][a-zA-Z0-9_]*$/
const id = /^[0-9a-f]{32}$/
export function receiverField(kind: string, fields: Record<string, unknown>) {
  return kind === 'acl' || kind === 'dictionary_override'
    ? 'name'
    : Object.hasOwn(fields, 'collection')
      ? 'collection'
      : Object.hasOwn(fields, 'model_table')
        ? 'model_table'
        : Object.hasOwn(fields, 'table')
          ? 'table'
          : ''
}
export function authorizedCode(kind: string, fields: Record<string, unknown>, readers: Input['readers']) {
  const context = receiverField(kind, fields)
  return [...scriptFields, 'filter_condition', 'template', 'conditions'].filter(
    (f) =>
      Object.hasOwn(fields, f) &&
      Object.values(readers).some((grant) => grant.includes(f) && (!context || grant.includes(context))),
  )
}
export async function structure(input: Input) {
  const { kind, fields, externalId, readers } = input
  const text = (k: string) => (typeof fields[k] === 'string' ? (fields[k] as string) : '')
  const terms: Term[] = [],
    refs: Ref[] = []
  const term = (key: string, ...required: string[]) => terms.push({ term: key, required })
  const hashes = new Map<string, string>()
  function ref(
    key: string,
    relation: string,
    required: string[],
    locator: string,
    method = 'declaration',
    namespace = 'local',
    reverse = false,
  ) {
    const evidence = { term: key, relation, required, locator, method, namespace, reverse }
    const projection = required.map((k) => {
      if (!hashes.has(k)) hashes.set(k, digest(fields[k]))
      return [k, hashes.get(k)]
    })
    refs.push({ ...evidence, proof: digest([extractor, evidence, projection]) })
  }
  if (kind === 'section') {
    term('section/' + externalId, 'body')
    for (const link of JSON.parse(text('links') || '[]')) {
      if (link.field === 'body') {
        const snow = /^lake:\/\/(mapped|[0-9a-f-]{36})\/(field|table|id)\/(\w+(?:[./]\w+)?)$/.exec(
          link.target,
        )
        if (snow) ref(snow[2] + '/' + snow[3], 'references', ['body'], link.locator, 'markdown', snow[1])
        else ref(link.target, 'references', ['body'], link.locator, 'markdown', 'file')
      } else if (['references', 'mentions', 'related'].includes(link.relation))
        ref('section/' + link.target, link.relation, ['links'], link.locator, 'json')
      else ref('unsupported_relation', 'unknown', ['links'], link.locator, 'json', 'diagnostic')
    }
    return { terms, refs }
  }
  term('id/' + externalId, 'sys_id')
  const name = text('name'),
    element = text('element')
  function declared(field: string, targetKind: string, partition: string, relation: string, reverse = false) {
    const value = text(field)
    if (!value || value.length > 256) return
    const key = id.test(value) ? 'id/' + partition + '/' + value : targetKind + '/' + value
    ref(key, relation, [field], externalId + '#' + field, 'declaration', 'local', reverse)
  }
  if (kind === 'table') {
    if (technical.test(name)) term('table/' + name, 'name')
    declared('super_class', 'table', 'sys_db_object', 'extends')
  }
  if (kind === 'field') {
    if (technical.test(name) && technical.test(element))
      term('field/' + name + '.' + element, 'name', 'element')
    declared('name', 'table', 'sys_db_object', 'defines', true)
    declared('reference', 'table', 'sys_db_object', 'references')
  }
  if (kind === 'choice' && technical.test(name) && technical.test(element))
    ref(
      'field/' + name + '.' + element,
      'has_choice',
      ['name', 'element'],
      externalId + '#element',
      'declaration',
      'local',
      true,
    )
  if (kind === 'script_include' && technical.test(name)) term('include/' + name, 'name')
  if (kind === 'acl' && /^\w+(\.\w+)?$/.test(name))
    ref((name.includes('.') ? 'field/' : 'table/') + name, 'governs', ['name'], externalId + '#name')
  if (kind === 'scope' && text('scope')) term('scope/' + text('scope'), 'scope')
  declared('sys_scope', 'scope', 'sys_scope', 'belongs_to')
  declared('table', 'table', 'sys_db_object', 'targets')
  declared('ui_policy', 'policy', 'sys_ui_policy', 'policy')
  if (kind === 'script_include' && /^(?:\w+\.)?\w+$/.test(text('api_name')) && name !== text('api_name'))
    term('include/' + text('api_name'), 'api_name')
  declared('model_table', 'table', 'sys_db_object', 'targets')
  declared('sys_data_policy', 'data_policy', 'sys_data_policy2', 'policy')
  if (kind === 'dictionary_override') {
    declared('name', 'table', 'sys_db_object', 'targets')
    if (technical.test(element) && technical.test(text('base_table')))
      ref(
        'field/' + text('base_table') + '.' + element,
        'overrides',
        ['base_table', 'element'],
        externalId + '#element',
      )
  }
  if (text('collection')) declared('collection', 'table', 'sys_db_object', 'applies_to')
  if (technical.test(text('field')) && technical.test(text('table')))
    ref('field/' + text('table') + '.' + text('field'), 'targets', ['table', 'field'], externalId + '#field')
  if (kind === 'acl' && /^\w+\.\*$/.test(name))
    ref('table/' + name.split('.')[0], 'governs_fields', ['name'], externalId + '#name')
  const binding = receiverField(kind, fields)
  const context = binding ? text(binding).split('.')[0] : ''
  if (binding && technical.test(context)) {
    const expressions =
      kind === 'business_rule'
        ? ['filter_condition', 'template']
        : ['ui_policy', 'data_policy'].includes(kind)
          ? ['conditions']
          : ['acl', 'assignment_rule', 'view_rule', 'notification', 'escalation_rule'].includes(kind)
            ? ['condition']
            : []
    for (const code of expressions) {
      if (!text(code) || !Object.values(readers).some((g) => g.includes(binding) && g.includes(code)))
        continue
      const needed = [binding, code]
      const at = externalId + '#' + code
      const { clauses, incomplete } = encoded(text(code), code === 'template')
      if (incomplete) ref('encoded', 'unknown', needed, at, 'ast', 'diagnostic')
      // Use the same receiver visibility and inheritance checks as script references.
      for (const c of clauses) {
        const loc = at + '@' + c.start + '-' + c.end
        const field = (name: string) => 'field/' + context + '.' + name.split('.')[0]
        ref(field(c.field), code === 'template' ? 'writes' : 'reads', needed, loc, 'ast')
        if (/^(N?SAMEAS|[GL]T(_OR_EQUALS)?_FIELD)$/.test(c.operator) && technical.test(c.value))
          ref(field(c.value), 'reads', needed, loc, 'ast')
      }
    }
  }
  for (const code of authorizedCode(kind, fields, readers)) {
    if (code === 'filter_condition' || code === 'template' || code === 'conditions') continue
    const script = text(code)
    if (
      !script.trim() ||
      (code === 'condition' &&
        ['acl', 'assignment_rule', 'view_rule', 'notification', 'escalation_rule'].includes(kind))
    )
      continue
    const needed = binding ? [binding, code] : [code]
    const analysis = await analyze(script)
    const at = externalId + '#' + code
    if (analysis.error) ref(analysis.error, 'unknown', needed, at, 'ast', 'diagnostic')
    for (const o of analysis.observations) {
      const loc = at + o.locator.slice('script'.length).replace('@', o.purpose ? ':' + o.purpose + '@' : '@')
      if (o.relation === 'emits' || o.relation === 'effect') {
        term('effect/' + o.relation + '/' + o.name + '/' + loc, ...needed)
        continue
      }
      if (o.relation === 'unknown') ref('dynamic', 'unknown', needed, loc, 'ast', 'diagnostic')
      else if (o.relation === 'calls' || o.relation === 'uses_table') {
        ref((o.relation === 'calls' ? 'include/' : 'table/') + o.name, o.relation, needed, loc, 'ast')
      } else if (
        technical.test(o.table ?? context) &&
        Object.values(readers).some((grant) => grant.includes(code) && (!binding || grant.includes(binding)))
      ) {
        const controls = ['setReadOnly', 'setVisible', 'setMandatory', 'setDisplay'].includes(o.purpose ?? '')
        ref(
          'field/' + (o.table ?? context) + '.' + o.name,
          controls ? 'controls' : o.relation,
          needed,
          loc,
          'ast',
        )
      }
    }
  }
  return { terms, refs }
}
