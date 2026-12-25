import { it, expect } from 'vitest'
import { profiles, core, devTransport, withIncludes } from '../../src/connectors/servicenow/itsm.ts'
import { structure } from '../../src/graph/structure.ts'
import { parseHTML } from 'linkedom'
import vm from 'node:vm'

it('keeps ITSM metadata scoped to core tables, field ACLs and referenced code', () => {
  const selected = withIncludes(['IncidentUtils', 'x_app.Helper'])
  const profile = (name: string) => selected.find((p) => p.partition === name)!
  expect(new Set(selected.map((p) => p.partition)).size).toBe(18)
  expect(profile('sys_choice').matches({ name: 'task' })).toBe(true)
  expect(profile('sys_choice').matches({ name: 'other' })).toBe(false)
  expect(selected.some((p) => core.includes(p.partition))).toBe(false)
  expect(profile('sys_script').fields).toEqual(
    expect.arrayContaining(['filter_condition', 'condition', 'script']),
  )
  expect(profile('sys_script').matches({ collection: 'incident' })).toBe(true)
  expect(profile('sys_script').matches({ collection: 'incident_archive' })).toBe(false)
  expect(profile('sys_security_acl').matches({ type: 'record', name: 'task.priority' })).toBe(true)
  expect(profile('sys_security_acl').matches({ type: 'record', name: 'task_other.priority' })).toBe(false)
  const includes = profile('sys_script_include')
  expect(includes.matches({ name: 'IncidentUtils' })).toBe(true)
  expect(includes.matches({ api_name: 'x_app.Helper' })).toBe(true)
  expect(includes.matches({ script: "new GlideRecord('incident')" })).toBe(true)
  expect(includes.matches({ name: 'Other' })).toBe(false)
  expect(() => withIncludes(['abc^ORactive=true'])).toThrow()
})

it('keeps existing DEV Business Rule fields on the wire without changing new connections', async () => {
  const current = profiles.find((p) => p.partition === 'sys_script')!
  const legacy = current.fields.filter((f) => !['advanced', 'template', 'abort_action'].includes(f))
  const send = async (path: string) => {
    expect(new URL(path, 'https://localhost').searchParams.get('sysparm_fields')).toBe(legacy.join(','))
    return { status: 200, count: 0, data: { result: [] } }
  }
  const client = devTransport(send, 'dev', 'fixture', [], legacy)
  await client.inspect(client.plans.find((p) => p.partition === 'sys_script')!)
  expect(devTransport(send, 'dev', 'fixture').plans.find((p) => p.partition === 'sys_script')!.fields)
    .toContain('template')
  expect(() => devTransport(send, 'dev', 'fixture', [], [...legacy, 'unexpected'])).toThrow()
})

it('ITSM DEV restricts every GET to metadata and never follows an injected encoded query', async () => {
  expect(core.length).toBe(10)
  const p = profiles.find((p) => p.partition === 'sys_script')!
  const rec = Object.fromEntries(p.fields.map((f) => [f, '']))
  Object.assign(rec, { sys_id: 'a'.repeat(32), collection: 'incident', script: 'password=redacted' })
  let n = 0
  const client = devTransport(
    async (path, headers, body) => {
      expect(body).toBeUndefined()
      const u = new URL(path, 'https://localhost')
      expect(u.pathname).toBe('/api/now/table/sys_script')
      expect(u.searchParams.get('sysparm_query')).toMatch(/^collectionINtask,incident,/)
      expect(headers.Authorization.startsWith('Basic ')).toBe(true)
      n++
      return { status: 200, count: 1, data: { result: [{ ...rec }] } }
    },
    'dev',
    'fixture',
  )
  expect((await client.inspect(p)).count).toBe(1)
  expect(client.stats.withheldCodeFields).toBe(1)
  const get = (name: string, q: string) =>
    client.get(
      '/api/now/table/' +
        name +
        '?' +
        new URLSearchParams({ sysparm_fields: p.fields.join(','), sysparm_query: q }),
      AbortSignal.timeout(1000),
      10000,
    )
  expect((await get(p.partition, 'sys_id=' + rec.sys_id)).result[0].script).toBeNull()
  await expect(get('incident', 'ORDERBYsys_id')).rejects.toThrow()
  await expect(get(p.partition, 'ORDERBYsys_id^NQactive=true')).rejects.toThrow()
  expect(n).toBe(1)
  rec.collection = 'outside'
  await expect(client.inspect(p)).rejects.toThrow()
  expect(profiles.every((p) => !core.includes(p.partition))).toBe(true)
})

it('ITSM client and server script receivers, policy targets and code visibility', async () => {
  const fields = {
    table: 'incident',
    field: 'priority',
    script:
      "g_form.setValue('priority',g_form.getValue('impact')); new GlideRecord('task'); new global.CoreUtils().send();",
  }
  const input = { kind: 'client_script', externalId: 'sys_script_client/i', locator: 'x', fields }
  const { refs } = await structure({ ...input, readers: { r: Object.keys(fields) } })
  expect(refs.map((r) => r.term)).toEqual([
    'table/incident',
    'field/incident.priority',
    'field/incident.priority',
    'field/incident.impact',
    'table/task',
    'include/global.CoreUtils',
  ])
  expect(refs.slice(2).map((r) => r.relation)).toEqual(['writes', 'reads', 'uses_table', 'calls'])
  expect(
    (await structure({ ...input, readers: { r: ['script'] } })).refs.some((r) => r.method === 'ast'),
  ).toBe(false)
})

it('probes one Script Include and merges overlapping filters independently on both scans', async () => {
  const p = profiles.find((p) => p.partition === 'sys_script_include')!
  const row = (id: string, name: string, script: string) => ({
    ...Object.fromEntries(p.fields.map((f) => [f, ''])),
    sys_id: id.repeat(32),
    name,
    script,
  })
  const shared = row('b', 'CoreUtils', "new GlideRecord('incident')")
  const extra = row('a', 'Other', '')
  let requests = 0
  const client = devTransport(
    async (path) => {
      const params = new URL(path, 'https://localhost').searchParams
      const query = params.get('sysparm_query')!
      requests++
      if (requests === 1) expect(params.get('sysparm_limit')).toBe('1')
      const result = query.startsWith('scriptLIKE') ? [shared] : [extra, shared]
      return { status: 200, count: result.length, data: { result } }
    },
    'dev',
    'fixture',
    ['CoreUtils', 'Other'],
  )
  const plan = client.plans.find((x) => x.partition === p.partition)!
  expect((await client.inspect(plan)).rule?.canary).toBe(shared.sys_id)
  expect(requests).toBe(1)
  for (const order of ['ORDERBYsys_updated_on^', '']) {
    const params = new URLSearchParams({
      sysparm_fields: p.fields.join(','),
      sysparm_query: 'sys_updated_on<2026-12-01 00:00:00^' + order + 'ORDERBYsys_id',
      sysparm_limit: '100',
    })
    const page = await client.get(
      '/api/now/table/' + p.partition + '?' + params,
      AbortSignal.timeout(1000),
      10000,
    )
    expect(page).toEqual({ count: 2, result: [extra, shared] })
  }
  expect(requests).toBe(5)
})

it('exports a standalone DEV graph with all nodes, directed field edges and stable zoom', async () => {
  const { itsmHtml } = await import('../../scripts/itsm-view.ts')
  const nodes = Array.from({ length: 121 }, (_, i) => ({
    id: 'record-' + i,
    kind: i ? 'business_rule' : 'table',
    label: !i ? 'incident' : i === 120 ? '</script><img src=x>' : 'Rule ' + i,
    source: 'dev',
    epoch: '1',
    version: '1',
    revision: '1',
    private: false,
  }))
  const edges = nodes.slice(1).map((n) => ({
    id: n.id,
    from: n.id,
    to: nodes[0].id,
    relation: 'applies_to',
    method: 'declaration',
    private: false,
    evidence: [
      {
        owner: n.id,
        version: '1',
        targetVersion: '1',
        locator: 'sys_script/private-id#collection',
        extractor: 'test',
        confidence: 1 as const,
      },
    ],
  }))
  nodes[2].kind = 'field'
  nodes[2].label = 'incident.priority'
  Object.assign(edges[1], { from: nodes[0].id, to: nodes[2].id, relation: 'defines' })
  edges.push({ ...edges[0], id: 'write', from: nodes[3].id, to: nodes[2].id, relation: 'writes' })
  const graph = { nodes, edges, gaps: [], limited: false }
  const html = await itsmHtml(graph)
  expect(html).not.toContain('private-id')
  const { document } = parseHTML(html)
  const context = vm.createContext({ document, window: {}, innerWidth: 1440, setTimeout, clearTimeout })
  const run = (code: string) => vm.runInContext(code, context)
  const element = (id: string) => document.getElementById(id)!
  Object.defineProperties(element('map'), { clientWidth: { value: 880 }, clientHeight: { value: 830 } })
  for (const s of document.querySelectorAll('script')) run(s.textContent!)
  expect(run('lookup(selected).name')).toBe('incident')
  expect(document.querySelectorAll('.node')).toHaveLength(nodes.length)
  expect(document.querySelectorAll('.edge')).toHaveLength(edges.length)
  expect(document.querySelector('#pages')).toBeNull()
  expect(run('G.nodes.every(n=>Math.abs(n.x*scale+x-440)<440 && Math.abs(n.y*scale+y-415)<415)')).toBe(true)
  const arrow = document.querySelector('[aria-label="Rule 3 → writes → incident.priority"] .shaft')
  expect(arrow?.getAttribute('marker-end')).toBe('url(#tip-writes)')
  const before = run('scale')
  element('plus').click()
  expect(run('scale')).toBeGreaterThan(before)
  expect(document.querySelector('[aria-label="Rule 3 → writes → incident.priority"] .shaft')).toBe(arrow)
  const coords = run('G.nodes.map(n=>[n.x,n.y])')
  run("$('query').value='img src'; $('query').oninput()")
  expect(document.querySelectorAll('#matches button')).toHaveLength(1)
  document.querySelector<HTMLButtonElement>('#matches button')!.click()
  expect(element('info').textContent).toContain('<img src=x>')
  expect(document.querySelector('img')).toBeNull()
  run("path=G.route(selected,'s1',view(true).edges);fit()")
  expect(run("path.join(',')")).toBe('s120,s0,s1')
  expect(document.querySelectorAll('.node')).toHaveLength(nodes.length)
  expect(run('G.nodes.map(n=>[n.x,n.y])')).toEqual(coords)
  run("activate(document.querySelector('[data-e]'))")
  expect(element('info').textContent).toContain('collection')
  nodes[1].private = true
  await expect(itsmHtml(graph)).rejects.toThrow('unsupported_graph')
})
