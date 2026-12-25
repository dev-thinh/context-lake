// Native controls keep keyboard navigation and form validation available without a framework.
function node(tag, cls, ...children) {
  const out = document.createElement(tag)
  if (cls) out.className = cls
  out.append(...children.flat().filter((v) => v != null && v !== false))
  return out
}
const block = (...a) => node('div', ...a)
const stack = (...a) => block('cl-stack', ...a)
const row = (...a) => block('cl-row', ...a)
const note = (...a) => node('small', 'cl-note', ...a)
const strong = (value) => node('strong', '', value)
const field = (text, control, hint) => {
  if (!control.hasAttribute('aria-label')) control.setAttribute('aria-label', text)
  return node('label', 'cl-field', text, control, hint && note(hint))
}
const input = (placeholder = '', type = 'text', value = '') =>
  Object.assign(node('input'), {
    type,
    placeholder,
    value,
    maxLength: 160,
    required: true,
    autocomplete: 'off',
  })
function select(choices, current) {
  const control = node('select')
  control.required = true
  for (const [key, label] of choices) control.add(new Option(label, key, false, key === current))
  return control
}
function table(columns, rows, empty) {
  if (!rows.length) return block('cl-empty', empty)
  const tr = (tag, cells) =>
    node(
      'tr',
      '',
      cells.map((c) => node(tag, '', c ?? '—')),
    )
  const scroll = block(
    'cl-scroll',
    node(
      'table',
      '',
      node('thead', '', tr('th', columns)),
      node(
        'tbody',
        '',
        rows.map((cells) => tr('td', cells)),
      ),
    ),
  )
  scroll.tabIndex = 0
  return scroll
}
const states = {
  quota: 'Tạm dừng vì hết hạn mức',
  stale: 'Cần gửi lại',
  rejected: 'Đã từ chối',
  queued: 'Đang chờ',
  running: 'Đang chạy',
  processing: 'Đang xử lý',
  published: 'Đã xuất bản',
  succeeded: 'Thành công',
  cancelled: 'Đã hủy',
  failed: 'Thất bại',
  partial: 'Một phần',
  unknown: 'Chưa xác định',
  active: 'Hoạt động',
  complete: 'Đầy đủ',
  paused: 'Đã tạm dừng',
  pending: 'Đang chờ',
  ready: 'Sẵn sàng',
  skipped: 'Bỏ qua',
  draft: 'Nháp',
  verified: 'Đã xác minh',
  error: 'Lỗi',
  disabled: 'Vô hiệu hóa',
  revoked: 'Đã thu hồi',
  expired: 'Hết hạn',
  blocked: 'Thiếu quyền',
  unsupported: 'Không hỗ trợ',
  available: 'Khả dụng',
  member: 'Thành viên',
  manager: 'Quản lý',
  read: 'Đọc',
  sync: 'Đồng bộ',
  share: 'Chia sẻ',
  manage_connection: 'Quản lý kết nối',
  upload: 'Tải lên',
  initial: 'Lần đầu',
  delta: 'Thay đổi',
  full: 'Toàn bộ',
  reconcile: 'Đối soát',
  refresh: 'Làm mới',
  test: 'Kiểm tra',
  discover: 'Khám phá',
}
const label = (key) => (Object.hasOwn(states, key) ? states[key] : (key ?? '—'))
function badge(key) {
  const tone = ['active', 'verified', 'succeeded', 'complete', 'published', 'ready'].includes(key)
    ? 'ok'
    : ['failed', 'error', 'blocked', 'expired', 'revoked'].includes(key)
      ? 'bad'
      : ['partial', 'paused', 'queued', 'pending', 'running', 'processing'].includes(key)
        ? 'wait'
        : 'neutral'
  return node('span', 'cl-badge cl-' + tone, label(key))
}
const path = encodeURIComponent
const date = (val) => (val ? new Date(val).toLocaleString('vi-VN') : '—')
const size = (n) =>
  n == null
    ? 'Chưa rõ'
    : Number(n) < 1024
      ? n + ' B'
      : Number(n) < 1048576
        ? (n / 1024).toFixed(1) + ' KiB'
        : (n / 1048576).toFixed(2) + ' MiB'
const busy = (state) => ['queued', 'running', 'processing'].includes(state)
const options = (names) => names.map((k) => [k, label(k)])

export async function renderConsole(page, root, ctx) {
  const { signal, icon, session, workspaces, workspace, navigate, toast, refresh } = ctx
  const admin = session.admin
  const workspaceName = (id) => workspaces.find((w) => w.workspace_id === id)?.name ?? id
  const workspacePicker = () =>
    select(
      workspaces.map((w) => [w.workspace_id, w.name]),
      workspace,
    )
  const main = block('console-root')
  const appendPage = (...items) => main.append(...items.filter((item) => item != null && item !== false))
  root.replaceChildren(main)
  const read = async (url, init = {}) => {
    signal.throwIfAborted()
    const value = await ctx.api(url, { ...init, signal })
    signal.throwIfAborted()
    return value
  }
  const list = async (url) => {
    const items = []
    let page = await read(url)
    for (;;) {
      items.push(...page.items)
      if (!page.next_cursor) return items
      page = await read(url + (url.includes('?') ? '&' : '?') + 'cursor=' + path(page.next_cursor))
    }
  }
  const write = (url, body, method = 'POST', version) => {
    const headers = {}
    if (method !== 'POST' || version) {
      if (!version) throw Error('Thiếu phiên bản. Vui lòng tải lại.')
      headers['If-Match'] = String(version).startsWith('"') ? version : '"' + version + '"'
    }
    return read(url, { method, headers, body })
  }
  const message = (err) =>
    err.code === 'SN_AUTH_FAILED'
      ? 'ServiceNow từ chối thông tin đăng nhập. Kiểm tra tài khoản hoặc OAuth.'
      : err.code === 'SN_ACCESS_DENIED'
        ? 'Không có bảng nào đọc được. Kiểm tra quyền, dữ liệu và các trường bắt buộc.'
        : err.status === 403
          ? 'Bạn không có quyền thực hiện thao tác này.'
          : err.status === 409 || err.status === 412
            ? 'Dữ liệu đã thay đổi. Tải lại và kiểm tra trước khi tiếp tục.'
            : err.status === 400
              ? 'Thông tin không hợp lệ. Kiểm tra lại các trường đã nhập.'
              : err.status === 429
                ? 'Đã đạt giới hạn. Kiểm tra dung lượng hoặc thử lại sau.'
                : err.status === 503
                  ? 'Nguồn chưa sẵn sàng. Kiểm tra lại kết nối.'
                  : err.message || 'Không thể thực hiện thao tác.'
  function button(text, action, name, style = '') {
    const b = node('button', 'cl-btn ' + style, name && icon(name), text)
    b.type = 'button'
    b.onclick = async () => {
      b.disabled = true
      try {
        await action()
      } catch (e) {
        if (!signal.aborted) toast(message(e))
      } finally {
        b.disabled = false
      }
    }
    return b
  }
  const primary = (text, action, name = 'plus') => button(text, action, name, 'cl-primary')
  const reload = () => button('Tải lại', refresh, 'refresh-cw')
  const title = (name, description, ...actions) =>
    block('cl-head', block('', node('h1', '', name), note(description)), row(...actions))
  const identity = (name, sub, symbol) =>
    block('cl-identity', block('cl-symbol', icon(symbol)), block('', strong(name), note(sub)))
  const card = (name, content, ...actions) =>
    node('section', 'cl-card', block('cl-head', node('h2', '', name), row(...actions)), content)
  const done = async (text) => {
    await refresh()
    toast(text)
  }
  // Refresh pending rows in place. Leave controls alone while the user is working.
  function watch(pending, update, allowFocus = false) {
    if (!pending()) return
    let timer
    let failed = false
    async function tick() {
      if (signal.aborted || !main.isConnected) return
      if (
        !document.hidden &&
        !main.querySelector('dialog[open]') &&
        (allowFocus || !main.contains(document.activeElement))
      ) {
        try {
          await update()
          failed = false
        } catch (e) {
          if (!signal.aborted && !failed) toast(message(e))
          failed = true
        }
      }
      if (pending() && !signal.aborted) timer = setTimeout(tick, failed ? 15000 : 3500)
    }
    timer = setTimeout(tick, 2500)
    signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
  }

  function modal(name, controls, submit, action, danger = false) {
    signal.throwIfAborted()
    const close = button('', () => d.close(), 'x', 'cl-close')
    close.setAttribute('aria-label', 'Đóng')
    const cancel = button(submit ? 'Quay lại' : 'Đóng', () => d.close())
    const error = block('cl-warning')
    error.setAttribute('role', 'alert')
    const save = submit && node('button', 'cl-btn ' + (danger ? 'cl-danger' : 'cl-primary'), submit)
    const form = node(
      'form',
      'cl-stack',
      block('cl-head', node('h2', '', name), close),
      controls,
      error,
      block('cl-footer', cancel, save),
    )
    const d = node('dialog', 'cl-dialog', form)
    d.setAttribute('aria-label', name)
    const dispose = () => {
      d.close()
      d.remove()
    }
    signal.addEventListener('abort', dispose, { once: true })
    d.onclose = () => {
      d.remove()
      signal.removeEventListener('abort', dispose)
    }
    form.onsubmit = async (ev) => {
      ev.preventDefault()
      if (!save || save.disabled) return
      save.disabled = true
      error.replaceChildren()
      try {
        if ((await action(d)) !== false) d.close()
      } catch (e) {
        if (signal.aborted) return
        if ([409, 412].includes(e.status)) {
          error.append(message(e), reload())
          save.hidden = true
        } else error.textContent = message(e)
      } finally {
        save.disabled = false
      }
    }
    main.append(d)
    d.showModal()
    form.querySelector('input:not(:disabled),select:not(:disabled)')?.focus()
    return d
  }
  const confirm = (name, detail, text, action) => modal(name, detail, text, action, true)
  function inviteAccept() {
    const code = input('Mã lời mời')
    modal('Tham gia không gian', field('Mã lời mời', code), 'Chấp nhận', async () => {
      await write('/invitations/' + path(code.value.trim()) + '/accept', {})
      await done('Đã tham gia không gian')
    })
  }

  async function administration() {
    const join = button('Nhận lời mời', inviteAccept)
    if (!admin) {
      main.append(title('Không gian làm việc', 'Bạn không có quyền quản trị.', join))
      return
    }
    function createWorkspace() {
      const name = input()
      modal('Tạo không gian', field('Tên không gian', name), 'Tạo', async () => {
        await write('/workspaces', { name: name.value.trim() })
        await done('Đã tạo không gian')
      })
    }
    function register() {
      const name = input(),
        issuer = input(),
        subject = input()
      modal(
        'Đăng ký tài khoản',
        stack(
          field('Tên hiển thị', name),
          field('Nhà cung cấp danh tính (issuer)', issuer),
          field('Định danh (subject)', subject),
        ),
        'Đăng ký',
        async () => {
          await write('/principals', {
            issuer: issuer.value,
            subject: subject.value,
            display_name: name.value,
          })
          await done('Đã đăng ký tài khoản')
        },
      )
    }
    const [people, sources, grants] = await Promise.all([
      list('/principals'),
      list('/sources'),
      list('/grants'),
    ])
    const shared = sources.filter((s) => s.provider !== 'file')
    const person = (id) => people.find((p) => p.principal_id === id)?.display_name ?? id
    const sourceName = (id) => shared.find((s) => s.source_id === id)?.name ?? id
    const rolePicker = (current) => select(options(['member', 'manager']), current)
    async function audit() {
      const events = block('')
      const more = button('Tải tiếp', async () => load(cursor))
      let cursor
      async function load(next) {
        const data = await read('/audit' + (next ? '?cursor=' + path(next) : ''))
        events.append(
          table(
            ['Thời điểm', 'Tài khoản', 'Hành động', 'Kết quả'],
            data.items.map((e) => [date(e.at), person(e.actor_id), label(e.action), e.outcome]),
            'Chưa có sự kiện.',
          ),
        )
        cursor = data.next_cursor
        more.hidden = !cursor
      }
      await load()
      modal('Nhật ký quản trị', stack(events, more))
    }
    const ws = workspacePicker()
    const panels = stack()
    appendPage(
      title(
        'Quản trị',
        'Quản lý thành viên và quyền trên từng nguồn.',
        button('Nhật ký', audit, 'history'),
        join,
        button('Đăng ký tài khoản', register),
        primary('Tạo không gian', createWorkspace),
      ),
      workspaces.length
        ? field('Không gian làm việc', ws)
        : block('cl-empty', 'Tạo không gian đầu tiên để mời thành viên.'),
      panels,
    )
    async function render() {
      const id = ws.value
      if (!id) return
      panels.replaceChildren(note('Đang tải…'))
      const base = '/workspaces/' + path(id)
      const [members, mounts] = await Promise.all([list(base + '/members'), list(base + '/sources')])
      if (id !== ws.value) return
      const here = workspaceName(id)
      const rights = grants.filter((g) => g.workspace_id === id && g.scope_type === 'source')
      const memberPath = (m) => base + '/members/' + path(m.membership_id)
      function invite(direct) {
        const who = select(
          people
            .filter((p) => p.status !== 'locked' && !members.some((m) => m.principal_id === p.principal_id))
            .map((p) => [p.principal_id, p.display_name + ' · ' + p.principal_id.slice(0, 8)]),
        )
        const role = rolePicker()
        const code = block('cl-result')
        if (!who.options.length) return toast('Không có tài khoản để thêm. Hãy đăng ký tài khoản mới.')
        const verb = direct ? 'Thêm thành viên' : 'Mời thành viên'
        modal(
          verb,
          stack(
            strong(here),
            field('Tài khoản', who),
            field('Vai trò', role),
            !direct && note('Mã mời có hiệu lực trong 7 ngày.'),
            code,
          ),
          verb,
          async (d) => {
            const body = { principal_id: who.value, role: role.value }
            if (direct) {
              await write(base + '/members', body)
              await done('Đã thêm thành viên')
            } else {
              const result = await write('/invitations', {
                ...body,
                workspace_id: id,
                expires_at: new Date(Date.now() + 604800000).toISOString(),
              })
              code.append(strong('Mã lời mời'), node('code', '', result.invitation_id))
              d.querySelector('.cl-primary').hidden = true
              role.disabled = who.disabled = true
              return false
            }
          },
        )
      }
      function edit(m) {
        const role = rolePicker(m.role)
        modal(
          'Đổi vai trò',
          stack(strong(person(m.principal_id) + ' · ' + here), field('Vai trò', role)),
          'Lưu',
          async () => {
            await write(memberPath(m), { role: role.value }, 'PATCH', m.etag)
            await done('Đã đổi vai trò')
          },
        )
      }
      function remove(name, detail, url, version) {
        confirm(
          name,
          stack(strong(here), detail, note('Các không gian khác giữ nguyên quyền truy cập.')),
          'Xác nhận thu hồi',
          async () => {
            await write(url, undefined, 'DELETE', version)
            await done('Đã thu hồi')
          },
        )
      }
      function attach() {
        const source = select(
          shared
            .filter((s) => !mounts.some((m) => m.source_id === s.source_id))
            .map((s) => [s.source_id, s.name]),
        )
        if (!source.options.length) return toast('Không còn nguồn khả dụng để gắn.')
        modal('Gắn nguồn', stack(strong(here), field('Nguồn dữ liệu', source)), 'Gắn nguồn', async () => {
          await write(base + '/sources', { workspace_id: id, source_id: source.value })
          await done('Đã gắn nguồn')
        })
      }
      function grant() {
        if (!members.length || !mounts.length)
          return toast('Cần có thành viên và nguồn đã gắn trước khi cấp quyền.')
        const who = select(
          members.map((m) => [m.principal_id, person(m.principal_id) + ' · ' + m.principal_id.slice(0, 8)]),
        )
        const source = select(mounts.map((m) => [m.source_id, sourceName(m.source_id)]))
        const action = select(options(['read', 'sync', 'manage_connection', 'share', 'upload']))
        const expires = Object.assign(input('', 'datetime-local'), { required: false })
        modal(
          'Cấp quyền',
          stack(
            strong(here),
            field('Thành viên', who),
            field('Nguồn', source),
            field('Quyền', action),
            field('Hết hạn (tùy chọn)', expires),
          ),
          'Cấp quyền',
          async () => {
            await write('/grants', {
              principal_id: who.value,
              workspace_id: id,
              scope_type: 'source',
              scope_id: source.value,
              action: action.value,
              ...(expires.value && { expires_at: new Date(expires.value).toISOString() }),
            })
            await done('Đã cấp quyền')
          },
        )
      }
      panels.replaceChildren(
        card(
          'Thành viên · ' + members.length,
          table(
            ['Tài khoản', 'Vai trò', 'Hết hạn', 'Thao tác'],
            members.map((m) => [
              identity(person(m.principal_id), m.principal_id, 'users'),
              label(m.role),
              date(m.expires_at),
              row(
                button('Đổi vai trò', () => edit(m)),
                button('Loại bỏ', () =>
                  remove(
                    'Loại thành viên',
                    person(m.principal_id) +
                      ' sẽ mất quyền truy cập qua không gian này. Số quyền liên quan: ' +
                      rights.filter((g) => g.principal_id === m.principal_id).length,
                    memberPath(m),
                    m.etag,
                  ),
                ),
              ),
            ]),
            'Chưa có thành viên.',
          ),
          button('Thêm thành viên', () => invite(true)),
          primary('Mời thành viên', () => invite(false)),
        ),
        card(
          'Nguồn đã gắn',
          table(
            ['Nguồn', 'Số quyền', 'Thao tác'],
            mounts.map((m) => {
              const count = rights.filter((g) => g.scope_id === m.source_id).length
              return [
                sourceName(m.source_id),
                count,
                button('Gỡ nguồn', () =>
                  remove(
                    'Gỡ nguồn',
                    sourceName(m.source_id) +
                      ' sẽ không còn truy cập được từ đây. Số quyền liên quan: ' +
                      count,
                    base + '/sources/' + path(m.source_id),
                    m.etag,
                  ),
                ),
              ]
            }),
            'Chưa gắn nguồn nào.',
          ),
          button('Gắn nguồn', attach, 'database'),
        ),
        card(
          'Quyền truy cập',
          table(
            ['Thành viên', 'Nguồn', 'Quyền', 'Thao tác'],
            rights.map((g) => [
              person(g.principal_id),
              sourceName(g.scope_id),
              stack(label(g.action), g.expires_at && note('Hết hạn ' + date(g.expires_at))),
              button('Thu hồi', () =>
                remove(
                  'Thu hồi quyền',
                  person(g.principal_id) +
                    ' sẽ mất quyền ' +
                    label(g.action) +
                    ' trên ' +
                    sourceName(g.scope_id) +
                    '.',
                  '/grants/' + path(g.grant_id),
                  g.etag,
                ),
              ),
            ]),
            'Chưa cấp quyền trên nguồn nào.',
          ),
          button('Cấp quyền', grant, 'shield-check'),
        ),
      )
    }
    ws.onchange = () => render().catch((e) => panels.replaceChildren(message(e)))
    await render()
  }

  const connectionPath = (c) => '/connections/' + path(c.connection_id)
  const sourcePath = (s) => '/sources/' + path(s.source_id)
  function vaultField() {
    const secret = input('vault://…', 'password')
    secret.maxLength = 500
    secret.autocomplete = 'new-password'
    secret.pattern = 'vault://[a-zA-Z0-9_\\-]+/[a-zA-Z0-9_\\-]{1,160}'
    return {
      secret,
      control: field(
        'Tham chiếu OAuth trong Vault',
        secret,
        'Chỉ nhập đường dẫn vault://' + session.tenant_id + '/tên-khóa. Không nhập mật khẩu hoặc token.',
      ),
    }
  }
  async function connect() {
    const domains = await list('/access-domains')
    const domain = input('UUID')
    const known = select([['', 'Miền mới'], ...domains.map((d) => [d.access_domain_id, d.name])])
    known.required = false
    known.onchange = () => {
      domain.value = known.value
    }
    const provider = select([['servicenow', 'ServiceNow']])
    const name = input('Ví dụ: ServiceNow DEV'),
      url = input('https://…', 'url')
    url.pattern = 'https://[a-z0-9.\\-]+/?'
    const { secret, control } = vaultField()
    modal(
      'Thêm kết nối',
      stack(
        field('Loại kết nối', provider),
        field('Tên kết nối', name),
        field('Địa chỉ máy chủ', url),
        domains.length > 0 && field('Miền hiện có', known),
        field('Miền truy cập (UUID)', domain),
        control,
        note('OAuth 2.0 · Client Credentials. Sau khi lưu, chọn Kiểm tra để xác minh quyền.'),
      ),
      'Lưu kết nối',
      async () => {
        await write('/connections', {
          name: name.value.trim(),
          base_url: url.value,
          provider: provider.value,
          auth_type: 'oauth_client_credentials',
          secret_ref: secret.value,
          access_domain_id: domain.value,
        })
        secret.value = ''
        await done('Đã lưu kết nối')
      },
    )
  }
  function rotate(c) {
    const { secret, control } = vaultField()
    modal(
      'Đổi thông tin xác thực',
      stack(
        strong(c.name),
        control,
        note('Cấu hình mới cần kiểm tra và phê duyệt lại. Tác vụ dùng cấu hình cũ sẽ dừng.'),
      ),
      'Lưu thay đổi',
      async () => {
        await write(connectionPath(c), { secret_ref: secret.value }, 'PATCH', c.config_version)
        secret.value = ''
        await done('Đã cập nhật kết nối')
      },
    )
  }
  function disconnect(c) {
    confirm(
      'Ngắt kết nối',
      stack(
        strong(c.name + ' · v' + c.config_version),
        'Mọi tác vụ dùng kết nối này sẽ dừng. Nguồn không còn kết nối hợp lệ có thể mất quyền đọc. Dữ liệu đã xuất bản không bị xóa.',
      ),
      'Ngắt kết nối',
      async () => {
        await write(connectionPath(c), undefined, 'DELETE', c.config_version)
        await done('Đã ngắt kết nối')
      },
    )
  }
  async function probe(c, kind, existing) {
    const op = await write(connectionPath(c) + '/' + kind, {})
    const link = button('Xem tác vụ', () => navigate('jobs'), 'activity')
    const status = stack(note('Đang chờ xử lý…'))
    status.setAttribute('role', 'status')
    const d = modal(label(kind) + ' · ' + c.name, stack(status, note(op.operation_id), link))
    try {
      const attempts = kind === 'discover' ? 135 : 30
      for (let i = 0; i < attempts && d.open; i++) {
        const current = kind === 'test' ? await read(connectionPath(c)) : null
        const result = current
          ? {
              state:
                current.status === 'verified'
                  ? 'succeeded'
                  : current.status === 'draft'
                    ? 'queued'
                    : 'failed',
              stage: kind,
            }
          : await read('/operations/' + path(op.operation_id))
        if (!d.open) break
        status.replaceChildren(row(badge(result.state), label(result.stage)), note(result.error_code))
        if (busy(result.state)) {
          if (kind === 'discover')
            status.append(note('Đang kiểm tra quyền đọc từng bảng. Có thể mất đến hai phút.'))
          await new Promise((resolve) => setTimeout(resolve, 1000))
          continue
        }
        if (result.state === 'succeeded' || result.state === 'partial') {
          if (kind === 'discover') {
            const info = await read('/discoveries/' + path(op.discovery_id))
            if (d.open && admin) {
              d.close()
              chooseScope(info, c.name, existing)
            } else if (d.open) status.append(note('Cần quản trị viên duyệt phạm vi.'))
          } else {
            if (d.open) {
              if (current.status === 'verified')
                status.append(
                  primary(
                    'Khám phá',
                    () => {
                      d.close()
                      return probe(current, 'discover', existing)
                    },
                    'search',
                  ),
                )
              else status.append(badge(current.status))
            }
          }
        }
        status.append(reload())
        return
      }
      if (d.open) status.append(note('Tiếp tục theo dõi trong mục Công việc.'))
    } catch (e) {
      if (d.open) status.replaceChildren(message(e), reload())
    }
  }
  function chooseScope(info, defaultName = '', existing) {
    const ws = workspacePicker(),
      name = input('Tên nguồn', 'text', defaultName)
    const minutes = Object.assign(input('60', 'number', '60'), { min: '1', max: '1440' })
    if (existing?.sync_policy) minutes.value = existing.sync_policy.interval_seconds / 60
    const vectors = Object.assign(node('input'), {
      type: 'checkbox',
      checked: localE5 && existing?.embedding_policy?.mode !== 'off',
    })
    const grantSelf =
      !existing && catalog?.connections.some((x) => x.connection_id === info.connection_id)
        ? Object.assign(node('input'), { type: 'checkbox', checked: true })
        : null
    const partitions = info.partitions ?? []
    const coreScope = partitions.some((p) => p.filter_ids?.includes('itsm-core'))
    if (coreScope && !existing) name.value = ('ITSM Core · ' + defaultName).slice(0, 160)
    const choices = partitions.map((p) => {
      const required = p.required_fields ?? []
      const previous = existing?.selection?.find((s) => s.partition === p.partition)
      const enabled = node('input')
      enabled.type = 'checkbox'
      enabled.disabled =
        p.status !== 'available' || !p.fields.length || required.some((f) => !p.fields.includes(f))
      const scoped = p.filter_ids?.includes('itsm-core')
      enabled.checked = (!!previous || scoped) && !enabled.disabled
      const filter = select(
        scoped
          ? [['itsm-core', 'Chỉ cấu hình ITSM Core']]
          : [['', 'Không lọc'], ...(p.filter_ids ?? []).map((f) => [f, f])],
        previous?.filter_id,
      )
      filter.required = false
      filter.disabled = !!scoped
      const fields = p.fields.map((f) => {
        const check = Object.assign(node('input'), {
          type: 'checkbox',
          checked: required.includes(f) || !!previous?.fields.includes(f),
          disabled: required.includes(f),
        })
        return { f, check, element: node('label', 'cl-check', check, f, check.disabled && note('Bắt buộc')) }
      })
      const settings = stack(row(fields.map((f) => f.element)), field('Bộ lọc', filter))
      settings.hidden = !enabled.checked
      enabled.onchange = () => {
        settings.hidden = !enabled.checked
      }
      const element = block(
        'cl-inset',
        row(
          node('label', 'cl-check', enabled, strong(p.partition)),
          badge(p.status),
          note(p.reason || (p.estimated_rows == null ? 'Chưa rõ số dòng' : p.estimated_rows + ' dòng')),
        ),
        settings,
      )
      return { p, enabled, fields, filter, element }
    })
    const missing = choices.filter((c) => c.enabled.disabled).map((c) => c.p.partition)
    const scope = stack(
      coreScope &&
        block(
          'cl-inset',
          strong('ITSM Core · Cấu hình và rule'),
          note(catalog?.core?.join(' · ')),
          note('Không lấy nội dung phiếu. Mã được phân tích tĩnh trên máy này.'),
        ),
      note('Chỉ chọn các bảng và trường cần đồng bộ. Kết quả hết hạn lúc ' + date(info.expires_at) + '.'),
      existing ? strong(existing.name) : field('Tên nguồn', name),
      !existing && field('Không gian làm việc', ws),
      field('Chu kỳ đồng bộ (phút)', minutes),
      localE5 && node('label', 'cl-check', vectors, 'Tìm kiếm ngữ nghĩa bằng E5 trên máy này'),
      choices.length
        ? choices.map((c) => c.element)
        : note('Không có bảng khả dụng. Kiểm tra lại quyền kết nối.'),
    )
    modal('Chọn phạm vi', scope, 'Xem dự toán', async (d) => {
      const selection = choices
        .filter((c) => c.enabled.checked)
        .map(({ p, fields, filter }) => {
          const selected = fields.filter((f) => f.check.checked).map((f) => f.f)
          if (!selected.length) throw Error('Chọn ít nhất một trường cho ' + p.partition + '.')
          return {
            partition: p.partition,
            fields: selected,
            ...(filter.value && { filter_id: filter.value }),
          }
        })
      if (!selection.length) throw Error('Chọn ít nhất một bảng.')
      const body = {
        connection_id: info.connection_id,
        discovery_id: info.discovery_id,
        selection,
        sync_policy: { interval_seconds: Number(minutes.value) * 60, reconcile_seconds: 86400 },
        embedding_policy: { mode: vectors.checked ? 'selective' : 'off' },
      }
      const estimate = info.estimate
      modal(
        'Duyệt phạm vi',
        stack(
          strong(existing?.name ?? name.value.trim() + ' · ' + workspaceName(ws.value)),
          note(
            'Cấu hình v' +
              info.config_version +
              ' · Mỗi ' +
              minutes.value +
              ' phút · Đối soát hằng ngày · ' +
              (vectors.checked ? 'E5 đa ngôn ngữ · 384 chiều · Xử lý trên máy' : 'Không tạo embedding'),
          ),
          table(
            ['Bảng', 'Trường', 'Bộ lọc', 'Dòng ước tính'],
            selection.map((s) => [
              s.partition,
              s.fields.join(', '),
              s.filter_id ?? 'Không lọc',
              partitions.find((p) => p.partition === s.partition).estimated_rows,
            ]),
          ),
          block(
            'cl-inset',
            'Dự toán khi khám phá · ' +
              (estimate?.requests ?? 'Chưa rõ') +
              ' yêu cầu · ' +
              size(estimate?.bytes),
            note(
              coreScope
                ? 'Chỉ đọc cấu hình liên quan 10 bảng ITSM. Mỗi lượt tối đa 5 phút, 240 yêu cầu và 48 MiB.'
                : 'Nên bắt đầu với một bảng nhỏ. Mỗi lượt đồng bộ có giới hạn 60 giây, 100 yêu cầu và 10 MiB.',
            ),
          ),
          grantSelf && node('label', 'cl-check', grantSelf, 'Cấp quyền đọc cho tôi trong không gian này'),
          missing.length > 0 && note('Bảng không thể chọn: ' + missing.join(', ')),
          note(
            existing
              ? 'Khi duyệt, hệ thống sẽ đồng bộ lại nguồn. Không thể đổi bảng hoặc trường của nguồn đang gắn ở nhiều không gian.'
              : 'Lần đồng bộ đầu tiên bắt đầu khi duyệt. Chỉ có thể tìm dữ liệu sau khi xuất bản.',
          ),
        ),
        'Duyệt và đồng bộ',
        async () => {
          const result = existing
            ? await write(sourcePath(existing), body, 'PATCH', existing.etag)
            : await write('/sources', { ...body, name: name.value.trim(), workspace_id: ws.value })
          d.close()
          let notice = result.reused
            ? 'Nguồn đã tồn tại'
            : 'Đã xếp lịch đồng bộ. Xem tiến độ từng nhóm trong Nguồn dữ liệu.'
          if (grantSelf?.checked && !result.reused)
            try {
              await write('/grants', {
                workspace_id: ws.value,
                scope_id: result.source_id,
                scope_type: 'source',
                action: 'read',
                principal_id: session.actor_id,
              })
            } catch {
              notice = 'Đã yêu cầu đồng bộ. Hãy cấp quyền đọc trong Quản trị.'
            }
          toast(notice)
          await navigate(result.reused ? 'sources' : 'jobs')
        },
      )
      return false
    })
  }

  function runTable(runs) {
    return table(
      ['Loại', 'Trạng thái', 'Bắt đầu', 'Kết thúc', 'Phiên bản', 'Bao phủ'],
      runs.map((r) => [
        label(r.mode),
        badge(r.state),
        date(r.started_at),
        date(r.finished_at),
        r.published_revision,
        badge(r.coverage),
      ]),
      'Chưa có lần chạy nào.',
    )
  }
  async function sourceDetails(s, canSync) {
    const base = sourcePath(s)
    const info = await read(base + '/status')
    const parts = info.partitions ?? []
    const tools = row()
    if (admin && info.sync_policy)
      tools.append(
        button('Đổi phạm vi', async () => {
          const connections = (await list('/connections')).filter((c) => c.status !== 'revoked')
          const choice = select(connections.map((c) => [c.connection_id, c.name]))
          modal(
            'Kiểm tra lại kết nối',
            stack(
              strong(info.name),
              field('Kết nối của nguồn', choice),
              note(
                'Chọn kết nối đã dùng để tạo nguồn. Sau khi kiểm tra, khám phá lại để duyệt cấu hình mới.',
              ),
            ),
            'Kiểm tra',
            () =>
              probe(
                connections.find((c) => c.connection_id === choice.value),
                'test',
                info,
              ),
          )
        }),
      )
    if (canSync && info.status === 'active') {
      tools.append(
        button(
          'Đồng bộ',
          () => {
            const mode = select(options(['delta', 'full', 'reconcile']))
            modal(
              'Đồng bộ nguồn',
              stack(strong(info.name), field('Cách đồng bộ', mode)),
              'Chạy',
              async () => {
                await write(base + '/sync', { mode: mode.value })
                await navigate('jobs')
              },
            )
          },
          'refresh-cw',
        ),
      )
      if (parts.length)
        tools.append(
          button('Làm mới bảng', () => {
            const part = select(parts.map((p) => [p.partition, p.partition])),
              reason = input()
            modal('Làm mới bảng', stack(field('Bảng', part), field('Lý do', reason)), 'Làm mới', async () => {
              await write(base + '/refresh', { partitions: [part.value], reason: reason.value })
              await navigate('jobs')
            })
          }),
        )
    }
    if (admin && info.sync_policy && ['active', 'paused'].includes(info.status)) {
      const pause = info.status === 'active'
      tools.append(
        button(pause ? 'Tạm dừng lịch' : 'Tiếp tục lịch', async () => {
          await write(base, { status: pause ? 'paused' : 'active' }, 'PATCH', info.etag)
          await done(pause ? 'Đã tạm dừng lịch. Dữ liệu vẫn được giữ.' : 'Đã tiếp tục lịch')
        }),
      )
    }
    if (admin && info.sync_policy)
      tools.append(
        button(
          'Xóa nguồn',
          async () => {
            const impact = await read(base + '/deletion-preview')
            confirm(
              'Xóa nguồn',
              stack(
                strong(info.name + ' · ' + info.etag),
                'Các không gian bị ảnh hưởng: ' +
                  (impact.visible_workspace_ids.map(workspaceName).join(', ') || 'Không có'),
                note(impact.retention_summary),
                impact.requires_admin && note('Cần quyền quản trị.'),
              ),
              'Xác nhận xóa',
              async () => {
                await write(base, undefined, 'DELETE', impact.etag ?? info.etag)
                await done('Đã yêu cầu xóa nguồn')
              },
            )
          },
          'trash-2',
          'cl-remove',
        ),
      )
    const runs = stack()
    modal(
      info.name,
      stack(
        row(
          badge(info.status),
          badge(info.coverage),
          note(
            'Phiên bản ' +
              (info.published_revision ?? '—') +
              ' · Làm giàu ' +
              (info.enrichment_revision ?? '—'),
          ),
        ),
        note('Bao phủ đến ' + date(info.covered_through)),
        info.sync_policy && note('Chu kỳ đồng bộ · ' + info.sync_policy.interval_seconds / 60 + ' phút'),
        tools,
        table(
          ['Bảng', 'Bao phủ', 'Lần thành công', 'Lỗi'],
          parts.map((p) => [p.partition, badge(p.coverage), date(p.covered_through), p.last_error]),
          'Chưa có thông tin từng bảng.',
        ),
        runs,
      ),
    )
    if (canSync || admin) {
      runs.append(note('Đang tải lịch sử…'))
      try {
        runs.replaceChildren(strong('Lịch sử đồng bộ'), runTable(await list(base + '/runs')))
      } catch (e) {
        runs.replaceChildren(note(message(e)))
      }
    }
  }
  let localE5 = false
  let catalog
  function setupSnow(c, previous) {
    const name = input('Ví dụ DEV', 'text', c?.name ?? '')
    const url = input('https://dev12345.service-now.com', 'url', c?.base_url ?? '')
    name.disabled = url.disabled = !!c
    const auth = select(
      [
        ['pdi_basic', 'Basic Auth · Chỉ dành cho PDI'],
        ['oauth_client_credentials', 'OAuth 2.0 · Client Credentials'],
      ],
      previous?.auth_type,
    )
    const identifier = input()
    const secret = input('', 'password')
    secret.maxLength = 2048
    const credentials = block('cl-snow-pair')
    function refresh() {
      const basic = auth.value === 'pdi_basic'
      identifier.value = secret.value = ''
      identifier.removeAttribute('aria-label')
      secret.removeAttribute('aria-label')
      credentials.replaceChildren(
        field(basic ? 'Tên đăng nhập' : 'Client ID', identifier),
        field(basic ? 'Mật khẩu' : 'Client Secret', secret),
      )
    }
    auth.onchange = refresh
    refresh()
    const options = catalog.tables.map((t) =>
      Object.assign(node('input'), {
        type: 'checkbox',
        value: t,
        checked: (previous?.partitions ?? ['sys_db_object']).includes(t),
        disabled: !!previous?.itsm,
      }),
    )
    const code = Object.assign(node('input'), { type: 'checkbox', checked: previous?.allow_code ?? false })
    code.disabled = !!previous?.itsm
    const progress = note('')
    progress.setAttribute('role', 'status')
    const d = modal(
      c ? 'Cập nhật ServiceNow' : 'Thêm kết nối ServiceNow',
      stack(
        block('cl-snow-pair', field('Tên kết nối', name), field('Địa chỉ máy chủ', url)),
        field('Xác thực', auth, 'Basic Auth chỉ áp dụng cho máy chủ dạng dev12345.service-now.com.'),
        credentials,
        note('Thông tin đăng nhập được mã hóa trên máy này. Cập nhật lại sau 30 ngày để duy trì quyền đọc.'),
        strong(previous?.itsm ? 'ITSM Core · Giữ phạm vi và quyền đọc mã khi cập nhật' : 'Bảng cần kiểm tra'),
        note(
          'Đọc thử tối đa một dòng mỗi bảng. Bạn sẽ chọn không gian và trường cần đồng bộ ở bước Khám phá.',
        ),
        block(
          'cl-snow-tables',
          options.map((o) => node('label', 'cl-check', o, o.value)),
        ),
        node('label', 'cl-check', code, 'Cho phép đọc mã nguồn và điều kiện'),
        c && note('Cập nhật sẽ dừng tác vụ dùng cấu hình cũ. Hãy kiểm tra và duyệt lại phạm vi.'),
        progress,
      ),
      'Kiểm tra và lưu',
      async () => {
        const partitions = options.filter((o) => o.checked).map((o) => o.value)
        if (!partitions.length) throw Error('Chọn ít nhất một bảng.')
        const base_url = url.value.trim().toLowerCase()
        if (
          !/^https:\/\/[a-z0-9][a-z0-9-]*\.service-now\.com\/?$/.test(base_url) ||
          (auth.value === 'pdi_basic' && !/^https:\/\/dev[0-9]+\./.test(base_url))
        )
          throw Error('Nhập URL gốc HTTPS của ServiceNow phù hợp với phương thức xác thực.')
        const body = {
          name: name.value.trim(),
          base_url,
          auth_type: auth.value,
          identifier: identifier.value.trim(),
          secret: secret.value,
          partitions,
          allow_code: code.checked,
        }
        secret.value = ''
        progress.textContent = 'Đang kiểm tra quyền đọc trên ServiceNow…'
        try {
          const result = await write(
            '/local/servicenow' + (c ? '/' + path(c.connection_id) : ''),
            body,
            c ? 'PUT' : 'POST',
            c?.config_version,
          )
          await done(
            'Đã lưu. Chọn Kiểm tra rồi Khám phá.' +
              (result.unavailable.length
                ? ' Bỏ qua bảng trống hoặc thiếu quyền đọc ' + result.unavailable.join(', ')
                : ''),
          )
        } finally {
          progress.textContent = ''
        }
      },
    )
    d.addEventListener('close', () => {
      identifier.value = secret.value = ''
    })
  }
  function enableCore(c) {
    const state = note('')
    modal(
      'Chuyển sang ITSM Core',
      stack(
        strong(c.name),
        note(catalog.core.join(' · ')),
        block(
          'cl-inset',
          'Lấy cấu hình, rule, điều kiện và script liên quan. Phân tích cục bộ, không chạy mã nguồn và không tải nội dung phiếu.',
        ),
        note(
          'Cập nhật kết nối sẽ dừng tác vụ đang chạy của cấu hình cũ. Sau đó kiểm tra, khám phá và duyệt lại phạm vi nguồn.',
        ),
        state,
      ),
      'Cập nhật phạm vi',
      async () => {
        state.textContent = 'Đang kiểm tra quyền đọc các nhóm rule…'
        try {
          const saved = await write(
            '/local/servicenow/' + path(c.connection_id),
            { scope: 'itsm_core', allow_code: true },
            'PUT',
            c.config_version,
          )
          await done(
            'Đã lưu ITSM Core. Chọn Kiểm tra rồi Khám phá.' +
              (saved.unavailable.length ? ' Không đọc được ' + saved.unavailable.join(', ') : ''),
          )
        } finally {
          state.textContent = ''
        }
      },
    )
  }
  async function verifyPersonal(source) {
    const path = '/local/pdi/' + source.source_id
    const syncing = async () => {
      const runs = await read('/operations?source_id=' + encodeURIComponent(source.source_id))
      return busy(runs.items.find(job => job.source_id === source.source_id)?.state)
    }
    const { origin } = await read(path).catch(err => {
      if (err.code === 'UNSUPPORTED_CAPABILITY') throw Error('Chỉ hỗ trợ PDI cá nhân. Liên hệ chủ nguồn để xác minh instance khác.')
      if (err.code === 'AUTHZ_UNAVAILABLE') throw Error('Chọn Kiểm tra ở dòng kết nối ServiceNow. Khi kết nối hợp lệ, chọn lại Xác minh quyền đọc. Nếu vẫn lỗi, kiểm tra quyền nguồn và trạng thái đồng bộ.')
      throw err
    })
    const user = input('Tên đăng nhập PDI')
    const secret = input('Mật khẩu PDI', 'password')
    user.required = secret.required = true
    secret.autocomplete = 'off'
    const progress = note('')
    progress.setAttribute('role', 'status')
    const waitNotice = 'Nguồn đang đồng bộ. Khi đồng bộ xong, bạn có thể xác minh ngay tại đây.'
    const d = modal('Xác minh quyền đọc', stack(
      strong(source.name), note(origin),
      note('Đăng nhập bằng tài khoản cá nhân của PDI này. Mật khẩu chỉ dùng trong lần kiểm tra này.'),
      field('Tên đăng nhập PDI', user), field('Mật khẩu PDI', secret),
      note('Chỉ mở bản ghi khớp phiên bản đã đồng bộ, tối đa 30 phút. Xác minh lại sẽ thay quyền cá nhân trước đó.'),
      progress,
    ), 'Xác minh', async d => {
      const payload = { origin, identifier: user.value.trim(), secret: secret.value }
      secret.value = ''
      progress.textContent = 'Đang đối chiếu dữ liệu với ServiceNow…'
      try {
        if (await syncing()) throw Error(waitNotice)
        if (!d.open) return false
        const result = await write(path, payload)
        d.close()
        await done(result.readable
          ? 'Đã xác minh ' + result.readable + ' bản ghi đến ' + new Date(result.valid_until).toLocaleTimeString('vi-VN')
          : 'Không có bản ghi nào khớp. Kiểm tra quyền đọc và phiên bản dữ liệu.')
      } catch (err) {
        if (err.code === 'VERSION_CONFLICT' || err.code === 'IDEMPOTENCY_CONFLICT') {
          const latest = await read(path)
          if (latest.origin !== origin)
            throw Error('Địa chỉ PDI đã thay đổi. Đóng cửa sổ và mở lại để kiểm tra địa chỉ mới.')
          throw Error('Nguồn vừa cập nhật trong lúc xác minh. Nhập lại mật khẩu và chọn Xác minh tại đây.')
        }
        if (err.code === 'VERIFICATION_BUSY')
          throw Error('Cơ sở dữ liệu đang bận. Chưa lưu được quyền đọc. Vui lòng thử lại sau ít phút.')
        if (err.code === 'SN_ACCESS_DENIED')
          throw Error('Không xác nhận được tài khoản PDI. Kiểm tra quyền đọc thông tin tài khoản của chính bạn.')
        throw err
      } finally {
        payload.secret = ''
        progress.textContent = ''
      }
    })
    const submit = d.querySelector('.cl-footer button:last-child')
    async function waitForSync() {
      submit.disabled = true
      try {
        while (d.open && await syncing()) {
          progress.textContent = waitNotice
          await new Promise(resolve => setTimeout(resolve, 3000))
        }
        if (d.open) progress.textContent = ''
      } catch {
        if (d.open) progress.textContent = 'Chưa đọc được trạng thái đồng bộ. Thử lại khi kết nối ổn định.'
      } finally {
        if (d.open) submit.disabled = false
      }
    }
    await waitForSync()
  }
  const sourcePermissions = grants => (s, action) =>
      grants.some(
        (g) =>
          g.principal_id === session.actor_id &&
          g.scope_id === s.source_id &&
          g.workspace_id === workspace &&
          g.action === action &&
          (!g.expires_at || Date.parse(g.expires_at) > Date.now()),
      )
  async function sourcesPage() {
    const [sources, connections, grants, connectors] = await Promise.all([
      list('/sources'),
      list('/connections'),
      list('/grants'),
      admin ? list('/connectors') : [],
    ])
    localE5 = connectors.some((c) => c.local_e5)
    catalog = connectors.some((c) => c.local_setup) ? await read('/local/servicenow') : null
    const allowed = sourcePermissions(grants)
    const shared = sources
    const expired = connections.filter(c => c.status === 'expired')
    const coreSources = shared.filter(
      (s) =>
        s.status !== 'blocked' &&
        allowed(s, 'read') &&
        Number(s.published_revision) > 0 &&
        s.selection?.some((x) => x.filter_id === 'itsm-core'),
    )
    const panels = new Map()
    function progressPanel(s, job) {
      if (s.provider === 'file') return badge('published')
      if (s.status === 'blocked')
        return stack(badge('blocked'), note('Kiểm tra kết nối và xác minh quyền cá nhân trên instance.'))
      const parts = s.partitions ?? []
      const complete = parts.filter((p) => p.coverage === 'complete').length
      const core = s.selection?.some((p) => p.filter_id === 'itsm-core')
      const sync = job && busy(job.state)
      const stage =
        job?.state === 'failed'
          ? 'Đồng bộ thất bại'
          : sync
            ? 'Đang đồng bộ'
            : s.coverage === 'complete'
              ? 'Đã đồng bộ'
              : label(s.status)
      const bar = Object.assign(node('progress', 'cl-sync-meter'), {
        max: Math.max(1, parts.length),
        value: complete,
      })
      bar.setAttribute('aria-label', 'Nhóm dữ liệu đã xuất bản')
      const panel = panels.get(s.source_id) ?? stack()
      const stats = catalog?.stats?.find((x) => x.source_id === s.source_id)
      const fmt = (n) => n.toLocaleString('vi-VN')
      const vectors = stats?.total
        ? ' · ' + fmt(stats.done) + ' / ' + fmt(stats.total) + ' lượt tạo vector'
        : ''
      const indexStatus =
        s.enrichment === 'pending' && !sync && stats?.total
          ? stats.done < stats.total
            ? 'Đang tạo vector'
            : 'Đang kiểm tra chỉ mục'
          : label(s.enrichment)
      panels.set(s.source_id, panel)
      panel.replaceChildren(
        strong(stage + (core ? ' · ITSM Core' : '')),
        bar,
        note(
          complete +
            ' / ' +
            parts.length +
            ' nhóm đã xuất bản' +
            (stats ? ' · ' + fmt(stats.nodes) + ' đối tượng · ' + fmt(stats.chunks) + ' đoạn' : ''),
        ),
        note(
          sync
            ? 'Đọc và đối soát dữ liệu, chia đoạn và dựng đồ thị theo từng nhóm.'
            : job?.state === 'failed'
              ? 'Lỗi ' + (job.error_code ?? 'đồng bộ') + ' · Mở Công việc để xem chi tiết.'
              : Number(s.published_revision) > 0
                ? 'Đã xuất bản dữ liệu đồ thị · v' + s.published_revision
                : 'Chưa xuất bản',
        ),
        note(
          s.embedding_policy?.mode === 'selective'
            ? 'Embedding E5 · ' + indexStatus + vectors
            : 'Embedding đã tắt',
        ),
      )
      return panel
    }
    const latestSync = async () =>
      admin && shared.length
        ? (await list('/operations')).filter(
            (j) => j.source_id && ['initial', 'full', 'delta', 'reconcile', 'refresh'].includes(j.stage),
          )
        : []
    let syncJobs = await latestSync()
    const latestFor = (s) => syncJobs.find((j) => j.source_id === s.source_id)
    let inProgress = shared.some(
      (s) => busy(latestFor(s)?.state) || (s.enrichment === 'pending' && latestFor(s)?.state !== 'failed'),
    )
    watch(
      () => inProgress,
      async () => {
        const next = await list('/sources')
        if (catalog) catalog = await read('/local/servicenow')
        syncJobs = await latestSync()
        inProgress = false
        for (const s of next) {
          const old = shared.find((x) => x.source_id === s.source_id)
          if (!old) continue
          if (
            (Number(old.published_revision) === 0 && Number(s.published_revision) > 0) ||
            (old.coverage !== s.coverage && !busy(latestFor(s)?.state))
          )
            return refresh()
          progressPanel(s, latestFor(s))
          inProgress ||=
            busy(latestFor(s)?.state) || (s.enrichment === 'pending' && latestFor(s)?.state !== 'failed')
        }
      },
      true,
    )
    appendPage(
      title(
        'Nguồn dữ liệu',
        'Kết nối để kiểm tra quyền đọc. Duyệt phạm vi để bắt đầu đồng bộ.',
        reload(),
        button('Tệp cá nhân', () => navigate('documents'), 'file-text'),
        admin &&
          connectors.some((c) => c.enabled) &&
          primary('Thêm kết nối', catalog ? () => setupSnow() : connect),
      ),
      admin &&
        !connectors.some((c) => c.enabled) &&
        block(
          'cl-warning',
          'Chưa cấu hình máy chủ ServiceNow được phép. Xem hướng dẫn P6-run.md để bật kết nối. Bạn vẫn có thể tải tệp riêng.',
        ),
      shared.some((s) => s.status === 'blocked') &&
        block(
          'access-note',
          ctx.icon('lock'),
          stack(
            strong('Quyền đọc nguồn chưa được xác minh'),
            catalog && expired.length > 0 && note('Kết nối hết hạn cần được kiểm tra trước khi xác minh tài khoản cá nhân.'),
            ...(catalog ? expired.map(c => button('Kiểm tra kết nối · ' + c.name, () => probe(c, 'test'))) : []),
            note(
              catalog ? 'Với PDI, chọn Xác minh quyền đọc trên dòng nguồn và đăng nhập bằng tài khoản ServiceNow cá nhân. Với instance khác, liên hệ chủ nguồn.'
                : 'Kiểm tra kết nối và liên hệ chủ nguồn để xác minh tài khoản developer.',
            ),
            row(
              button('Tải lại quyền', refresh, 'refresh-cw'),
              button('Tài liệu riêng', () => navigate('documents'), 'file-text'),
            ),
          ),
        ),
      catalog?.core &&
        (coreSources.length > 0 || !catalog.connections.some((c) => c.itsm)) &&
        card(
          'ITSM Core · Cấu hình và quan hệ',
          stack(
            strong('Tìm incident, xem các trường kế thừa từ task và lần theo rule tác động đến chúng.'),
            coreSources.length
              ? coreSources.map((s) =>
                  stack(
                    strong(s.name),
                    row(
                      catalog.core.map((t) =>
                        button(t, () => ctx.explore(s.source_id, ctx.personal, t), 'network'),
                      ),
                    ),
                  ),
                )
              : note(catalog.core.join(' · ')),
            note(
              catalog.connections.some((c) => c.itsm)
                ? 'Chọn tên bảng để xem quan hệ. Dùng Mở rộng để xem thêm hoặc Tác động để tìm đối tượng phụ thuộc.'
                : 'Chọn ITSM Core trên dòng kết nối để giới hạn phạm vi trước khi đồng bộ.',
            ),
          ),
        ),
      card(
        'Nguồn · ' + shared.length,
        table(
          ['Nguồn', 'Trạng thái', 'Phiên bản', 'Bao phủ', 'Thao tác'],
          shared.map((s) => [
            identity(s.name, s.provider, 'database'),
            progressPanel(s, latestFor(s)),
            Number(s.published_revision) > 0 ? 'v' + s.published_revision : 'Chưa xuất bản',
            badge(s.coverage),
            row(
              s.provider !== 'file' &&
                button('Chi tiết', () => sourceDetails(s, admin || allowed(s, 'sync')), 'chevron-right'),
              catalog && s.provider === 'servicenow' && Number(s.published_revision) > 0 &&
                button('Xác minh quyền đọc', () => verifyPersonal(s), 'shield-check'),
              allowed(s, 'read') &&
                s.status !== 'blocked' &&
                Number(s.published_revision) > 0 &&
                button('Đồ thị', () => ctx.explore(s.source_id, ctx.personal), 'network'),
            ),
          ]),
          admin
            ? 'Chưa có nguồn. Kiểm tra kết nối rồi chọn Khám phá để thiết lập phạm vi.'
            : 'Bạn chưa có quyền trên nguồn nào.',
        ),
      ),
    )
    if (admin || connections.length)
      appendPage(
        card(
          'Kết nối · ' + connections.length,
          table(
            ['Kết nối', 'Cấu hình', 'Trạng thái', 'Thao tác'],
            connections.map((c) => [
              identity(
                c.name ?? c.provider,
                c.base_url +
                  (catalog?.connections.find((x) => x.connection_id === c.connection_id)?.itsm
                    ? ' · ITSM Core'
                    : ''),
                'plug',
              ),
              'v' + c.config_version,
              badge(c.status),
              c.status !== 'revoked' &&
                row(
                  catalog?.connections.some((x) => x.connection_id === c.connection_id && !x.itsm) &&
                    button('ITSM Core', () => enableCore(c)),
                  button('Kiểm tra', () => probe(c, 'test')),
                  c.status === 'verified' && button('Khám phá', () => probe(c, 'discover'), 'search'),
                  catalog?.connections.some((x) => x.connection_id === c.connection_id)
                    ? button('Cập nhật', () =>
                        setupSnow(
                          c,
                          catalog.connections.find((x) => x.connection_id === c.connection_id),
                        ),
                      )
                    : button('Đổi OAuth', () => rotate(c)),
                  button('Ngắt kết nối', () => disconnect(c), null, 'cl-remove'),
                ),
            ]),
            'Chưa có kết nối. Thêm kết nối ServiceNow để bắt đầu.',
          ),
        ),
      )
  }
  async function jobsPage() {
    let jobs = await list('/operations')
    const filter = select([
      ['', 'Tất cả trạng thái'],
      ...options(['queued', 'running', 'succeeded', 'failed', 'cancelled', 'partial', 'published']),
    ])
    filter.setAttribute('aria-label', 'Trạng thái tác vụ')
    const results = block('')
    const action = (op, verb, text) =>
      button(text, () => {
        const reason = input()
        modal(
          text,
          stack(note(op.operation_id), field('Lý do', reason)),
          text,
          async () => {
            await write('/operations/' + path(op.operation_id) + '/' + verb, { reason: reason.value })
            await done('Đã gửi yêu cầu')
          },
          verb === 'cancel',
        )
      })
    const count = node('span')
    const show = () => {
      count.textContent = jobs.filter((j) => busy(j.state)).length + ' đang chờ hoặc đang chạy'
      const rows = jobs
        .filter((j) => !filter.value || j.state === filter.value)
        .map((j) => {
          const s = ctx.sources.find((s) => s.source_id === j.source_id)
          const p = j.progress
          return [
            stack(
              identity(s?.name ?? label(j.stage), j.operation_id, 'activity'),
              j.started_at && note(date(j.started_at)),
            ),
            stack(badge(j.state), note(label(j.stage)), j.error_code && note(j.error_code)),
            p ? p.completed + ' / ' + (p.total ?? '?') + ' ' + p.unit : '—',
            stack(
              j.published_revision ? 'v' + j.published_revision : '—',
              j.enrichment && j.enrichment !== 'skipped' && note('E5 · ' + label(j.enrichment)),
              j.source_id && busy(j.state) && note('Đang xử lý dữ liệu. Xem tiến độ tại Nguồn dữ liệu.'),
            ),
            row(
              j.retryable && action(j, 'retry', 'Thử lại'),
              j.cancellable && action(j, 'cancel', 'Hủy tác vụ'),
              admin &&
                j.stage === 'discover' &&
                ['succeeded', 'partial'].includes(j.state) &&
                button('Chọn phạm vi', async () => {
                  const info = await read('/discoveries/' + path(j.operation_id))
                  const [connection, connectors] = await Promise.all([
                    read(connectionPath(info)),
                    list('/connectors'),
                  ])
                  localE5 = connectors.some((c) => c.local_e5)
                  catalog = connectors.some((c) => c.local_setup) ? await read('/local/servicenow') : null
                  chooseScope(info, connection.name)
                }),
              s && button('Lịch sử', async () =>
                sourceDetails(s, admin || sourcePermissions(await list('/grants'))(s, 'sync')), 'history'),
            ),
          ]
        })
      results.replaceChildren(
        table(['Tác vụ', 'Giai đoạn', 'Tiến độ', 'Xuất bản', 'Thao tác'], rows, 'Không có tác vụ phù hợp.'),
      )
    }
    filter.onchange = show
    show()
    main.append(title('Tác vụ', count, reload()), card('Lịch sử xử lý', results, filter))
    watch(
      () => jobs.some((j) => busy(j.state) || j.enrichment === 'pending'),
      async () => {
        const next = await list('/operations')
        if (main.contains(document.activeElement)) return
        jobs = next
        show()
      },
    )
  }

  const workspaceQuery = workspace ? '?workspace_id=' + workspace : ''
  const here = workspace ? { workspace_id: workspace } : {}
  async function personalPage() {
    const [collections, files] = await Promise.all([
      list('/collections' + workspaceQuery),
      list('/session-files' + workspaceQuery),
    ])
    const enabled = Object.assign(input('', 'checkbox'), {
      checked: ctx.preferences.include_personal ?? true,
      required: false,
    })
    const save = async () => {
      const { etag, ...preferences } = ctx.preferences
      await write(
        '/preferences',
        { ...preferences, ...here, include_personal: enabled.checked },
        'PUT',
        ctx.preferences.etag,
      )
      await done('Đã lưu tùy chọn cho không gian này')
    }
    const remove = async (path, etag) => {
      await write(path, undefined, 'DELETE', etag)
      await refresh()
    }
    function create() {
      const name = input('Tên bộ sưu tập')
      const choices = ctx.available
        .filter((s) => s.status !== 'blocked')
        .map((s) => ({
          source: s,
          check: Object.assign(input('', 'checkbox'), { required: false }),
        }))
      modal(
        'Bộ sưu tập mới',
        stack(
          field('Tên', name),
          note('Chỉ lưu tham chiếu. Quyền đọc được kiểm tra lại khi mở.'),
          ...choices.map((c) => node('label', 'cl-row', c.check, c.source.name)),
        ),
        'Lưu',
        async () => {
          const source_ids = choices.filter((c) => c.check.checked).map((c) => c.source.source_id)
          if (!source_ids.length) throw Error('Chọn ít nhất một nguồn.')
          await write('/collections', { ...here, name: name.value.trim(), source_ids })
          await refresh()
        },
      )
    }
    function temporary() {
      const file = input('', 'file')
      file.accept = '.txt,.md'
      const minutes = select(
        [
          ['5', '5 phút'],
          ['15', '15 phút'],
          ['60', '1 giờ'],
        ],
        '15',
      )
      modal(
        'Tệp tạm',
        stack(field('Văn bản UTF-8', file, 'TXT hoặc MD, tối đa 64 KiB'), field('Thời hạn', minutes)),
        'Lưu tạm',
        async () => {
          const f = file.files[0]
          if (!f || f.size > 65536) throw Error('Chọn tệp tối đa 64 KiB.')
          await write('/session-files', {
            ...here,
            name: f.name,
            text: new TextDecoder('utf-8', { fatal: true }).decode(await f.arrayBuffer()),
            ttl_seconds: Number(minutes.value) * 60,
          })
          await refresh()
        },
      )
    }
    appendPage(
      title('Ngữ cảnh riêng', workspaceName(workspace) || 'Cá nhân', reload()),
      card(
        'Khi mở đồ thị',
        node('label', 'cl-row', enabled, 'Hiện thư viện và ghi chú riêng'),
        primary('Lưu tùy chọn', save, 'save'),
      ),
      card(
        'Bộ sưu tập',
        table(
          ['Tên', 'Nguồn', 'Thao tác'],
          collections.map((c) => [
            c.name,
            c.source_ids?.length ?? 0,
            row(
              button('Mở', () => ctx.openCollection(c.collection_id), 'network'),
              button(
                'Xóa',
                async () => {
                  const url = '/collections/' + c.collection_id
                  await remove(url, (await read(url)).etag)
                },
                'trash-2',
              ),
            ),
          ]),
          'Chưa có bộ sưu tập.',
        ),
        primary('Tạo bộ sưu tập', create),
      ),
      card(
        'Tệp tạm',
        table(
          ['Tên', 'Hết hạn', 'Thao tác'],
          files.map((f) => [
            f.name,
            new Date(f.expires_at).toLocaleTimeString('vi-VN'),
            row(
              button('Xem', () => {
                if (Date.parse(f.expires_at) > Date.now()) modal(f.name, node('pre', 'cl-copy', f.text))
              }),
              button('Xóa', () => remove('/session-files/' + f.file_id, '1'), 'trash-2'),
            ),
          ]),
          'Tệp tạm chỉ dùng trong phiên này và không được lập chỉ mục.',
        ),
        primary('Thêm tệp tạm', temporary, 'upload'),
      ),
    )
    if (files.length) {
      const timer = setTimeout(
        refresh,
        Math.max(0, Math.min(...files.map((f) => Date.parse(f.expires_at))) - Date.now() + 50),
      )
      signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
    }
  }
  async function usagePage() {
    const usage = await list('/usage')
    const units = {
      tokens: 'Token model',
      upload_bytes: 'Byte tải lên',
      publish_bytes: 'Byte công bố',
      session_bytes: 'Byte tạm',
    }
    const people = admin ? await list('/principals') : []
    const scopeName = (r) =>
      r.scope_type === 'tenant'
        ? 'Tổ chức'
        : r.scope_type === 'workspace'
          ? workspaceName(r.scope_id)
          : r.scope_id === session.actor_id
            ? 'Của tôi'
            : (people.find((p) => p.principal_id === r.scope_id)?.display_name ?? r.scope_id)
    const number = (n) => n.toLocaleString('vi-VN')
    const rows = usage.map((r) => {
      const meter = node('progress')
      meter.max = r.limit || 1
      meter.value = r.used + r.reserved
      meter.setAttribute('aria-label', units[r.unit])
      return [
        stack(strong(scopeName(r)), note(units[r.unit])),
        stack(meter, r.warning && note(r.available ? 'Đã đạt 80%' : 'Đã hết hạn mức')),
        number(r.used),
        number(r.reserved),
        number(r.available),
        number(r.limit),
        stack(r.period === 'day' ? 'Ngày' : 'Tháng', note(new Date(r.reset_at).toLocaleString('vi-VN'))),
      ]
    })
    appendPage(
      title(
        'Hạn mức sử dụng',
        'Mức cảnh báo tính cả phần đang giữ. Khi hết token, bạn vẫn tìm được theo từ khóa.',
        reload(),
      ),
      card(
        'Kỳ hiện tại',
        table(
          ['Phạm vi', 'Mức dùng', 'Đã dùng', 'Đang giữ', 'Còn lại', 'Trần', 'Đặt lại'],
          rows,
          'Chưa phát sinh sử dụng.',
        ),
      ),
    )
    if (!admin) return
    const quotas = await list('/quotas')
    function edit(old) {
      const scope = select(
        [
          ['tenant', 'Tổ chức'],
          ['principal', 'Của tôi'],
          ...(workspace ? [['workspace', workspaceName(workspace)]] : []),
        ],
        old?.scope_type,
      )
      const unit = select(Object.entries(units), old?.unit)
      const period = select(
        [
          ['day', 'Ngày'],
          ['month', 'Tháng'],
        ],
        old?.period,
      )
      const limit = Object.assign(input('', 'number', String(old?.limit ?? 0)), { min: 0, step: 1 })
      modal(
        old ? 'Sửa hạn mức' : 'Thêm hạn mức',
        stack(
          old
            ? strong(scopeName(old) + ' · ' + units[old.unit])
            : stack(field('Phạm vi', scope), field('Đơn vị', unit), field('Kỳ', period)),
          field('Trần', limit),
        ),
        'Lưu',
        async () => {
          await write(
            '/quotas' + (old ? '/' + old.quota_id : ''),
            {
              scope_type: old?.scope_type ?? scope.value,
              scope_id:
                old?.scope_id ??
                { tenant: session.tenant_id, workspace, principal: session.actor_id }[scope.value],
              period: period.value,
              unit: unit.value,
              limit: Number(limit.value),
            },
            old ? 'PUT' : 'POST',
            old?.etag,
          )
          await refresh()
        },
      )
    }
    appendPage(
      card(
        'Cấu hình',
        table(
          ['Phạm vi', 'Đơn vị', 'Kỳ', 'Trần', ''],
          quotas.map((q) => [
            scopeName(q),
            units[q.unit],
            q.period === 'day' ? 'Ngày' : 'Tháng',
            number(q.limit),
            button('Sửa', () => edit(q)),
          ]),
          'Chưa có cấu hình riêng.',
        ),
        primary('Thêm hạn mức', () => edit()),
      ),
    )
  }
  async function submissionsPage() {
    const entries = await list('/submissions' + workspaceQuery)
    async function preview(r) {
      const endpoint = '/submissions/' + r.submission_id
      const data = await read(endpoint + '/preview')
      const detail = stack(note(data.scope_description), node('pre', 'cl-copy', data.excerpt))
      if (r.document_id) return modal('Phần đã gửi', detail)
      const decision = select(
        [
          ['reject', 'Từ chối'],
          ['approve', 'Duyệt công bố'],
        ],
        'reject',
      )
      const reason = input('Lý do')
      modal(
        'Duyệt bản v' + r.version,
        stack(
          detail,
          note('Khi công bố, thành viên hiện tại của không gian sẽ được cấp quyền đọc bản sao.'),
          field('Quyết định', decision),
          field('Lý do', reason),
        ),
        'Xác nhận',
        async () => {
          await write(
            endpoint + '/decision',
            { decision: decision.value, reason: reason.value.trim() },
            'POST',
            data.etag,
          )
          await done('Đã ghi nhận quyết định')
        },
      )
    }
    appendPage(
      title('Duyệt tài liệu', 'Chỉ những phần đã chọn được chuyển cho quản lý không gian.', reload()),
      card(
        workspaceName(workspace) || 'Đề nghị',
        table(
          ['Đề nghị', 'Phiên bản', 'Dự toán', 'Trạng thái', ''],
          entries.map((r) => [
            stack(r.submission_id.slice(0, 8), note(r.document_id ? 'Bạn đã gửi' : 'Quản lý duyệt')),
            'v' + r.version,
            size(r.bytes),
            badge(r.state),
            r.state === 'pending'
              ? button('Xem phần đã chọn', () => preview(r))
              : r.source_id
                ? button('Mở đồ thị', () => ctx.explore(r.source_id, false))
                : null,
          ]),
          'Chưa có đề nghị.',
        ),
      ),
    )
    watch(
      () => entries.some((r) => r.state === 'queued'),
      async () => {
        await refresh()
      },
    )
  }
  async function documentsPage() {
    let docs = await list('/documents')
    const usage = note()
    const endpoint = (d) => '/documents/' + path(d.document_id)
    async function mappings(doc) {
      const document_id = doc.document_id
      const [current, sources] = await Promise.all([
        list('/graph-mappings?document_id=' + path(document_id)), list('/sources'),
      ])
      const choices = sources.filter(s => s.provider === 'servicenow' && s.status === 'active' &&
        !current.some(m => m.target_source === s.source_id && m.target_epoch === s.epoch))
      const target = select(choices.map(s => [s.source_id,s.name + ' · ' + s.epoch]),choices[0]?.source_id)
      const approval = input('Mã phê duyệt')
      approval.maxLength = 160
      const actions = current.map(m => row(
        strong(sources.find(s => s.source_id === m.target_source)?.name ?? m.target_source),
        note('Epoch ' + m.target_epoch + ' · ' + m.approval),
        button('Thu hồi', async () => {
          await write('/graph-mappings',{document_id,...m,action:'revoke'})
          await done('Đã thu hồi ánh xạ. Mở snapshot mới để xem thay đổi.')
        }, 'trash-2', 'cl-remove'),
      ))
      modal('Ánh xạ ServiceNow', stack(strong(doc.title),
        note('Ánh xạ dùng cho [[incident.priority]] và các liên kết lake://mapped/. Quyền đọc từng đầu vẫn được kiểm tra.'),
        ...actions,
        choices.length ? field('Nguồn và epoch',target) : note('Không còn nguồn đang hoạt động để thêm.'),
        choices.length > 0 && field('Mã phê duyệt',approval)),
        choices.length ? 'Phê duyệt' : undefined, async () => {
          const source = choices.find(s => s.source_id === target.value)
          await write('/graph-mappings',{document_id,target_source:source.source_id,target_epoch:source.epoch,
            approval:approval.value.trim(),action:'approve'})
          await done('Đã phê duyệt ánh xạ. Mở snapshot mới để xem thay đổi.')
        })
    }
    function upload(previous) {
      const picker = input('', 'file')
      picker.accept = '.md,.txt,.json'
      picker.multiple = !previous
      const preview = stack()
      preview.setAttribute('aria-live', 'polite')
      let files = []
      const display = () => {
        const total = files.reduce((sum, f) => sum + f.file.size, 0)
        preview.replaceChildren(
          ...files.map((f) =>
            block(
              'cl-inset',
              identity(f.file.name, size(f.file.size), 'file-text'),
              f.error
                ? block('cl-warning', f.error)
                : f.op && stack(badge(f.op.state), note(f.op.operation_id)),
            ),
          ),
          note('Dự kiến cần thêm ' + size(total) + ' trong khi xử lý.'),
        )
      }
      picker.onchange = () => {
        files = Array.from(picker.files, (file) => {
          const error =
            !/^[^/\\]{1,150}\.(md|txt|json)$/i.test(file.name) || file.name.includes('..')
              ? 'Tên hoặc định dạng tệp không hợp lệ.'
              : !file.size
                ? 'Tệp trống.'
                : file.size > 10485760
                  ? 'Tệp vượt quá 10 MiB.'
                  : ''
          return { file, error }
        })
        display()
      }
      const controls = stack(
        row(icon('lock'), strong('Riêng tư · Chỉ bạn có quyền đọc')),
        previous &&
          note(
            'Thay ' +
              previous.title +
              ' · v' +
              previous.version +
              '. Bản đã xuất bản được giữ nếu xử lý thất bại.',
          ),
        field('Chọn tệp', picker, 'Markdown, TXT hoặc JSON · UTF-8 · Tối đa 10 MiB cho thư viện.'),
        preview,
      )
      modal(previous ? 'Thay tệp' : 'Tải tệp lên', controls, previous ? 'Thay tệp' : 'Tải lên', async (d) => {
        if (!files.some((f) => !f.error)) throw Error('Hãy chọn tệp hợp lệ.')
        picker.disabled = true
        for (const f of files) {
          if (f.error) continue
          signal.throwIfAborted()
          const data = new FormData()
          data.append('file', f.file)
          data.append('scope', 'personal')
          try {
            const response = await write(
              previous ? endpoint(previous) : '/documents',
              data,
              previous ? 'PUT' : 'POST',
              previous?.version,
            )
            f.op = { state: 'queued', operation_id: response.operation_id }
          } catch (e) {
            if (signal.aborted || [409, 412].includes(e.status)) throw e
            f.error = message(e) + ' Kiểm tra định dạng và dung lượng còn lại.'
          }
          display()
        }
        if (files.some((f) => f.error)) {
          d.querySelector('.cl-primary').hidden = true
          controls.append(button('Về thư viện', refresh))
          return false
        }
        await done('Đã nhận ' + files.length + ' tệp')
      })
    }
    async function history(d) {
      const versions = await list(endpoint(d) + '/versions')
      modal(
        'Lịch sử phiên bản',
        stack(
          strong(d.title),
          table(
            ['Phiên bản', 'Tài liệu', 'Trạng thái'],
            versions.map((v) => ['v' + v.version, v.title, badge(v.status)]),
            'Chưa có phiên bản.',
          ),
        ),
      )
    }
    function search(d) {
      const query = input('Nhập từ khóa', 'search')
      const hits = stack()
      hits.setAttribute('aria-live', 'polite')
      modal(
        'Tìm trong tài liệu',
        stack(strong(d.title + ' · v' + d.version), field('Từ khóa', query), hits),
        'Tìm kiếm',
        async () => {
          hits.replaceChildren()
          const matches = await list(endpoint(d) + '/search?q=' + path(query.value.trim()))
          hits.append(
            table(
              ['Trường', 'Vị trí chứng cứ', 'Phiên bản'],
              matches.map((m) => [m.field_name, m.locator, m.version_id]),
              'Không có kết quả phù hợp.',
            ),
            button('Mở đồ thị', () => ctx.explore(d.source_id, true), 'network'),
          )
          return false
        },
      )
    }
    async function submit(d) {
      const rows = await list(endpoint(d) + '/sections')
      const destination = workspacePicker()
      const parts = rows.map((s) => ({
        ...s,
        check: Object.assign(input('', 'checkbox'), { required: false }),
      }))
      const total = note('Chưa chọn phần nào')
      const selected = () => parts.filter((p) => p.check.checked)
      for (const p of parts)
        p.check.onchange = () => {
          total.textContent =
            selected().length +
            ' phần · ' +
            size(
              new Blob([
                selected()
                  .map((p) => p.body)
                  .join('\n\n'),
              ]).size,
            )
        }
      modal(
        'Gửi duyệt bản v' + d.version,
        stack(
          field('Không gian nhận', destination),
          note('Chỉ chọn nội dung có thể chia sẻ với nhóm.'),
          total,
          ...parts.map((p) => node('label', 'cl-row', p.check, node('pre', 'cl-copy', p.body))),
        ),
        'Gửi duyệt',
        async () => {
          const section_ids = selected().map((p) => p.section_id)
          if (!section_ids.length || section_ids.length > 100) throw Error('Chọn từ 1 đến 100 phần.')
          await write(endpoint(d) + '/submissions', {
            section_ids,
            workspace_id: destination.value,
            version: d.version,
          })
          await done('Đã gửi phần đã chọn cho quản lý không gian')
        },
      )
    }
    async function remove(d) {
      const copies = (await list('/submissions')).filter(
        (r) => r.document_id === d.document_id && r.state === 'published',
      )
      confirm(
        'Xóa tài liệu',
        stack(
          strong(d.title + ' · v' + d.version),
          'Tài liệu sẽ biến mất khỏi thư viện riêng, kết quả tìm kiếm và đồ thị của bạn.',
          ...copies.map((r) =>
            note('Bản nhóm v' + r.version + ' tại ' + workspaceName(r.workspace_id) + ' vẫn được giữ.'),
          ),
        ),
        'Xác nhận xóa',
        async () => {
          await write(endpoint(d), undefined, 'DELETE', d.version)
          await done('Đã yêu cầu xóa tài liệu')
        },
      )
    }
    function operation(d) {
      return button('Tiến trình', async () => {
        const op = await read('/operations/' + path(d.operation_id))
        modal(
          'Tiến trình xử lý',
          stack(
            strong(d.title),
            row(badge(op.state), label(op.stage)),
            note(op.operation_id),
            op.enrichment && note('Làm giàu · ' + label(op.enrichment)),
            note(op.error_code),
            reload(),
          ),
        )
      })
    }
    const filter = input('Lọc theo tên tệp', 'search')
    filter.required = false
    filter.setAttribute('aria-label', 'Lọc theo tên tệp')
    const results = block('')
    const render = () => {
      usage.textContent = size(docs.reduce((sum, d) => sum + Number(d.bytes ?? 0), 0)) + ' / 10 MiB'
      const rows = docs
        .filter((d) => d.title.toLowerCase().includes(filter.value.toLowerCase()))
        .map((d) => {
          const live = Number(d.version) > 0 && d.source_id
          return [
            identity(d.title, size(d.bytes), 'file-text'),
            stack(
              badge(d.status),
              live && note('Đang đọc v' + d.version),
              d.status === 'failed' &&
                note(live ? 'Thay tệp thất bại. Bản cũ vẫn khả dụng.' : 'Kiểm tra định dạng tệp.'),
            ),
            d.enrichment === 'skipped' ? label(d.enrichment) : 'E5 · ' + label(d.enrichment),
            row(
              live && button('Tìm kiếm', () => search(d), 'search'),
              live && button('Đồ thị', () => ctx.explore(d.source_id, true), 'network'),
              live && button('Lịch sử', () => history(d), 'history'),
              live && admin && button('Ánh xạ', () => mappings(d), 'link-2'),
              live && workspaces.length > 0 && button('Gửi duyệt', () => submit(d), 'shield-check'),
              d.operation_id && operation(d),
              live && !busy(d.status) && button('Thay tệp', () => upload(d)),
              (live || d.status === 'failed') && button('Xóa', () => remove(d), 'trash-2', 'cl-remove'),
            ),
          ]
        })
      results.replaceChildren(
        table(
          ['Tài liệu', 'Trạng thái', 'Làm giàu', 'Thao tác'],
          rows,
          docs.length
            ? 'Không tìm thấy tài liệu.'
            : stack(
                icon('folder'),
                strong('Thư viện còn trống'),
                note('Tải tệp MD, TXT hoặc JSON để bắt đầu tìm kiếm.'),
              ),
        ),
      )
    }
    filter.oninput = render
    render()
    appendPage(
      title(
        'Tài liệu cá nhân',
        'Chỉ bạn có thể đọc tài liệu trong thư viện này.',
        reload(),
        primary('Tải tệp lên', () => upload(), 'upload'),
      ),
      card('Thư viện', results, usage, filter),
    )
    watch(
      () => docs.some((d) => busy(d.status) || d.enrichment === 'pending'),
      async () => {
        const next = await list('/documents')
        if (main.contains(document.activeElement)) return
        docs = next
        render()
      },
    )
  }
  const loading = note('Đang tải…')
  loading.setAttribute('role', 'status')
  main.append(loading)
  try {
    await {
      admin: administration,
      sources: sourcesPage,
      jobs: jobsPage,
      documents: documentsPage,
      personal: personalPage,
      usage: usagePage,
      submissions: submissionsPage,
    }[page]()
  } catch (e) {
    if (!signal.aborted) main.replaceChildren(block('cl-empty', stack(message(e), row(reload()))))
  } finally {
    loading.remove()
  }
}
