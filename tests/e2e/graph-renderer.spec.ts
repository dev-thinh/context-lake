import { test, expect } from '@playwright/test'
import { resolve } from 'node:path'

for (const fallback of [false, true])
  test('graph interaction, forced fallback = ' + fallback, async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.route('http://graph.test/**', (route) => {
      const path = new URL(route.request().url()).pathname
      if (path === '/')
        return route.fulfill({
          contentType: 'text/html',
          body: `
      <link rel="stylesheet" href="main.css">
      <div id="app"><main class="explorer content"></main></div><div id="notice"></div>
      <script type="module">
        import { explorer } from './graph.js'
        if (${fallback}) {
          const get = HTMLCanvasElement.prototype.getContext
          HTMLCanvasElement.prototype.getContext = function (type,...args) {
            return type === 'webgl2' ? null : get.call(this,type,...args)
          }
        }
        const source = {source_id:'s',name:'Sample',provider:'servicenow'}
        const root = {id:'root',kind:'table',name:'assets',source_id:'s'}
        const nodes = Array.from({length:300},(_,i)=>({id:'f'+i,name:'Field '+i,kind:'field',source_id:'s'}))
        const edges = nodes.map(({id})=>({id:'e'+id,from_id:'root',to_id:id,relation:'contains'}))
        await explorer(document.querySelector('main'),{
          api:async path => path==='/overview'?{items:[{source_id:'s',count:301,kinds:['table','field']}]}:
            path==='/graph/analyze'?{revision:'7',lineage:[root],fields:[{name:'assets.priority',relations:1}],counts:{matched:1,objects:1},objects:[
              {id:'r',kind:'business_rule',name:'Set urgency',values:{when:'before',order:'90'},links:[{relation:'reads',field:'assets.priority'}],
              evaluations:[],effects:['emits/test.event/location']}],links:[],cycles:[],pairs:[],audit:[]}:
            path==='/graph/rules'?{items:[]}:path==='/search'?{items:[root]}:
            path==='/inspect'?{nodes:[root],edges:[]}:{nodes,edges},
          sources:[source],available:[source],snapshot:{sources:[source],snapshot_id:'demo'},
          signal:new AbortController().signal,chatSlot:document.createElement('div'),
        })
      </script>`,
        })
      if (path === '/src/context/intent.js') return route.fulfill({ path: resolve('src/context/intent.js') })
      if (['/graph.js','/impact.js', '/graph-renderer.js', '/main.css', '/ui.js'].includes(path))
        return route.fulfill({ path: resolve('apps/web', path.slice(1)) })
      return route.fulfill({ status: 404 })
    })
    await page.goto('http://graph.test/')
    const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
    await click('assets')
    await click('Theo trường')
    await click('priority · 1')
    await expect(page.locator('.focus-list')).toContainText('Đọc assets.priority')
    await click('Bỏ chọn')
    await page.getByLabel('Lọc tên trường').fill('priority')
    await click('Xem trường')
    await expect(page.locator('.focus-list')).toContainText('Đọc assets.priority')
    await click('Thứ tự')
    await expect(page.locator('.focus-list')).toContainText('before · 90')
    await click('Lời gọi')
    await expect(page.locator('.focus-list')).toContainText('test.event')
    await click('Chất lượng')
    await expect(page.locator('.focus-list')).toContainText('Kiểm tra tĩnh')
    await click('Xung đột')
    await expect(page.locator('.focus-list')).toContainText('Chưa thấy')
    await click('Thay đổi')
    await expect(page.locator('.focus-list')).toContainText('Phiên bản hiện tại')
    await page.locator('.focus-tabs').getByText('Business Rule',{exact:true}).click()
    await click('Mở trên sơ đồ')
    await click('Ghim nút')
    await expect(page.locator('.vertex.pinned')).toHaveCount(1)
    await click('Mở rộng')
    const canvas = page.locator('[data-renderer]')
    await expect(canvas).toHaveAttribute(
      'data-renderer',
      !fallback && (await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2')))
        ? 'webgl2'
        : 'canvas',
    )
    await expect(page.locator('.vertex')).toHaveCount(0)
    await click('Xếp theo hướng liên kết')
    await click('Đến nút đã chọn')
    await click('Chọn nhiều nút')
    await canvas.click()
    await expect(page.locator('.graph-actions')).toContainText('1 nút')
    await click('Ẩn')
    await expect(page.locator('.count')).toContainText('300 nút · 0 cạnh')
    await click('Quay lại')
    await expect(page.locator('.count')).toContainText('301 nút · 300 cạnh')
    await click('Làm lại')
    await expect(page.locator('.count')).toContainText('300 nút · 0 cạnh')
    await click('Lọc đồ thị')
    await click('Đặt lại và hiện mọi nút')
    await click('Lọc đồ thị')
    const facet = page.getByLabel('Loại nút', { exact: true })
    await expect(facet).toContainText('Trường (300)')
    await facet.selectOption('table')
    await click('Áp dụng')
    await expect(page.locator('.vertex.pinned')).toHaveCount(1)
    await click('Danh sách')
    await expect(page.locator('.listing .plane button')).toHaveCount(1)
    expect(errors).toEqual([])
  })
