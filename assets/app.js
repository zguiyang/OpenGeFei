/* OpenGeFei 静态阅读站
 * 数据：data/index.json（目录/列表/阅读路径）+ data/search.json（全文索引）
 * 存储：localStorage 存偏好设置；IndexedDB 存索引缓存、正文缓存、已读状态
 * 无任何外部依赖，marked / DOMPurify 均为本地文件
 */
'use strict';
/* global marked, DOMPurify */

const $ = (s) => document.querySelector(s);
const enc = encodeURIComponent;
const dec = decodeURIComponent;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const SECTION_LABEL = {
  articles: '文章', guide: '教程', stories: '故事',
  wall: '报喜墙', community: '社群索引', custom: '我的添加', order: '推荐阅读',
};
const DEFAULT_SETTINGS = {
  sorts: { articles: 'date-desc', guide: 'default', stories: 'default', wall: 'default', community: 'default', custom: 'default' },
  category: 'all', from: '', to: '', theme: 'light',
};

const state = {
  db: null,
  index: null,
  settings: loadSettings(),
  read: new Set(),
  docMap: new Map(),      // path -> {item, kind}
  query: '',
  searchDocs: null,
  lastList: [],           // 当前列表（供阅读器上一篇/下一篇）
  lastSection: 'articles',
};

/* ================= 存储 ================= */

function loadSettings() {
  try {
    const s = JSON.parse(localStorage.getItem('ogf-settings') || '{}');
    return { ...DEFAULT_SETTINGS, ...s, sorts: { ...DEFAULT_SETTINGS.sorts, ...(s.sorts || {}) } };
  } catch { return { ...DEFAULT_SETTINGS, sorts: { ...DEFAULT_SETTINGS.sorts } }; }
}
function saveSettings() {
  try { localStorage.setItem('ogf-settings', JSON.stringify(state.settings)); } catch { /* 忽略 */ }
}

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('opengefei', 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const name of ['meta', 'content', 'read', 'search']) db.createObjectStore(name);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
function idbGet(store, key) {
  return new Promise((resolve) => {
    try {
      const tx = state.db.transaction(store, 'readonly');
      const req = tx.objectStore(store).get(key);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
}
function idbPut(store, value, key) {
  return new Promise((resolve) => {
    try {
      const tx = state.db.transaction(store, 'readwrite');
      tx.objectStore(store).put(value, key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch { resolve(false); }
  });
}
function idbDel(store, key) {
  return new Promise((resolve) => {
    try {
      const tx = state.db.transaction(store, 'readwrite');
      tx.objectStore(store).delete(key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch { resolve(false); }
  });
}
function idbKeys(store) {
  return new Promise((resolve) => {
    try {
      const tx = state.db.transaction(store, 'readonly');
      const req = tx.objectStore(store).getAllKeys();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => resolve([]);
    } catch { resolve([]); }
  });
}

/* ================= 启动 ================= */

async function boot() {
  applyTheme();
  try { state.db = await openDB(); } catch { /* 无 IndexedDB 时仍可在线使用 */ }
  if (state.db) state.read = new Set(await idbKeys('read'));

  // 索引：网络优先（保证上游更新后同步），失败回退本地缓存
  let index = null, offline = false;
  try {
    const r = await fetch('data/index.json', { cache: 'no-store' });
    if (!r.ok) throw new Error(r.status);
    index = await r.json();
    if (state.db) idbPut('meta', index, 'index');
  } catch {
    index = state.db ? await idbGet('meta', 'index') : null;
    offline = true;
  }
  if (!index) {
    $('#content').innerHTML = '<div class="empty">无法加载数据索引。请确认 data/index.json 存在（运行 node scripts/build-index.mjs 生成）。</div>';
    return;
  }
  state.index = index;
  buildDocMap();
  buildTabs();
  bindEvents();
  render();
  if (offline) toast('离线模式：使用本地缓存数据');
}

function buildDocMap() {
  for (const [kind, items] of Object.entries(state.index.sections)) {
    for (const item of items) state.docMap.set(item.path, { item, kind });
  }
  // 各级 README 也允许在阅读器中打开
  const readmes = ['README.md', 'articles/README.md', 'guide/README.md', 'stories/README.md', 'wall/README.md', 'community/README.md'];
  for (const c of state.index.categories) readmes.push(`articles/${c.id}/README.md`);
  for (const p of readmes) if (!state.docMap.has(p)) state.docMap.set(p, { item: { path: p, title: p }, kind: 'readme' });
}

function buildTabs() {
  if (state.index.counts.custom > 0 && !document.querySelector('[data-section="custom"]')) {
    const a = document.createElement('a');
    a.href = '#/custom';
    a.dataset.section = 'custom';
    a.textContent = '我的添加';
    const orderTab = document.querySelector('[data-section="order"]');
    orderTab.parentNode.insertBefore(a, orderTab);
  }
}

function bindEvents() {
  window.addEventListener('hashchange', () => { closeSidebar(); render(); });

  let timer = null;
  $('#search').addEventListener('input', (e) => {
    clearTimeout(timer);
    timer = setTimeout(() => { state.query = e.target.value.trim(); render(); }, 220);
  });
  $('#search').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.target.value = ''; state.query = ''; render(); }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) {
      e.preventDefault(); $('#search').focus();
    }
  });

  $('#themeToggle').addEventListener('click', () => {
    state.settings.theme = state.settings.theme === 'dark' ? 'light' : 'dark';
    saveSettings(); applyTheme();
  });
  $('#sidebarToggle').addEventListener('click', () => $('#sidebar').classList.toggle('open'));

  // 列表/路径中的已读按钮、目录跳转（事件委托）
  $('#content').addEventListener('click', (e) => {
    const btn = e.target.closest('.read-btn');
    if (btn) { e.preventDefault(); toggleRead(btn.dataset.path); return; }
    const jump = e.target.closest('[data-scroll]');
    if (jump) { e.preventDefault(); document.getElementById(jump.dataset.scroll)?.scrollIntoView({ behavior: 'smooth' }); }
  });
  $('#dir').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-scroll]');
    if (btn) { e.preventDefault(); document.getElementById(btn.dataset.scroll)?.scrollIntoView({ behavior: 'smooth' }); closeSidebar(); }
  });
}

function applyTheme() {
  document.documentElement.dataset.theme = state.settings.theme;
  $('#themeToggle').textContent = state.settings.theme === 'dark' ? '☀️' : '🌙';
}
function closeSidebar() { $('#sidebar').classList.remove('open'); }

let toastTimer = null;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2200);
}

/* ================= 路由与渲染 ================= */

function parseHash() {
  const h = location.hash || '#/articles';
  if (h.startsWith('#/read/')) return { view: 'reader', path: dec(h.slice(7)) };
  const sec = h.slice(2).split('?')[0];
  return { view: 'list', section: SECTION_LABEL[sec] ? sec : 'articles' };
}

function render() {
  const route = parseHash();
  // 打开正文时退出搜索视图
  if (route.view === 'reader' && state.query) { state.query = ''; $('#search').value = ''; }
  // 顶栏高亮
  let active = route.view === 'reader' ? kindOfPath(route.path) : route.section;
  document.querySelectorAll('#tabs a').forEach((a) => a.classList.toggle('active', a.dataset.section === active));

  if (state.query) { renderSearch(); return; }
  if (route.view === 'reader') { renderReader(route.path); return; }
  state.lastSection = route.section;
  if (route.section === 'order') renderOrder();
  else renderListSection(route.section);
  renderProgress();
}

function kindOfPath(path) {
  if (path.startsWith('articles/')) return 'articles';
  for (const k of ['guide', 'stories', 'wall', 'community', 'custom']) if (path.startsWith(k + '/')) return k;
  return 'articles';
}

/* ---------- 侧栏目录 ---------- */

function renderSidebar(section) {
  const dir = $('#dir');
  const title = $('#sidebarTitle');
  if (section === 'articles') {
    title.textContent = '文章分类';
    const cats = state.index.categories;
    const total = state.index.counts.articles;
    const must = state.index.counts.mustRead;
    const cur = state.settings.category;
    let html = `<li class="${cur === 'all' ? 'active' : ''}"><button data-cat="all"><span class="dir-title">全部文章</span><span class="cnt">${total}</span></button></li>`;
    html += `<li class="${cur === 'mustread' ? 'active' : ''}"><button data-cat="mustread"><span class="dir-title">⭐ 新人必读</span><span class="cnt">${must}</span></button></li>`;
    for (const c of cats) {
      html += `<li class="${cur === c.id ? 'active' : ''}"><button data-cat="${esc(c.id)}"><span class="dir-title">${esc(c.label)}</span><span class="cnt">${c.count}</span></button></li>`;
    }
    dir.innerHTML = html;
    dir.querySelectorAll('[data-cat]').forEach((b) => b.addEventListener('click', () => {
      state.settings.category = b.dataset.cat; saveSettings(); closeSidebar(); render();
    }));
  } else if (section === 'order') {
    title.textContent = '阅读路径';
    dir.innerHTML = state.index.tracks.map((t, i) =>
      `<li><button data-scroll="track-${t.id}"><span class="dir-title">${i + 1}. ${esc(t.label)}${t.optional ? '（可选）' : ''}</span></button></li>`
    ).join('');
  } else {
    title.textContent = SECTION_LABEL[section] + '目录';
    const items = state.index.sections[section] || [];
    dir.innerHTML = items.map((it) =>
      `<li><a href="#/read/${enc(it.path)}"><span class="dir-title">${esc(it.title)}</span></a></li>`
    ).join('') || '<li><span class="cnt">暂无内容</span></li>';
  }
}

function renderProgress() {
  const total = state.docMap.size - [...state.docMap.values()].filter((v) => v.kind === 'readme').length;
  const readN = [...state.read].filter((p) => state.docMap.has(p) && state.docMap.get(p).kind !== 'readme').length;
  const d = (state.index.generatedAt || '').slice(0, 10);
  $('#readProgress').innerHTML = `已读 <strong>${readN}</strong> / ${total} 篇<br>数据更新于 ${esc(d)}`;
}

/* ---------- 列表视图 ---------- */

function sortItems(items, section) {
  const mode = state.settings.sorts[section] || 'default';
  const arr = [...items];
  if (mode === 'title') arr.sort((a, b) => a.title.localeCompare(b.title, 'zh'));
  else if (mode === 'date-desc') arr.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  else if (mode === 'date-asc') arr.sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  else if (mode === 'category') arr.sort((a, b) => (a.category || '').localeCompare(b.category || '') || (b.date || '').localeCompare(a.date || ''));
  else if (mode === 'year-desc') arr.sort((a, b) => (b.year || '').localeCompare(a.year || ''));
  else arr.sort((a, b) => (a.order ?? a.year ?? 0) - (b.order ?? b.year ?? 0) || String(a.order ?? a.year ?? '').localeCompare(String(b.order ?? b.year ?? '')));
  return arr;
}

function visibleArticles() {
  const { category, from, to } = state.settings;
  let items = state.index.sections.articles;
  if (category === 'mustread') items = items.filter((a) => a.mustRead);
  else if (category !== 'all') items = items.filter((a) => a.category === category);
  if (from) items = items.filter((a) => a.date && a.date >= from);
  if (to) items = items.filter((a) => a.date && a.date <= to);
  return sortItems(items, 'articles');
}

function renderListSection(section) {
  renderSidebar(section);
  const toolbar = $('#toolbar');
  const content = $('#content');
  const sortVal = state.settings.sorts[section] || 'default';

  const sortOptions = {
    articles: [['date-desc', '日期 · 最新优先'], ['date-asc', '日期 · 最早优先'], ['title', '标题'], ['category', '分类']],
    guide: [['default', '章节顺序'], ['title', '标题']],
    stories: [['default', '编号顺序'], ['title', '标题']],
    wall: [['default', '年份 · 早→晚'], ['year-desc', '年份 · 晚→早']],
    community: [['default', '默认顺序'], ['title', '标题']],
    custom: [['default', '默认顺序'], ['date-desc', '日期 · 最新优先'], ['title', '标题']],
  }[section] || [['default', '默认顺序']];

  let tb = `<label>排序 <select id="sortSel">${sortOptions.map(([v, t]) => `<option value="${v}" ${v === sortVal ? 'selected' : ''}>${t}</option>`).join('')}</select></label>`;

  if (section === 'articles') {
    const years = [...new Set(state.index.sections.articles.map((a) => (a.date || '').slice(0, 4)).filter(Boolean))].sort();
    const { from, to } = state.settings;
    const activeYear = from && to && from.slice(0, 4) === to.slice(0, 4) && from.endsWith('-01-01') && to.endsWith('-12-31') ? from.slice(0, 4) : (!from && !to ? 'all' : '');
    tb += `<span class="chips"><button class="chip ${activeYear === 'all' ? 'active' : ''}" data-year="all">全部年份</button>` +
      years.map((y) => `<button class="chip ${activeYear === y ? 'active' : ''}" data-year="${y}">${y}</button>`).join('') + '</span>';
    tb += `<label>从 <input type="date" id="dateFrom" value="${esc(from)}"></label>`;
    tb += `<label>至 <input type="date" id="dateTo" value="${esc(to)}"></label>`;
    if (from || to || state.settings.category !== 'all') tb += '<button class="link-btn" id="resetFilter">重置筛选</button>';
  }

  let items;
  if (section === 'articles') items = visibleArticles();
  else items = sortItems(state.index.sections[section] || [], section);

  tb += `<span class="result-count">${items.length} 篇</span>`;
  toolbar.innerHTML = tb;

  $('#sortSel').addEventListener('change', (e) => { state.settings.sorts[section] = e.target.value; saveSettings(); render(); });
  if (section === 'articles') {
    $('#dateFrom').addEventListener('change', (e) => { state.settings.from = e.target.value; saveSettings(); render(); });
    $('#dateTo').addEventListener('change', (e) => { state.settings.to = e.target.value; saveSettings(); render(); });
    toolbar.querySelectorAll('[data-year]').forEach((b) => b.addEventListener('click', () => {
      const y = b.dataset.year;
      state.settings.from = y === 'all' ? '' : `${y}-01-01`;
      state.settings.to = y === 'all' ? '' : `${y}-12-31`;
      saveSettings(); render();
    }));
    $('#resetFilter')?.addEventListener('click', () => {
      Object.assign(state.settings, { from: '', to: '', category: 'all' }); saveSettings(); render();
    });
  }

  state.lastList = items;
  content.innerHTML = items.length
    ? `<div class="list">${items.map((it, i) => rowHTML(it, section, i)).join('')}</div>`
    : '<div class="empty">没有符合条件的内容。试试调整筛选或搜索。</div>';
}

function metaOf(it, kind) {
  const parts = [];
  if (it.optional) parts.push('<span class="badge">选读</span>');
  if (kind === 'articles') {
    if (it.mustRead) parts.push('<span class="badge star">必读</span>');
    parts.push(`<span class="badge">${esc(it.categoryLabel)}</span>`);
    if (it.date) parts.push(esc(it.date));
  } else if (kind === 'guide') {
    let t = `第 ${it.order + 1} 章`;
    if (it.note && it.note !== '教程章节') t += ' · ' + esc(it.note);
    parts.push(t);
  }
  else if (kind === 'stories') { if (it.author) parts.push(esc(it.author)); }
  else if (kind === 'wall') parts.push(`${esc(it.year)} 年 · ${it.count} 条`);
  else if (kind === 'community') { if (it.count) parts.push(`${it.count} 篇链接`); }
  else if (kind === 'custom') { if (it.date) parts.push(esc(it.date)); if (it.group) parts.push(esc(it.group)); }
  return parts.join(' ');
}

function rowHTML(it, kind, idx, seq = false) {
  const isRead = state.read.has(it.path);
  const src = it.sourceUrl ? `<a class="ext-link" href="${esc(it.sourceUrl)}" target="_blank" rel="noopener">原文 ↗</a>` : '';
  return `<div class="row ${isRead ? 'is-read' : ''}" data-row="${esc(it.path)}">
    ${seq ? `<span class="seq">${idx + 1}</span>` : ''}
    <div class="row-main">
      <a class="row-title" href="#/read/${enc(it.path)}">${esc(it.title)}</a>
      <span class="row-meta">${metaOf(it, kind)}</span>
    </div>
    <div class="row-side">${src}
      <button class="read-btn ${isRead ? 'on' : ''}" data-path="${esc(it.path)}" title="${isRead ? '取消已读' : '标记已读'}">✓</button>
    </div>
  </div>`;
}

/* ---------- 推荐阅读路径 ---------- */

function renderOrder() {
  renderSidebar('order');
  $('#toolbar').innerHTML = '<span class="result-count">按 README 推荐顺序整理 · 点击 ✓ 记录阅读进度</span>';
  const tracks = state.index.tracks;
  $('#content').innerHTML = tracks.map((t, ti) => {
    const all = t.groups.flatMap((g) => g.items);
    const readN = all.filter((x) => state.read.has(x.path)).length;
    const pct = all.length ? Math.round((readN / all.length) * 100) : 0;
    const groups = t.groups.map((g, gi) => {
      const rows = g.items.map((it, i) => rowHTML(it, it.kind, i, true)).join('');
      if (t.id === 'advanced') {
        const gRead = g.items.filter((x) => state.read.has(x.path)).length;
        return `<details class="track-group" ${gi === 0 ? 'open' : ''}>
          <summary>${esc(g.title)} <span class="cnt" style="color:var(--muted);font-size:12px">（已读 ${gRead}/${g.items.length}，含选读）</span></summary>
          <div class="list">${rows}</div></details>`;
      }
      return `<div class="track-group"><div class="group-title">${esc(g.title)}</div><div class="list">${rows}</div></div>`;
    }).join('');
    return `<section class="track" id="track-${t.id}">
      <div class="track-head"><h2>${ti + 1}. ${esc(t.label)}</h2>${t.optional ? '<span class="track-optional">可选读</span>' : ''}</div>
      <p class="track-desc">${esc(t.desc)}</p>
      <div class="progress"><div style="width:${pct}%"></div></div>
      <div class="progress-text">已读 ${readN} / ${all.length}</div>
      ${groups}
    </section>`;
  }).join('');
  state.lastList = tracks.flatMap((t) => t.groups.flatMap((g) => g.items));
}

/* ---------- 已读状态 ---------- */

async function toggleRead(path) {
  const on = !state.read.has(path);
  if (on) { state.read.add(path); if (state.db) await idbPut('read', Date.now(), path); }
  else { state.read.delete(path); if (state.db) await idbDel('read', path); }
  document.querySelectorAll(`.read-btn[data-path="${CSS.escape(path)}"]`).forEach((b) => {
    b.classList.toggle('on', on);
    b.title = on ? '取消已读' : '标记已读';
    b.closest('.row')?.classList.toggle('is-read', on);
  });
  const rb = $('#readerReadBtn');
  if (rb && rb.dataset.path === path) { rb.classList.toggle('on', on); rb.textContent = on ? '✓ 已读' : '标记已读'; }
  renderProgress();
  // 路径页的进度条需要重算
  if (parseHash().section === 'order' && !state.query) renderOrder();
  toast(on ? '已标记为已读' : '已取消已读标记');
}

/* ---------- 阅读器 ---------- */

async function loadContent(path) {
  try {
    const r = await fetch(path, { cache: 'no-cache' });
    if (!r.ok) throw new Error(r.status);
    const text = await r.text();
    if (state.db) idbPut('content', { text, ts: Date.now() }, path);
    return { text, offline: false };
  } catch {
    const cached = state.db ? await idbGet('content', path) : null;
    if (cached) return { text: cached.text, offline: true };
    throw new Error('加载失败且无本地缓存');
  }
}

function fixLinks(container, currentPath) {
  const dir = currentPath.slice(0, currentPath.lastIndexOf('/') + 1);
  container.querySelectorAll('a[href]').forEach((a) => {
    const href = a.getAttribute('href') || '';
    if (/^(https?:)?\/\//i.test(href) || href.startsWith('mailto:')) {
      a.target = '_blank'; a.rel = 'noopener'; return;
    }
    if (href.startsWith('#')) return;
    const bare = href.split('#')[0];
    if (!bare) return;
    let resolved;
    try { resolved = dec(new URL(bare, 'https://local.invalid/' + dir).pathname.slice(1)); }
    catch { return; }
    if (state.docMap.has(resolved)) a.href = '#/read/' + enc(resolved);
    else { a.href = resolved; a.target = '_blank'; a.rel = 'noopener'; }
  });
}

async function renderReader(path) {
  const entry = state.docMap.get(path);
  const kind = entry?.kind ?? kindOfPath(path);
  const item = entry?.item ?? { path, title: path };
  if (kind !== 'readme') state.lastSection = kind;
  renderSidebar(state.lastSection);
  $('#toolbar').innerHTML = '';

  // 上一篇 / 下一篇
  let list = state.lastList;
  let idx = list.findIndex((x) => x.path === path);
  if (idx === -1) {
    list = state.index.sections[kind] || [];
    idx = list.findIndex((x) => x.path === path);
  }
  const prev = idx > 0 ? list[idx - 1] : null;
  const next = idx >= 0 && idx < list.length - 1 ? list[idx + 1] : null;
  const isRead = state.read.has(path);

  $('#content').innerHTML = `
    <div class="reader-bar">
      <a class="btn" href="#/${state.lastSection}">← 返回列表</a>
      <button class="btn" id="prevBtn" ${prev ? '' : 'disabled'}>上一篇</button>
      <button class="btn" id="nextBtn" ${next ? '' : 'disabled'}>下一篇</button>
      <span class="spacer"></span>
      ${item.sourceUrl ? `<a class="btn" href="${esc(item.sourceUrl)}" target="_blank" rel="noopener">公众号原文 ↗</a>` : ''}
      <button class="btn ${isRead ? 'on' : ''}" id="readerReadBtn" data-path="${esc(path)}">${isRead ? '✓ 已读' : '标记已读'}</button>
    </div>
    <article class="reader">
      <div class="reader-head">
        <h1>${esc(item.title)}</h1>
        <div class="reader-meta">${metaOf(item, kind === 'readme' ? '' : kind) || esc(path)}</div>
      </div>
      <div class="reader-body" id="readerBody"><div class="loading">加载中…</div></div>
    </article>`;

  $('#prevBtn').addEventListener('click', () => { if (prev) location.hash = '#/read/' + enc(prev.path); });
  $('#nextBtn').addEventListener('click', () => { if (next) location.hash = '#/read/' + enc(next.path); });
  $('#readerReadBtn').addEventListener('click', () => toggleRead(path));
  window.scrollTo(0, 0);

  try {
    const { text, offline } = await loadContent(path);
    if (parseHash().path !== path) return; // 期间已跳转
    const body = $('#readerBody');
    body.innerHTML = DOMPurify.sanitize(marked.parse(text, { gfm: true, breaks: false }));
    // 正文首个一级标题与页头重复时去掉
    const firstH1 = body.querySelector('h1');
    if (firstH1 && firstH1.textContent.trim() === String(item.title).trim()) firstH1.remove();
    fixLinks(body, path);
    if (offline) toast('离线模式：显示本地缓存正文');
  } catch (err) {
    $('#readerBody').innerHTML = `<div class="empty">正文加载失败：${esc(err.message)}<br>可尝试访问 <a href="${esc(path)}" target="_blank">原始文件</a></div>`;
  }
}

/* ---------- 全文搜索 ---------- */

async function ensureSearchIndex() {
  if (state.searchDocs) return state.searchDocs;
  let data = null;
  try {
    const r = await fetch('data/search.json', { cache: 'no-store' });
    if (!r.ok) throw new Error(r.status);
    data = await r.json();
    if (state.db) idbPut('search', data, 'search');
  } catch {
    data = state.db ? await idbGet('search', 'search') : null;
  }
  if (!data) throw new Error('搜索索引不可用（离线且无缓存）');
  for (const d of data.docs) d._lower = (d.title + '\n' + d.text).toLowerCase();
  state.searchDocs = data.docs;
  return data.docs;
}

function countOccur(hay, needle, cap = 30) {
  let n = 0, pos = 0;
  while (n < cap && (pos = hay.indexOf(needle, pos)) !== -1) { n++; pos += needle.length; }
  return n;
}

function runSearch(docs, query) {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  const results = [];
  for (const d of docs) {
    let score = 0, ok = true;
    for (const t of tokens) {
      if (!d._lower.includes(t)) { ok = false; break; }
      score += countOccur(d.title.toLowerCase(), t) * 8 + countOccur(d._lower, t);
    }
    if (ok) results.push({ doc: d, score });
  }
  results.sort((a, b) => b.score - a.score);
  return results.slice(0, 80);
}

function highlight(text, tokens) {
  let html = esc(text);
  for (const t of tokens) {
    if (!t) continue;
    const re = new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    html = html.replace(re, (m) => `<mark>${m}</mark>`);
  }
  return html;
}

function snippetOf(doc, tokens) {
  const lower = doc.text.toLowerCase();
  let pos = -1;
  for (const t of tokens) { const p = lower.indexOf(t); if (p !== -1 && (pos === -1 || p < pos)) pos = p; }
  if (pos === -1) pos = 0;
  const start = Math.max(0, pos - 45);
  const s = (start > 0 ? '…' : '') + doc.text.slice(start, start + 150) + (start + 150 < doc.text.length ? '…' : '');
  return highlight(s, tokens);
}

async function renderSearch() {
  const q = state.query;
  $('#toolbar').innerHTML = '';
  $('#content').innerHTML = '<div class="loading">正在加载全文索引…</div>';
  let docs;
  try { docs = await ensureSearchIndex(); }
  catch (err) { $('#content').innerHTML = `<div class="empty">${esc(err.message)}</div>`; return; }
  if (state.query !== q) return; // 输入已变化
  const tokens = q.toLowerCase().split(/\s+/).filter(Boolean);
  const results = runSearch(docs, q);
  state.lastList = results.map((r) => {
    const e = state.docMap.get(r.doc.path);
    return e ? e.item : { path: r.doc.path, title: r.doc.title };
  });
  $('#content').innerHTML = `
    <div class="search-head">全文搜索 <strong>“${esc(q)}”</strong> · ${results.length} 条结果${results.length === 80 ? '（仅显示前 80 条）' : ''}
      · 多个关键词用空格分隔，需同时命中 · <button class="link-btn" id="clearSearch">清除搜索</button></div>
    ${results.length ? `<div class="list">${results.map(({ doc }) => {
      const isRead = state.read.has(doc.path);
      return `<div class="row ${isRead ? 'is-read' : ''}">
        <div class="row-main">
          <a class="row-title" href="#/read/${enc(doc.path)}">${highlight(doc.title, tokens)}</a>
          <span class="row-meta"><span class="badge">${esc(SECTION_LABEL[doc.kind] || doc.kind)}</span></span>
          <span class="snippet">${snippetOf(doc, tokens)}</span>
        </div>
        <div class="row-side"><button class="read-btn ${isRead ? 'on' : ''}" data-path="${esc(doc.path)}" title="标记已读">✓</button></div>
      </div>`;
    }).join('')}</div>` : '<div class="empty">没有匹配的内容。换个关键词试试。</div>'}`;
  $('#clearSearch').addEventListener('click', () => { $('#search').value = ''; state.query = ''; render(); });
}

boot();
