'use strict';
const $ = (id) => document.getElementById(id);
const G = LakeGraph,
   lookup = (id) => snapshotView?.index.get(id) ?? G.nodes.find((n) => n.id === id);
const esc = value => String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'","&#39;")
const fresh = () => ({links:[],notes:{},stars:[],pos:{}})
let inputs=[], source='', missing=0, loading=false
const allowed = n => chosen.has(n.kind)&&(!source||source===n.source)
const kinds = {
   "Mục": ['#2266ba', 'M8 6l-6 6 6 6m8-12 6 6-6 6M14 3l-4 18'],
   "Tài liệu": ['#098471', 'M5 3h9l5 5v13H5zM14 3v6h5M9 13h6m-6 4h5'],
   "Bản ghi": [
      '#7956b4',
      'M4 6c0-5 16-5 16 0s-16 5-16 0v12c0 5 16 5 16 0V6M4 12c0 5 16 5 16 0',
   ],
   "Thực thể": [
      '#b75c14',
      'M3 5h18v5a2 2 0 0 0 0 4v5H3v-5a2 2 0 0 0 0-4zM14 8v2m0 4v2',
   ],

};
const paths = {
   search: 'M18 18l4 4M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0',
   close: 'M6 6l12 12M18 6 6 18',
   plus: 'M4 12h16M12 4v16',
   minus: 'M4 12h16',
   help: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M9 9a3 3 0 1 1 4 3l-1 2m0 3v.2',
   route: 'M6 6h11a3 3 0 0 1 0 6H7a3 3 0 0 0 0 6h11M14 15l4 3-4 3',
   focus: 'M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0M12 1v5m0 12v5M1 12h5m12 0h5',
   fit: 'M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6',
   reset: 'M4 10a8 8 0 1 1 1 7M4 4v6h6',
   filter: 'M3 5h18M6 12h12m-9 7h6',
   panel: 'M3 4h18v16H3zM14 4v16',
   download: 'M12 3v12M7 10l5 5 5-5M4 16v5h16v-5',
   star: 'M12 2l3 7 7 .7-5.4 5 1.5 7.3-6.1-4-6.1 4 1.5-7.3L2 9.7 9 9z',
   link: 'M10 14l4-4m-6 1-3 3a4 4 0 0 0 6 6l3-3m-4-10 3-3a4 4 0 1 1 6 6l-3 3',
};
function icon(name, size = 16, fill = 'none') {
   return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="${fill}" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name] || kinds[name][1]}"/></svg>`;
}
document
   .querySelectorAll('[data-i]')
   .forEach((b) => b.insertAdjacentHTML('afterbegin', icon(b.dataset.i)));
let state = fresh()
let selected,
   soft = true,
   mine = true,
   facts = true,
   focus = false,
   chosen = new Set(Object.keys(kinds)),
   path = [],
   edge = null,
   scale = 1,
   x = 0,
   y = 0,
   drag = null,
   timer;
const map = $('map'),
   inspector = $('inspector'),
   filters = $('filters');
filters.hidden = innerWidth <= 1100;
inspector.hidden = innerWidth <= 760;
function toast(s) {
   $('toast').textContent = s;
   $('toast').hidden = false;
   clearTimeout(timer);
   timer = setTimeout(() => ($('toast').hidden = true), 2400);
}

let snapshotView = null;
const pos = (n) => state.pos[n.id] || n;
function view(full = false) {
   const v = G.slice(
      [...chosen],
      [
         ...G.edges.filter((e) => (e.soft ? soft : facts)),
         ...(mine ? state.links : []),
      ],
   );
   if(source){
      v.nodes=v.nodes.filter(allowed)
      v.edges=v.edges.filter(e=>allowed(lookup(e.a))&&allowed(lookup(e.b)))
   }
   if (snapshotView) return snapshotView.layout(v, full);
   if (focus && selected) {
      const ids = new Set([selected]);
      for (const e of v.edges)
         if (e.a === selected || e.b === selected) {
            ids.add(e.a);
            ids.add(e.b);
         }
      v.nodes = v.nodes.filter((n) => ids.has(n.id));
      v.edges = v.edges.filter((e) => ids.has(e.a) && ids.has(e.b));
   }
   return v;
}
function fit() {
   const blank=!G.nodes.length
   document.querySelector('main').classList.toggle('blank',blank)
   $('empty').hidden=!blank
   $('export').disabled=!view().nodes.length
   $('import').hidden=blank
   const points = (snapshotView && path.length ? path.map(lookup) : view().nodes).map(pos);
   if (!points.length) return draw();
   const xs = points.map((p) => p.x),
      ys = points.map((p) => p.y),
      l = Math.min(...xs),
      r = Math.max(...xs),
      t = Math.min(...ys),
      b = Math.max(...ys);
   scale = Math.max(
      snapshotView ? 0.001 : 0.06,
      Math.min(
         1.5,
         (map.clientWidth - 32) / (r - l + 168),
         (map.clientHeight - 140) / (b - t + 125),
      ),
   );
   x = (map.clientWidth - (l + r) * scale) / 2;
   y = (map.clientHeight - (t + b) * scale) / 2 - 8;
   draw();
}
function zoom(f, cx = map.clientWidth / 2, cy = map.clientHeight / 2) {
   const next = Math.min(3, Math.max(snapshotView ? 0.001 : 0.06, scale * f));
   x = cx + ((x - cx) * next) / scale;
   y = cy + ((y - cy) * next) / scale;
   scale = next;
   if (snapshotView) snapshotView.camera(); else draw();
}
function draw() {
   const v = view(),
      size = Math.min(1.5, Math.max(0.8, 1 / scale)),
      r = (n) => (n.id === selected ? 30 : 22) * size;
   const points = new Map(v.nodes.map((n) => [n.id, pos(n)]));
   $('count').textContent =
      v.nodes.length + ' nút · ' + v.edges.length + ' cạnh';
   $('scale').textContent = Math.round(scale * 100) + '%';
   $('focus').classList.toggle('active', focus);
   $('focus').disabled = !selected;
   $('export').disabled = !v.nodes.length;
   $('path').disabled = v.nodes.length < 2;
   $('notice').hidden = !!v.nodes.length && !path.length;
   $('notice').textContent = path.length
      ? 'Đường nối hai chiều · ' + (path.length - 1) + ' bước   ×'
      : 'Không có nút · Hiện tất cả';
   if (snapshotView) return snapshotView.render(v);
   const scene = $('scene');
   scene.setAttribute('transform', `translate(${x} ${y}) scale(${scale})`);
   scene.innerHTML =
      v.edges
         .map((e, i) => {
            const a = points.get(e.a),
               b = points.get(e.b),
               dx = b.x - a.x,
               dy = b.y - a.y,
               d = Math.hypot(dx, dy) || 1;
            const end = (r(lookup(e.b)) + 5 * size) / d,
               start = (r(lookup(e.a)) + 3 * size) / d;
            const lit = path.length
               ? path.some(
                    (id, j) =>
                       id === e.a &&
                       (path[j - 1] === e.b || path[j + 1] === e.b),
                 )
               : edge
                 ? edge === e
                 : [e.a, e.b].includes(selected);
            const color = e.private ? '#b0528b' : lit ? '#25786f' : '#a9b8bc';
            return `<g class="edge" data-e="${i}" role="button" tabindex="0" aria-label="${esc(lookup(e.a).name)} ${esc(e.type)} ${esc(lookup(e.b).name)}"><title>${esc(e.type)} · ${esc(e.proof)}</title><path d="M${a.x + start * dx} ${a.y + start * dy}L${b.x - end * dx} ${b.y - end * dy}" stroke="transparent" stroke-width="16"/><path class="shaft" d="M${a.x + start * dx} ${a.y + start * dy}L${b.x - end * dx} ${b.y - end * dy}" stroke="${color}" stroke-width="${(lit ? 2 : 1.35) * size}" stroke-dasharray="${e.soft ? '5 5' : e.private ? '9 3' : 'none'}" marker-end="url(#arrow)"/>${lit&&d>145*size?'<text text-anchor="middle" class="label" font-size="'+(11*size)+'" x="'+((a.x+b.x)/2)+'" y="'+((a.y+b.y)/2-5)+'">'+esc(e.type.slice(0,20))+'</text>':''}</g>`;
         })
         .join('') +
      v.nodes
         .map((n) => {
            const p = pos(n),
               c = kinds[n.kind][0],
               sel = selected === n.id,
               R = r(n) / size;
            return `<g tabindex="0" role="button" aria-label="${esc(n.name)} · ${n.kind}" class="node" data-id="${n.id}" transform="translate(${p.x} ${p.y}) scale(${size})" opacity="${path.length && !path.includes(n.id) ? 0.35 : 1}"><title>${esc(n.name)} · ${esc(n.ref)}</title>
  ${sel ? `<circle r="${R + 7}" fill="white" stroke="${c}" stroke-width="1.6"/>` : ''}
  <circle class="disc" r="${R}" fill="${c}" stroke="white" stroke-width="2"/>
  <g transform="translate(-11 -11)" color="white">${icon(n.kind, 22)}</g>
  <text text-anchor="middle" class="label" font-size="${sel ? 15 : 13}" y="${R + 21}">${esc(n.name.length>24?n.name.slice(0,22)+'…':n.name)}</text></g>`;
         })
         .join('');
}
function line(n, tail = '') {
   return `<button class="link" data-open="${n.id}"><span class="dot" style="--c:${kinds[n.kind][0]}"></span><span>${esc(n.name)}</span><small>${esc(tail)}</small></button>`;
}
function renderFilters() {
   $('sources').innerHTML = Object.keys(kinds)
      .map(
         (k) =>
            `<label class="line"><input type="checkbox" value="${k}" ${chosen.has(k) ? 'checked' : ''}><span class="dot" style="--c:${kinds[k][0]}"></span>${k}<small>${G.nodes.filter((n) => n.kind === k).length}</small></label>`,
      )
      .join('');
   const sources=[...new Set(G.nodes.map(n=>n.source))]
   $('fileList').innerHTML='<label for="source">Nguồn dữ liệu</label><select id="source"><option value="">Tất cả nguồn</option>'+sources.map((v,i)=>'<option value="'+i+'" '+(source===v?'selected':'')+'>'+esc(v)+'</option>').join('')+'</select>'+(missing?'<p>'+missing+' tham chiếu chưa nối được.</p>':'')
   $('source').onchange=e=>{source=e.target.value===''?'':sources[Number(e.target.value)];refresh()}
   $('types').innerHTML = [
      ['facts', 'Có bằng chứng', facts, ''],
      ['soft', 'Suy luận', soft, 'soft'],
      ['mine', 'Liên kết riêng', mine, 'private'],
   ]
      .map(
         ([id, name, on, cls]) =>
            `<label class="line"><input value="${id}" type="checkbox" ${on ? 'checked' : ''}><span class="sample ${cls}"></span>${name}</label>`,
      )
      .join('');
   $('stars').innerHTML =
      state.stars.map((id) => line(lookup(id))).join('') ||
      '<small>Chọn ngôi sao trong chi tiết nút để lưu tại đây.</small>';
}
function togglePanels(panel) {
   panel.hidden = !panel.hidden;
   if (!panel.hidden && innerWidth <= 760)
      (panel === filters ? inspector : filters).hidden = true;
   fit();
}
function showInspector() {
   if (innerWidth <= 1100) filters.hidden = true;
   if (inspector.hidden) {
      inspector.hidden = false;
      fit();
   }
}
function select(id, reveal = true) {
   edge = null;
   path = [];
   selected = id;
   if (reveal) {
      chosen.add(lookup(id).kind);source='';
      focus = false;
      renderFilters();
      $('query').value = '';
      $('matches').innerHTML = '';
      if (innerWidth <= 1100) filters.hidden = true;
   }
   showInspector();
   inspect();
   if (snapshotView && reveal) snapshotView.center(id);
   else if (reveal || focus) fit();
   else draw();
}
function inspect() {
   const n = lookup(selected);
   inspector.scrollTop=0
   inspector.innerHTML =
      '<div class="section"><div class="row"><h2>' +
      (edge ? 'Chi tiết cạnh' : 'Chi tiết nút') +
      '</h2><button id="dismiss" class="plain" aria-label="Đóng chi tiết">' +
      icon('close') +
      '</button></div><div id="info"></div></div>';
   $('dismiss').onclick = () => togglePanels(inspector);
   if (edge) {
      $('info').innerHTML =
         `<p>Nút nguồn</p>${line(lookup(edge.a))}<p>Quan hệ</p><b>${esc(edge.type)}</b><p>Nút đích</p>${line(lookup(edge.b))}<p>${edge.soft ? 'Suy luận' : edge.private ? 'Riêng tư' : 'Bằng chứng'}</p><p class="mono">${esc(edge.proof)}</p>${edge.private ? '<button class="wide danger" id="remove">Gỡ liên kết riêng</button>' : ''}`;
      if (edge.private)
         $('remove').onclick = () => {
            state.links = state.links.filter((e) => e !== edge);
            edge = null;
            inspect();
            draw();
         };
      return;
   }
   if (!n) {
      $('info').innerHTML = '<p>Chọn một nút trên đồ thị.</p>';
      return;
   }
   const links = view(true).edges.filter(
      (e) => e.a === selected || e.b === selected,
   );
   $('info').innerHTML =
      `<div class="nodeTitle"><span class="tile" style="--c:${kinds[n.kind][0]}">${icon(n.kind, 22)}</span><div><strong>${esc(n.name)}</strong><br><small>${n.kind}</small></div><div class="spacer"></div><button class="plain" id="star" aria-label="Đánh dấu" aria-pressed="${state.stars.includes(n.id)}">${icon('star', 19, state.stars.includes(n.id) ? '#ffc853' : 'none')}</button></div><span class="mono">${esc(n.ref)}</span><p class="body">${esc(n.description.slice(0,3500)||'Xem nội dung trong các mục liên quan.')}${n.description.length>3500?'…':''}</p><button id="link" class="wide primary">${icon('link')} Tạo liên kết riêng</button>`;
   inspector.insertAdjacentHTML(
      'beforeend',
      `<div class="section"><h3>Quan hệ · ${links.length}</h3>${links.map((e) => line(lookup(e.a === selected ? e.b : e.a), (e.a === selected ? '→ ' : '← ') + e.type)).join('') || '<small>Không có cạnh trong bộ lọc.</small>'}</div><div class="section"><h3>Ghi chú cá nhân</h3><textarea id="note" aria-label="Ghi chú cá nhân" placeholder="Thêm ghi chú cho nút này…" maxlength="2000"></textarea><small id="saved">Chỉ giữ đến khi tải lại trang</small></div>`,
   );
   $('note').value = state.notes[n.id] || '';
   $('note').oninput = () => {
      state.notes[n.id] = $('note').value;
      $('saved').textContent = 'Đã ghi trong phiên';
   };
   $('star').onclick = () => {
      state.stars = state.stars.includes(n.id)
         ? state.stars.filter((id) => id !== n.id)
         : [...state.stars, n.id];
      renderFilters();
      inspect();
   };
   $('link').onclick = () => choose(true);
}
function choose(link) {
   const candidates = view(true).nodes.filter(
      (n) =>
         n.id !== selected && (!link || G.connect(selected, n.id, state.links)),
   );
   $('dialogTitle').textContent = link
      ? 'Tạo liên kết riêng'
      : 'Tìm đường hai chiều';
   $('dialogBody').innerHTML =
      `<p>Từ <b>${esc(lookup(selected).name)}</b> đến</p>` +
      (candidates.length
         ? `<select aria-label="Nút đích" id="target">${candidates.map((n) => `<option value="${n.id}">${esc(n.name)}</option>`).join('')}</select><p>${link ? 'Chỉ giữ trong phiên này. Không thay đổi nguồn.' : 'Tìm đường ngắn nhất qua các cạnh đang hiện, bỏ qua hướng cạnh.'}</p><button class="primary wide" id="confirm">${link ? 'Tạo liên kết' : 'Tìm đường'}</button>`
         : '<p>Không còn nút phù hợp. Hãy mở rộng bộ lọc.</p>');
   $('modal').showModal();
   if (candidates.length)
      $('confirm').onclick = () => {
         const id = $('target').value;
         if(!lookup(id)||!lookup(selected))return;
         edge = null;
         path = [];
         if (link) {
            state.links.push(G.connect(selected, id, state.links));
            mine = true;
            snapshotView?.showLink(id);
            renderFilters();
            inspect();
         } else {
            path = G.route(selected, id, view(true).edges);
            if (!path.length) toast('Không có đường trong bộ lọc hiện tại');
         }
         if (innerWidth <= 760) inspector.hidden = true;
         fit();
      };
}
function refresh() {
   edge = null;
   path = [];
   if (!lookup(selected)||!allowed(lookup(selected))) {
      focus = false;
      selected = G.nodes.find(allowed)?.id;
   }
   renderFilters();
   inspect();
   fit();
}
$('sources').onchange = (e) => {
   const t = e.target;
   chosen[t.checked ? 'add' : 'delete'](t.value);
   refresh();
};
$('types').onchange = (e) => {
   const t = e.target;
   if (t.value === 'mine') mine = t.checked;
   else if (t.value === 'soft') soft = t.checked;
   else facts = t.checked;
   refresh();
};
$('all').onclick = () => {source='';snapshotView?.reset();
   chosen = new Set(Object.keys(kinds));
   focus = false;
   mine = facts = soft = true;
   refresh();
};
$('notice').onclick = () => {
   if (path.length) {
      path = [];
      fit();
   } else $('all').click();
};
$('focus').onclick = () => {
   focus = !focus;
   refresh();
};
$('path').onclick = () => choose(false);
$('fit').onclick = fit;
$('plus').onclick = () => zoom(1.2);
$('minus').onclick = () => zoom(1 / 1.2);
$('reset').onclick = () => {
   state.pos = {};
   fit();
};
$('filter').onclick = () => togglePanels(filters);
$('details').onclick = () => togglePanels(inspector);
filters
      .querySelector('h2')
      .insertAdjacentHTML(
         'beforeend',
         '<button class="plain" id="hideFilter" aria-label="Đóng bộ lọc" style="float:right">' +
            icon('close') +
            '</button>',
      );
$('hideFilter').onclick = () => togglePanels(filters);
$('query').oninput = () => {
   const q = $('query').value.toLowerCase().trim();
   $('matches').innerHTML = q
      ? G.nodes
           .filter((n) =>
              [n.name, n.kind, n.ref, n.description]
                 .join(' ')
                 .toLowerCase()
                 .includes(q),
           )
           .map((n) => line(n))
           .join('') || '<p>Không tìm thấy nút.</p>'
      : '';
};
$('query').onkeydown = (e) => {
   if (e.key === 'Enter') $('matches').querySelector('button')?.click();
};
document.addEventListener('click', (e) => {
   const el = e.target.closest('[data-open]');
   if (el) select(el.dataset.open);
});
function activate(el) {
   if (el.dataset.id) select(el.dataset.id, false);
   else if (el.dataset.e) {
      edge = view().edges[+el.dataset.e];
      path = [];
      showInspector();
      inspect();
      draw();
   }
}
map.onkeydown = (e) => {
   if (['Enter', ' '].includes(e.key) && e.target !== map) {
      e.preventDefault();
      const id = e.target.dataset.id;
      activate(e.target);
      if (id) map.querySelector('[data-id="' + id + '"]')?.focus();
   }
};
map.onpointerdown = (e) => {
   if (e.button !== 0) return;
   const el = e.target.closest('[data-id],[data-e]') || map,
      n = lookup(el.dataset.id);
   drag = {
      el,
      n,
      x: e.clientX,
      y: e.clientY,
      origin: n ? pos(n) : { x, y },
      moved: false,
   };
   map.setPointerCapture(e.pointerId);
};
map.onpointermove = (e) => {
   if (!drag) return;
   const dx = e.clientX - drag.x,
      dy = e.clientY - drag.y;
   if (!drag.moved && Math.hypot(dx, dy) < 4) return;
   drag.moved = true;
   if (drag.n)
      state.pos[drag.n.id] = {
         x: drag.origin.x + dx / scale,
         y: drag.origin.y + dy / scale,
      };
   else {
      x = drag.origin.x + dx;
      y = drag.origin.y + dy;
      if (snapshotView) return snapshotView.camera();
   }
   draw();
};
map.onpointercancel = () => (drag = null);
map.onpointerup = () => {
   if (!drag) return;
   if (!drag.moved) activate(drag.el);
   drag = null;
};
map.addEventListener(
   'wheel',
   (e) => {
      e.preventDefault();
      const r = map.getBoundingClientRect();
      zoom(e.deltaY < 0 ? 1.1 : 1 / 1.1, e.clientX - r.left, e.clientY - r.top);
   },
   { passive: false },
);
$('export').onclick = () => {
   if(!confirm('Xuất JSON có cả nội dung các nút đang hiển thị? Ghi chú và liên kết riêng sẽ được bỏ qua.'))return
   const v = view(),
      data = {
         format: 'context-lake-local-1',
         nodes: v.nodes.map((n) => ({ ...n, ...pos(n) })),
         edges: v.edges.filter((e) => !e.private),
      };
   const a = document.createElement('a');
   a.href = URL.createObjectURL(
      new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
   );
   a.download = 'context-graph.json';
   a.click();
   setTimeout(() => URL.revokeObjectURL(a.href), 5000);
   toast('Đã xuất phần đang xem, bỏ qua ghi chú và liên kết riêng');
};
$('help').onclick = () => {
   $('dialogTitle').textContent = 'Khám phá đồ thị';
   $('dialogBody').innerHTML =
      '<p>Chọn nút hoặc cạnh để xem bằng chứng. Kéo nút để sắp xếp, kéo nền để di chuyển, cuộn để thu phóng.</p><p>Nhấn / để tìm, Enter để chọn. Lân cận giới hạn một bước. Tìm đường xét cả hai chiều qua các cạnh đang bật.</p><p>Tệp chỉ được đọc ở tab này. Markdown tạo nút theo tiêu đề và liên kết tới tệp cùng tên, [[tên]] nối tới một nút duy nhất. JSON nhận mảng bản ghi, object result hoặc danh sách nodes và edges. Không tải URL ngoài. Tối đa 100 nút, 200 cạnh. Các ghi chú và liên kết riêng mất khi tải lại.</p><button id="clear" class="wide danger">Xóa dữ liệu phiên</button>';
   $('modal').showModal();
   $('clear').onclick = () => {
      if (loading)return;
      if (confirm('Xóa toàn bộ tệp và ghi chú khỏi phiên này?')) {
         snapshotView?.clear(); snapshotView=null; state=fresh(); inputs=[]; source=''; missing=0; G.load([]); selected=undefined; $('query').value=''; $('matches').innerHTML=''
         refresh();
      }
   };
};
document.onkeydown = (e) => {
   if (
      $('modal').open ||
      ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)
   )
      return;
   if (e.key === '/' && G.nodes.length) {
      e.preventDefault();
      if (filters.hidden) togglePanels(filters);
      $('query').focus();
   }
   if (e.key === 'Escape') {
      path = [];
      if (innerWidth <= 1100) filters.hidden = true;
      if (innerWidth <= 760) inspector.hidden = true;
      fit();
   }
};
async function ingest(list){
 if(loading||!list.length)return
 loading=true
 try{
  const files=Array.from(list)
  if(inputs.length+files.length>30||files.reduce((s,f)=>s+f.size,0)+inputs.reduce((s,f)=>s+f.size,0)>2000000)throw Error('Giới hạn 30 tệp và 2 MB cho mỗi phiên.')
  const incoming=await Promise.all(files.map(async f=>({name:f.name,text:await f.text(),size:f.size})))
  const batch=[...inputs,...incoming]
  if($('modal').open)$('modal').close()
  missing=G.load(batch)
  snapshotView?.append()
  inputs=batch
  $('query').value='';$('matches').innerHTML=''
  chosen=new Set(Object.keys(kinds));source='';focus=false;facts=true
  selected=selected||G.nodes[0]?.id
  refresh()
  toast(G.nodes.length+' nút · '+G.edges.length+' cạnh'+(missing?' · '+missing+' tham chiếu chưa nối':''))
 }catch(e){toast(e.message)}
 finally{loading=false;$('files').value=''}
}
$('first').onclick=$('import').onclick=()=>$('files').click()
$('files').onchange=e=>ingest(e.target.files)
document.ondragover=e=>{e.preventDefault();$('canvas').classList.add('drop')}
document.ondragleave=()=>$('canvas').classList.remove('drop')
document.ondrop=e=>{e.preventDefault();$('canvas').classList.remove('drop');ingest(e.dataTransfer.files)}
window.onresize = () => {
   if(innerWidth<=1100)filters.hidden=true
   if(innerWidth<=760)inspector.hidden=true
   fit()
};
renderFilters();
inspect();
fit();
