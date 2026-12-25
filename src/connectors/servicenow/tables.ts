import { ensure } from '../validation.ts'
const definitions = [
  ['sys_db_object', 'table', 'name', 'label super_class sys_scope'],
  [
    'sys_dictionary',
    'field',
    'name element',
    'column_label internal_type reference mandatory read_only max_length active sys_scope',
  ],
  [
    'sys_script',
    'business_rule',
    'name collection',
    'when order action_insert action_update action_delete action_query active sys_scope filter_condition condition script advanced template abort_action',
  ],
  ['sys_scope', 'scope', 'scope', 'name version short_description'],
  ['sys_choice', 'choice', 'name element value', 'label language sequence inactive dependent_value'],
  [
    'sys_script_include',
    'script_include',
    'name',
    'api_name client_callable description active sys_scope script',
  ],
  ['sysauto_script', 'scheduled_job', 'name', 'run_type active sys_scope script condition'],
  [
    'sys_ui_policy',
    'ui_policy',
    'short_description table',
    'order on_load reverse_if_false inherit active sys_scope conditions script_true script_false',
  ],
  ['sys_ui_policy_action', 'ui_policy_action', 'ui_policy field', 'table mandatory visible disabled cleared'],
  ['sys_script_client', 'client_script', 'name table', 'type field ui_type active sys_scope script condition applies_extended order'],
  ['sys_ui_action', 'ui_action', 'name table', 'action_name client active sys_scope condition script client_script_v2 order'],
  ['sys_security_acl', 'acl', 'name operation type', 'admin_overrides active sys_scope condition script'],
  ['sysrule_assignment','assignment_rule','name table','active order condition script'],
  ['sysrule_view','view_rule','name table','active order condition script'],
  ['sysrule_escalate','escalation_rule','name table','order condition assignment_script advanced_condition reset_condition pause_condition'],
  ['sys_data_policy2','data_policy','short_description model_table','conditions active inherit reverse_if_false'],
  ['sys_data_policy_rule','data_policy_action','field sys_data_policy','table mandatory disabled'],
  ['sys_dictionary_override','dictionary_override','name element','base_table mandatory_override read_only_override calculation_override calculation reference_qual_override reference_qual'],
  ['sysevent_email_action','notification','name collection','active condition advanced_condition event_name send_when'],
  ['sysevent_register','event','event_name','table description'],
  ['sysevent_script_action','script_action','name event_name','active order condition_script script'],
]
export const tables = definitions.map(([partition, kind, required, optional], i) => {
  const mandatory = ['sys_id', 'sys_updated_on', ...required.split(' ')]
  return {
    partition,
    kind,
    mandatory,
    fields: [...mandatory, ...optional.split(' '), 'sys_mod_count'],
    filters: [],
    extended: i >= 3,
  }
})
export const codeField = (name: string) => /^(script(_true|_false)?|conditions?|filter_condition|template|condition_script|advanced_condition|reset_condition|pause_condition|assignment_script|client_script_v2|calculation|reference_qual)$/.test(name)
export function table(name: string, fields: readonly string[], extended = false, code = false) {
  const t = tables.find((x) => x.partition === name)
  ensure(
    t &&
      (extended || !t.extended) &&
      fields.length > 0 &&
      new Set(fields).size === fields.length &&
      fields.every((k) => t.fields.includes(k) && (code || !codeField(k))) &&
      t.mandatory.every((k) => fields.includes(k)),
    'scope_changed',
  )
  return t
}
