import { renderConsole } from './console.js'
import { explorer } from './graph.js'
import { btn, box, el, field, input, icon, toast, select, run, artwork, dialog } from './ui.js'
const app = document.getElementById('app')
const nav = {
  graph: ['Khám phá', 'network'],
  sources: ['Nguồn dữ liệu', 'database'],
  views: ['Góc nhìn đã lưu', 'bookmark'],
  documents: ['Tài liệu riêng', 'file-text'],
  personal: ['Ngữ cảnh riêng', 'notebook-pen'],
  submissions: ['Duyệt tài liệu', 'shield-check'],
  jobs: ['Công việc', 'activity'],
  usage: ['Hạn mức', 'clock-3'],
  admin: ['Quản trị', 'users'],
}
const brand = () => box('brand', box('logo', icon('layers')), 'Context Lake')
const errors = {
  UNAUTHENTICATED: 'Phiên đã hết hạn. Hãy đăng nhập lại.',
  FORBIDDEN: 'Bạn không có quyền thực hiện thao tác này.',
  NOT_FOUND: 'Không tìm thấy mục này trong phạm vi hiện tại.',
  VERSION_CONFLICT: 'Dữ liệu đã thay đổi. Hãy tải lại trước khi sửa.',
  FRESHNESS_UNMET: 'Chưa đạt độ mới yêu cầu. Thử lại sau hoặc chọn dữ liệu đã lưu.',
  AUTHZ_UNAVAILABLE: 'Chưa xác minh được quyền đọc nguồn.',
  SNAPSHOT_EXPIRED: 'Phiên bản đã hết hạn. Hãy chọn lại phạm vi.',
  SNAPSHOT_INVALIDATED: 'Quyền đọc đã thay đổi. Hãy chọn lại phạm vi.',
  INVALID_REQUEST: 'Thông tin chưa hợp lệ.',
  UNSUPPORTED_CAPABILITY: 'Nguồn chưa hỗ trợ thao tác này.',
}
let auth, controller, scope, page, workspace, tick, expire
function reset() {
  clearTimeout(tick)
  clearTimeout(expire)
  controller?.abort()
  controller = new AbortController()
  document.querySelectorAll('dialog').forEach((d) => d.remove())
  toast('')
  app.replaceChildren()
  return controller.signal
}
async function request(signal, path, options = {}) {
  signal.throwIfAborted()
  const headers = new Headers(options.headers)
  headers.set('Authorization', 'Bearer ' + auth.token)
  headers.set('X-Tenant-Id', auth.tenant)
  let { body, method = body ? 'POST' : 'GET' } = options
  if (method !== 'GET' && !headers.has('Idempotency-Key')) headers.set('Idempotency-Key', crypto.randomUUID())
  if (body && !(body instanceof FormData)) {
    headers.set('content-type', 'application/json')
    body = JSON.stringify(body)
  }
  const res = await fetch('/v1' + path, {
    ...options,
    method,
    body,
    headers,
    signal,
    cache: 'no-store',
    redirect: 'error',
  })
  const data = await res.json().catch(() => ({}))
  signal.throwIfAborted()
  if (!res.ok) {
    const code = data.error?.code
    const message = errors[code] || 'Không thể hoàn tất yêu cầu (' + res.status + ').'
    if (res.status === 401) login(message)
    else if (
      ['SNAPSHOT_INVALIDATED', 'SNAPSHOT_EXPIRED'].includes(code) ||
      (code === 'AUTHZ_UNAVAILABLE' && !(page === 'sources' && path.startsWith('/local/pdi/'))) ||
      (res.status === 403 && page === 'graph' && app.querySelector('.stage'))
    ) {
      scope = undefined
      reset()
      app.append(
        box(
          'center',
          message,
          code === 'AUTHZ_UNAVAILABLE'
            ? btn('Nguồn dữ liệu', 'database', () => navigate('sources'))
            : btn('Tải lại', 'refresh-cw', () => navigate('graph')),
        ),
      )
    }
    throw Object.assign(Error(message), { code, status: res.status })
  }
  if (res.headers.has('etag')) Object.defineProperty(data, 'etag', { value: res.headers.get('etag') })
  return data
}
function login(message = '') {
  const signal = reset()
  auth = workspace = scope = page = undefined
  const tenant = input('UUID'),
    token = input('Bearer token', '', 'password'),
    invite = input('Nếu có')
  token.required = tenant.required = true
  const form = el(
    'form',
    'login',
    brand(),
    artwork(),
    el('h1', '', 'Đăng nhập'),
    field('Tenant', tenant),
    field('Token truy cập', token),
    field('Mã lời mời', invite),
    el('button', 'primary', 'Tiếp tục'),
    el('small', '', message || 'Dùng pnpm local:login để lấy liên kết trên máy cá nhân.'),
  )
  form.onsubmit = run(async (e) => {
    e.preventDefault()
    auth = { tenant: tenant.value.trim(), token: token.value.trim() }
    token.value = ''
    if (invite.value)
      await request(signal, '/invitations/' + encodeURIComponent(invite.value.trim()) + '/accept', {
        body: {},
      })
    await navigate('graph')
  })
  app.append(box('welcome', form))
}
function picker(ctx) {
  const personal = input('', '', 'checkbox')
  personal.checked = scope.include_personal
  const implicit =
    scope.include_personal &&
    !ctx.available.some((s) => s.personal && scope.sources.some((p) => p.source_id === s.source_id))
  const list = ctx.available.map((s) => {
    const old = scope.sources.find((p) => p.source_id === s.source_id)
    const check = input('', '', 'checkbox')
    check.checked = !!old || (implicit && s.personal)
    const pin = select(
      [
        ['latest', 'Mới nhất'],
        ['pin', 'Ghim bản'],
      ],
      old?.mode,
      'Phiên bản',
    )
    const epoch = input('Epoch', old?.epoch || s.epoch || '1'),
      revision = input('Revision', old?.published_revision || s.published_revision)
    const numbers = box('row', field('Epoch', epoch), field('Revision', revision))
    pin.onchange = () => (numbers.hidden = pin.value !== 'pin')
    pin.onchange()
    const info = ctx.snapshot?.sources.find((p) => p.source_id === s.source_id) || s
    return {
      s,
      check,
      pin,
      epoch,
      revision,
      entry: box(
        'entry',
        box('line', el('label', 'row', check, s.name), pin),
        el(
          'small',
          '',
          'r' +
            info.published_revision +
            ' · ' +
            ({ complete: 'Đầy đủ', partial: 'Một phần' }[info.coverage] || 'Chưa rõ') +
            ' · ' +
            (info.covered_through ? new Date(info.covered_through).toLocaleString('vi-VN') : 'Chưa xác minh'),
        ),
        numbers,
      ),
    }
  })
  const mode = select(
    [
      ['cached', 'Đã lưu'],
      ['bounded', 'Giới hạn tuổi dữ liệu'],
      ['verify_source', 'Xác minh đối tượng'],
    ],
    scope.freshness.mode,
    'Độ mới',
  )
  const age = input('Số giây', scope.freshness.max_age_seconds || 3600, 'number'),
    ids = input('ID cách nhau bằng dấu phẩy', scope.freshness.resource_ids?.join(','))
  const ageField = field('Tuổi tối đa (giây)', age),
    idField = field('ID đối tượng', ids)
  mode.onchange = () => {
    ageField.hidden = mode.value !== 'bounded'
    idField.hidden = mode.value !== 'verify_source'
  }
  mode.onchange()
  dialog(
    'Phạm vi tìm kiếm',
    btn('Chọn tất cả nguồn được đọc', 'layers', () => {
      for (const { s, check } of list)
        check.checked = s.status !== 'blocked' && (!s.personal || personal.checked)
    }),
    el('small', 'muted', 'Bật Thư viện riêng trước khi chọn tất cả nếu muốn hỏi cả tài liệu cá nhân.'),
    el('label', 'row', personal, icon('lock'), 'Thư viện riêng'),
    list.map((i) => i.entry),
    field('Độ mới', mode),
    ageField,
    idField,
    btn(
      'Áp dụng',
      'check',
      () => {
        const include =
          personal.checked &&
          (!list.some((i) => i.s.personal) || list.some((i) => i.s.personal && i.check.checked))
        const sources = list
          .filter((i) => i.check.checked && (personal.checked || !i.s.personal))
          .map(({ s, pin, epoch, revision }) => ({
            source_id: s.source_id,
            mode: pin.value,
            ...(pin.value === 'pin' ? { epoch: epoch.value, published_revision: revision.value } : {}),
          }))
        const freshness = {
          mode: mode.value,
          ...(mode.value === 'bounded'
            ? { max_age_seconds: Number(age.value) }
            : mode.value === 'verify_source'
              ? { resource_ids: ids.value.split(',').map((x) => x.trim()) }
              : {}),
        }
        scope = { sources, include_personal: include, freshness }
        return navigate('graph')
      },
      'primary',
    ),
  )
}
async function navigate(next, focus, view) {
  const signal = reset()
  page = next
  const api = (...args) => request(signal, ...args)
  const all = async (path) => {
    const items = []
    let url = path
    do {
      const data = await api(url)
      items.push(...data.items)
      url = data.next_cursor
        ? path + (path.includes('?') ? '&' : '?') + 'cursor=' + encodeURIComponent(data.next_cursor)
        : ''
    } while (url)
    return items
  }
  app.append(box('center', 'Đang kết nối…'))
  try {
    const session = await api('/session')
    expire = setTimeout(
      () => login(errors.UNAUTHENTICATED),
      Math.min(2147483647, Date.parse(session.expires_at) - Date.now()),
    )
    const workspaces = await all('/workspaces')
    signal.throwIfAborted()
    if (!workspaces.some((w) => w.workspace_id === workspace)) {
      workspace = workspaces[0]?.workspace_id || ''
      scope = undefined
    }
    const [sources, docs, grants, preferences] = await Promise.all([
      all('/sources' + (workspace ? '?workspace_id=' + workspace : '')),
      all('/documents'),
      all('/grants'),
      api('/preferences' + (workspace ? '?workspace_id=' + workspace : '')),
    ])
    signal.throwIfAborted()
    const available = [
      ...sources.filter((s) =>
        grants.some(
          (g) =>
            g.workspace_id === workspace &&
            g.action === 'read' &&
            g.scope_id === s.source_id &&
            g.principal_id === session.actor_id &&
            (!g.expires_at || Date.parse(g.expires_at) > Date.now()),
        ),
      ),
      ...docs
        .filter((d) => d.source_id)
        .map((d) => ({ ...d, name: d.title, personal: true, published_revision: d.version })),
    ]
    scope ??= {
      sources: available
        .filter((s) => !s.personal && s.status !== 'blocked')
        .map((s) => ({ source_id: s.source_id, mode: 'latest' })),
      include_personal: preferences.include_personal ?? true,
      freshness:
        preferences.default_mode === 'bounded'
          ? { mode: 'bounded', max_age_seconds: preferences.max_age_seconds ?? 3600 }
          : { mode: 'cached' },
    }
    if (focus)
      scope = {
        sources: [{ source_id: focus.id, mode: 'latest' }],
        include_personal: focus.personal,
        freshness: { mode: 'cached' },
      }
    const choose = select(
      workspaces.length ? workspaces.map((w) => [w.workspace_id, w.name]) : [['', 'Cá nhân']],
      workspace,
      'Không gian',
    )
    choose.onchange = () => {
      workspace = choose.value
      scope = undefined
      navigate('graph')
    }
    const side = el('aside', 'rail', brand(), field('Không gian', choose))
    const root = box('content')
    const ctx = {
      chatSlot: box('chat-slot'),
      workspace,
      workspaces,
      sources,
      available,
      all,
      icon,
      toast,
      api,
      signal,
      session,
      preferences,
      personal: scope.include_personal,
      openCollection: (id) => {
        scope = { sources: [], include_personal: true, collection_ids: [id], freshness: { mode: 'cached' } }
        return navigate('graph')
      },
      navigate,
      refresh: () => navigate(next),
      reloadScope: () => {
        scope = undefined
        return navigate('graph')
      },
      focusTable: focus?.table,
      focusSource: focus?.id,
      explore: (id, personal, table) => navigate('graph', { id, personal, table }),
      picker: () => picker(ctx),
    }
    for (const [key, [label, name]] of Object.entries(nav)) {
      const caption = key === 'admin' && !session.admin ? 'Lời mời' : label
      const group = { graph: 'Không gian làm việc', documents: 'Cá nhân', submissions: 'Quản lý' }[key]
      if (group) side.append(el('small', 'section', group))
      const b = btn(
        caption,
        name,
        () => {
          if (key === 'graph') scope = undefined
          return navigate(key)
        },
        key === next ? 'active' : '',
      )
      if (key === next) b.setAttribute('aria-current', 'page')
      side.append(b)
    }
    side.append(
      box(
        'profile',
        box('avatar', session.display_name.slice(0, 1).toUpperCase()),
        box(
          'grow',
          el('b', '', session.display_name),
          el('small', '', session.admin ? 'Quản trị viên' : 'Thành viên'),
        ),
        btn('Đăng xuất', 'log-out', () => login(), 'bare', true),
      ),
    )
    const top = box(
      'top',
      btn('Trình đơn', 'menu', () => side.classList.toggle('show'), 'mobile bare', true),
      el('h1', '', next === 'admin' && !session.admin ? 'Lời mời' : nav[next][0]),
      box('grow'),
      next === 'graph' &&
        btn(
          scope.include_personal ? 'Có lớp cá nhân' : 'Chỉ nguồn chung',
          'notebook-pen',
          () => navigate('personal'),
          'personal-link',
        ),
      next === 'graph' && btn('Phạm vi', 'settings-2', ctx.picker),
      next === 'graph' && ctx.chatSlot,
      btn(
        'Tải lại',
        'refresh-cw',
        () => {
          scope = undefined
          return navigate(next)
        },
        'bare',
        true,
      ),
    )
    app.replaceChildren(side, box('shell', top, root))
    let reconnecting
    const monitor = async () => {
      try {
        const live = await api('/session')
        if (live.authz_version !== session.authz_version || live.actor_id !== session.actor_id) {
          scope = undefined
          return navigate(next)
        }
        if (ctx.snapshot) {
          const current = await api('/overview', { body: { snapshot_id: ctx.snapshot.snapshot_id, source_ids: [] } })
          if (current.warnings.some((w) => w.code === 'NEW_REVISION_AVAILABLE') && !top.querySelector('.new'))
            top.prepend(
              btn(
                'Có bản mới',
                'refresh-cw',
                () => {
                  scope = undefined
                  return navigate(next)
                },
                'new',
              ),
            )
        }
        if (reconnecting && !signal.aborted) {
          reconnecting.remove()
          reconnecting = undefined
          app.hidden = false
        }
        if (!signal.aborted) tick = setTimeout(monitor, 4000)
      } catch (err) {
        if (signal.aborted) return
        if (!(err instanceof TypeError) && err.status !== 429 && !(err.status >= 500))
          return login('Không xác minh được phiên. Hãy đăng nhập lại.')
        if (!reconnecting) {
          app.hidden = true
          document.querySelectorAll('dialog').forEach(d => d.close())
          reconnecting = box('center', 'Mất kết nối. Đang xác minh lại quyền truy cập…')
          app.after(reconnecting)
          signal.addEventListener('abort', () => {
            reconnecting?.remove()
            app.hidden = false
          }, { once: true })
        }
        tick = setTimeout(monitor, 4000)
      }
    }
    tick = setTimeout(monitor, 4000)
    if (next === 'views') {
      const list = box('saved', el('h2', '', 'Góc nhìn của tôi'))
      root.append(list)
      const views = await all('/views')
      if (!views.length) list.append(el('p', '', 'Chọn một nút trong Khám phá rồi bấm Lưu góc nhìn.'))
      for (const item of views) {
        const path = '/views/' + item.view_id
        list.append(
          box(
            'line entry',
            btn(item.name, 'bookmark', async () => {
              const saved = await api(path)
              scope = {
                sources: saved.sources,
                include_personal: saved.include_personal ?? true,
                freshness: { mode: 'cached' },
              }
              if (saved.workspace_id) workspace = saved.workspace_id
              await navigate('graph', null, saved)
            }),
            ' ' + item.resource_ids.length + ' nút',
            btn(
              'Xóa góc nhìn',
              'trash-2',
              async () => {
                const detail = await api(path)
                if (confirm('Xóa góc nhìn này?')) {
                  await api(path, { method: 'DELETE', headers: { 'If-Match': detail.etag } })
                  await navigate('views')
                }
              },
              'bare',
              true,
            ),
          ),
        )
      }
    } else if (next === 'graph') {
      root.classList.add('explorer')
      const body = {
        ...scope,
        ...(workspace ? { workspace_id: workspace } : {}),
      }
      ctx.snapshot = view ? view.snapshot : await api('/contexts/resolve', { body })
      ctx.personal = view?.include_personal ?? scope.include_personal
      await explorer(root, ctx, view)
    } else await renderConsole(next, root, ctx)
  } catch (err) {
    if (signal.aborted) return
    if (!app.querySelector('.shell')) return login(err.message)
    app.querySelector('.content').replaceChildren(
      box(
        'center',
        icon('circle-alert'),
        err.message,
        btn('Đặt lại phạm vi', 'refresh-cw', () => {
          scope = { sources: [], include_personal: true, freshness: { mode: 'cached' } }
          return navigate('graph')
        }),
      ),
    )
  }
}
function start() {
  const [tenant, token] = location.hash.slice(1).split('/')
  history.replaceState(null, '', '/')
  if (tenant && token) {
    auth = { tenant, token }
    navigate('graph')
  } else login()
}
start()
window.addEventListener('pagehide', () => login())
