import { ICON } from './icons.js?v=68';
import { kvGet, kvSet, kvDel, kvKeys, kvDelPrefix } from './db.js?v=68';
import { Player, fmtTime, keyLetter, isTextEntry } from './player.js?v=68';
import { getKey, saveKey, clearKey, getModel, saveModel, MODELS, checkKeyFormat, cleanKey, testKey } from './ai.js?v=68';

const VERSION = 68;
const VIDEO_EXT = new Set(['mp4', 'webm', 'm4v', 'mov', 'mkv', 'ogv', 'ogg', 'avi', 'mpg', 'mpeg', 'ts', 'm2ts', 'flv', 'wmv', '3gp']);
const SUB_EXT = new Set(['srt', 'vtt', 'ass', 'ssa', 'sub']);
const IMG_EXT = new Set(['jpg', 'jpeg', 'png', 'webp', 'avif', 'bmp', 'gif']);

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const DEFAULT_SETTINGS = {
  theme: 'night', showCovers: true, subSize: 46, subBottom: 9, subBg: 85, subColor: '#ffffff', subOn: true,
  autoNext: true, maxBoost: 300, boost: 100, resumeMode: 'auto', fast: '1', view: 'carousel', keyBadges: false, carouselCount: 5,
};

const state = {
  items: [], queue: [], filter: 'all', sort: 'name', query: '',
  folder: '', demo: false, settings: { ...DEFAULT_SETTINGS }, favs: new Set(),
  posCache: new Map(), covers: [], posters: new Map(), focusIdx: 0, albums: [], pAlbums: [], hotkeys: [], showPrivate: false,
  tab: 'viewers', view: 'carousel', sel: 0,
};

const grid = $('#grid');
const emptyEl = $('#empty');
const scanBar = $('#scan');
const scanTxt = $('#scanTxt');

/* ---------------------------------- helpers ---------------------------------- */
const extOf = (name) => (name.split('.').pop() || '').toLowerCase();
const baseOf = (name) => name.replace(/\.[^.]+$/, '');
const dirOf = (rel) => rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';

function fmtSize(b) {
  if (!b) return '—';
  if (b < 1024 * 1024) return Math.round(b / 1024) + ' ك.ب';
  if (b < 1024 * 1024 * 1024) return (b / (1024 * 1024)).toFixed(b < 10 * 1024 * 1024 ? 1 : 0) + ' ميجا';
  return (b / (1024 * 1024 * 1024)).toFixed(2) + ' جيجا';
}

function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove('show'), 2680);
}

function titleOf(name) {
  let t = baseOf(name).replace(/[._]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  // strip common release junk
  t = t.replace(/\b(1080p|720p|2168p|4k|bluray|brrip|webrip|web-dl|x268|x268|hevc|aac|hdr|dubbed|multi)\b/gi, '').replace(/\s{2,}/g, ' ').trim();
  return t || baseOf(name);
}

/* ---------------------------------- storage ---------------------------------- */
async function loadState() {
  const s = await kvGet('settings');
  if (s) Object.assign(state.settings, s);
  const favs = await kvGet('favs');
  if (Array.isArray(favs)) state.favs = new Set(favs);
  const alb = await kvGet('albums');
  if (Array.isArray(alb)) state.albums = alb.filter((a) => a && a.id && Array.isArray(a.items));
  const hk = await kvGet('hotkeys');
  if (Array.isArray(hk)) state.hotkeys = hk.filter((h) => h && h.key && h.kind);
  const keys = await kvKeys();
  for (const k of keys) {
    if (typeof k === 'string' && k.startsWith('pos:')) {
      const v = await kvGet(k);
      if (v) state.posCache.set(k.slice(4), v);
    }
  }
}
let saveT = 0;
function saveSettings() {
  clearTimeout(saveT);
  saveT = setTimeout(() => kvSet('settings', state.settings), 150);
}

/* ---------------------------------- theme ---------------------------------- */
function applyTheme() {
  const t = state.settings.theme;
  const dark = t === 'auto' ? !window.matchMedia('(prefers-color-scheme: light)').matches : t !== 'day';
  document.documentElement.dataset.theme = dark ? 'night' : 'day';
  $('#btnTheme').innerHTML = ICON[dark ? 'moon' : 'sun'];
  const meta = document.querySelector('meta[name=theme-color]');
  if (meta) meta.content = dark ? '#0b1220' : '#efeae0';
}

/* ---------------------------------- hotkeys ---------------------------------- */
const RESERVED = new Set(['V', 'ESCAPE', '*', 'MULTIPLY', '-', 'SUBTRACT', 'ARROWUP', 'ARROWDOWN', 'ARROWLEFT', 'ARROWRIGHT', 'ENTER', ' ', 'HOME', 'END', 'F', 'TAB', 'BACKSPACE']);

function normalizeKey(e) {
  const k = e.key;
  if (/^F([1-9]|1[0-2])$/i.test(k)) return k.toUpperCase();
  if (k && k.length === 1 && /[a-z0-9]/i.test(k)) return k.toUpperCase();
  return null;
}

function conflictOf(k) {
  if (RESERVED.has(k)) return `الزرار ${k} محجوز للبرنامج نفسه (V و Esc والنجمة والشَرطة والأسهم)`;
  const alb = allAlbums().find((a) => a.key === k);
  if (alb) return `الزرار ${k} مستخدم في ألبوم «${alb.name}» — غيّر حرف الألبوم الأول`;
  const h = state.hotkeys.find((x) => x.key === k);
  if (h) return `الزرار ${k} مربوط بالفعل بـ«${h.label}»`;
  return null;
}

function saveHotkeys() {
  kvSet('hotkeys', state.hotkeys);
  renderHotkeysList();
  render();
}

function bindHotkey(kind, id, label) {
  const m = $('#modal'), sheet = $('#modalSheet');
  sheet.innerHTML = `<h3>اربط زرار</h3>
    <p>دوس الزرار اللي عايزه يفتح «${esc(label)}» على طول. Esc للإلغاء.</p>
    <div id="keyShow" style="font-size:40px;font-weight:800;text-align:center;padding:14px 0;color:var(--gold)">…</div>`;
  m.hidden = false;
  const show = $('#keyShow');
  const onKey = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') { cleanup(); m.hidden = true; return; }
    const k = normalizeKey(e);
    if (!k) { show.textContent = 'الزرار ده مش مناسب'; return; }
    const bad = conflictOf(k);
    if (bad) {
      show.textContent = k;
      show.style.color = '#e08f7a';
      show.style.fontSize = '22px';
      show.textContent = bad;
      return;
    }
    state.hotkeys = state.hotkeys.filter((h) => h.key !== k);
    state.hotkeys.push({ key: k, kind, id, label });
    cleanup();
    m.hidden = true;
    saveHotkeys();
    toast(`الزرار ${k} بقى يفتح «${label}»`);
  };
  const cleanup = () => document.removeEventListener('keydown', onKey, true);
  document.addEventListener('keydown', onKey, true);
}

function playHotkey(k) {
  const h = state.hotkeys.find((x) => x.key === k);
  if (!h) return false;
  if (h.kind === 'item') {
    const item = state.items.find((i) => i.id === h.id);
    if (!item) { toast('الملف ده مش موجود في الفولدر الحالي'); return true; }
    const list = visibleItems();
    const idx = list.findIndex((i) => i.id === item.id);
    if (idx >= 0) openAt(list, idx);
    else openAt([item], 0);
    return true;
  }
  const list = visibleItems().filter((i) => (h.id === '' ? true : i.rel.startsWith(h.id + '/')));
  if (!list.length) { toast('مفيش ملفات في الفولدر ده'); return true; }
  openAt(list, 0);
  return true;
}

function foldersInLibrary() {
  const map = new Map();
  state.items.forEach((i) => {
    const d = dirOf(i.rel);
    map.set(d, (map.get(d) || 0) + 1);
  });
  return [...map.entries()].map(([id, n]) => ({ id, n })).sort((a, b) => b.n - a.n);
}

function pickFolderToBind() {
  const dirs = foldersInLibrary();
  const m = $('#modal'), sheet = $('#modalSheet');
  const rows = dirs.map((d) => `<button class="item" data-d="${esc(d.id)}" style="display:flex;width:100%;gap:10px;align-items:center;padding:10px;border:none;background:transparent;color:var(--txt);font-size:14px;border-radius:9px;cursor:pointer;text-align:start">
      <span style="flex:1">${d.id ? esc(d.id) : 'جذر الفولدر'}</span><span style="color:var(--dim);font-size:12px">${d.n} ملف</span></button>`).join('');
  sheet.innerHTML = `<h3>اربط زرار لفولدر</h3><p>اختار الفولدر، وبعدها دوس الزرار اللي يفتحه.</p>
    <div id="dirList" style="max-height:50vh;overflow:auto">${rows || '<p>مفيش فولدرات</p>'}</div>
    <div class="row"><button class="btn" id="dirCancel">إلغاء</button></div>`;
  m.hidden = false;
  $('#dirCancel').onclick = () => { m.hidden = true; };
  $$('#dirList [data-d]').forEach((b) => {
    b.onclick = () => {
      m.hidden = true;
      const id = b.dataset.d;
      bindHotkey('folder', id, id ? id : 'جذر الفولدر');
    };
  });
}

function pickItemToBind() {
  const m = $('#modal'), sheet = $('#modalSheet');
  const items = visibleItems();
  const rows = items.map((it) => `<button data-i="${esc(it.id)}" style="display:flex;width:100%;gap:10px;align-items:center;padding:9px;border:none;background:transparent;color:var(--txt);font-size:13.5px;border-radius:9px;cursor:pointer;text-align:start">
      <span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(it.title)}</span>
      <span style="color:var(--dim);font-size:11px">${esc((it.ext || '').toUpperCase())}</span></button>`).join('');
  sheet.innerHTML = `<h3>اربط زرار لفيلم</h3><p>اختار الفيلم، وبعدها دوس الزرار اللي يفتحه.</p>
    <div style="max-height:68vh;overflow:auto">${rows || '<p>مفيش ملفات</p>'}</div>
    <div class="row"><button class="btn" id="itCancel">إلغاء</button></div>`;
  m.hidden = false;
  $('#itCancel').onclick = () => { m.hidden = true; };
  sheet.querySelectorAll('[data-i]').forEach((b) => {
    b.onclick = () => {
      const it = state.items.find((x) => x.id === b.dataset.i);
      m.hidden = true;
      if (it) bindHotkey('item', it.id, it.title);
    };
  });
}

function renderHotkeysList() {
  const el = $('#hkList');
  if (!el) return;
  el.innerHTML = '';
  if (!state.hotkeys.length) {
    el.innerHTML = '<p class="hint">مفيش مفاتيح سريعة. من كارت الفيلم: زر ＋ ثم «اربط زرار»، أو اربط فولدر كامل من هنا.</p>';
    return;
  }
  state.hotkeys.slice().sort((a, b) => a.key.localeCompare(b.key)).forEach((h) => {
    const row = document.createElement('div');
    row.className = 'albrow';
    const k = document.createElement('span');
    k.textContent = h.key;
    k.style.cssText = 'min-width:34px;text-align:center;border:1px solid var(--line);border-radius:7px;padding:4px 8px;font-weight:800;color:var(--gold)';
    const lab = document.createElement('span');
    lab.style.cssText = 'flex:1;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
    lab.textContent = (h.kind === 'folder' ? '📁 ' : '🎬 ') + h.label;
    const pv = document.createElement('button');
    pv.textContent = a.private ? '★ خاص' : '☆ عام';
    pv.title = 'ألبوم خاص يبان بس لما تدوس النجمة *';
    pv.style.color = a.private ? 'var(--gold)' : '';
    pv.onclick = () => {
      a.private = !a.private;
      if (a.private) state.showPrivate = true;
      saveAlbums(); render();
      toast(a.private ? 'الألبوم بقى خاص — بيتحفظ عادي لكن مايظهرش غير بالنجمة *' : 'الألبوم بقى ظاهر في القايمة');
    };
    const del = document.createElement('button');
    del.textContent = 'حذف';
    del.onclick = () => { state.hotkeys = state.hotkeys.filter((x) => x !== h); saveHotkeys(); toast('اتشال المفتاح'); };
    row.append(k, lab, del);
    el.appendChild(row);
  });
}

/* ---------------------------------- albums ---------------------------------- */
const ALBUM_KEYS = 'ABCDEGHIJKLMNOPQRSTUWXYZ'.split('');
const albumState = { el: null };

function freeKey() {
  const used = new Set(state.albums.map((a) => a.key));
  used.add('F'); used.add('V');
  return ALBUM_KEYS.find((k) => !used.has(k)) || '';
}

function allAlbums() { return state.albums.concat(state.pAlbums); }

function privateIds() {
  const set = new Set();
  allAlbums().filter((a) => a.private).forEach((a) => a.items.forEach((id) => set.add(id)));
  return set;
}

function saveAlbums() {
  kvSet('albums', allAlbums());
  renderChips();
  renderAlbumsList();
}

function renderChips() {
  const el = $('#chips');
  if (!el) return;
  const rows = [
    { f: 'all', label: 'الكل' },
    { f: 'fav', label: 'المفضلة', key: '★' },
    { f: 'new', label: 'لسه ما اتفرجتش' },
    { f: 'cont', label: 'مكمّل' },
    ...allAlbums().filter((a) => !a.private || state.showPrivate).map((a) => ({ f: 'album:' + a.id, label: (a.private ? '★ ' : '') + a.name, key: a.key })),
  ];
  el.innerHTML = rows.map((x) => `<button class="chip${state.filter === x.f ? ' on' : ''}" data-f="${esc(x.f)}">${esc(x.label)}${x.key ? `<span class="key">${esc(x.key)}</span>` : ''}</button>`).join('')
    + '<button class="chip add" id="chipAddAlbum">＋ ألبوم</button>';
  const add = $('#chipAddAlbum');
  if (add) add.onclick = () => newAlbum(false);
}

function openAlbumSwitcher(anchor) {
  closeAlbumMenu();
  const m = document.createElement('div');
  m.className = 'albmenu';
  const h = document.createElement('h4');
  h.textContent = 'الألبومات — ★';
  m.appendChild(h);
  const mk = (label, key, on, fn) => {
    const b = document.createElement('button');
    b.className = 'item';
    b.innerHTML = `<span class="ck">${on ? '✓' : ''}</span><span>${esc(label)}</span><span class="k">${esc(key)}</span>`;
    b.onclick = () => { closeAlbumMenu(); fn(); };
    m.appendChild(b);
  };
  mk('المفضلة', '★', state.filter === 'fav', () => setFilter('fav'));
  allAlbums().filter((a) => !a.private || state.showPrivate).forEach((a) => mk((a.private ? '★ ' : '') + a.name, a.key || '—', state.filter === 'album:' + a.id, () => setFilter('album:' + a.id)));
  mk('كل الملفات', '', state.filter === 'all', () => setFilter('all'));
  const add = document.createElement('button');
  add.className = 'item';
  add.innerHTML = '<span class="ck">＋</span><span>ألبوم جديد…</span>';
  add.onclick = () => { closeAlbumMenu(); newAlbum(); };
  m.appendChild(add);
  const bind = document.createElement('button');
  bind.className = 'item';
  bind.innerHTML = '<span class="ck">⌨</span><span>اربط زرار يفتح الفيلم ده…</span>';
  bind.onclick = () => { closeAlbumMenu(); bindHotkey('item', item.id, item.title); };
  m.appendChild(bind);
  document.body.appendChild(m);
  const w = m.offsetWidth, hh = m.offsetHeight;
  m.style.left = Math.round((window.innerWidth - w) / 2) + 'px';
  m.style.top = Math.round(Math.max(80, (window.innerHeight - hh) / 2 - 68)) + 'px';
  albumState.el = m;
  setTimeout(() => document.addEventListener('pointerdown', albumOutside), 10);
}

function revealPrivate(on) {
  if (state.showPrivate === on) {
    if (!on) closeAlbumMenu();
    return;
  }
  state.showPrivate = on;
  const hidden = state.albums.filter((a) => a.private);
  if (on && !hidden.length) { toast('مفيش ألبومات خاصة'); return; }
  renderChips();
  render();
  if (on) toast(`الألبومات الخاصة ظاهرة (${hidden.length}) — اضغط - تقفلها`);
  else if (state.filter.startsWith('album:')) {
    const cur = state.albums.find((a) => 'album:' + a.id === state.filter);
    if (cur && cur.private) setFilter('all');
  }
}

function setFilter(f) {
  state.filter = f;
  if (f.startsWith('album:') || f === 'fav') state.tab = 'doors';
  if (state.view !== 'carousel' && (f.startsWith('album:') || f === 'fav')) state.view = 'carousel';
  renderChips();
  render();
}

function newAlbum(isPrivate) {
  askText({ title: isPrivate ? 'ألبوم خاص جديد' : 'ألبوم جديد', value: isPrivate ? 'خاص' : '', placeholder: 'اسم الألبوم', ok: 'إنشاء' }, (name) => {
    if (!name) return;
    const key = freeKey();
    const alb = { id: 'alb-' + Date.now().toString(36), name, key, items: [], private: !!isPrivate };
    state.albums.push(alb);
    if (isPrivate) state.showPrivate = true;
    state.filter = 'album:' + alb.id;
    saveAlbums();
    render();
    toast(`عملت ألبوم «${name}»${key ? ' — حرفه ' + key : ''}${isPrivate ? ' (خاص، بيتشال أول ما تقفل)' : ''}`);
  });
}

function openAlbumMenu(item, anchor) {
  closeAlbumMenu();
  const m = document.createElement('div');
  m.className = 'albmenu';
  const h = document.createElement('h4');
  h.textContent = `ضيف «${item.title}» لألبوم`;
  m.appendChild(h);
  if (!state.albums.length) {
    const p = document.createElement('div');
    p.className = 'item';
    p.textContent = 'مفيش ألبومات لسه — اعمل واحد';
    m.appendChild(p);
  }
  allAlbums().forEach((a) => {
    const b = document.createElement('button');
    b.className = 'item';
    const on = a.items.includes(item.id);
    b.innerHTML = `<span class="ck">${on ? '✓' : ''}</span><span>${esc(a.name)}</span><span class="k">${esc(a.key || '')}</span>`;
    b.onclick = () => { toggleInAlbum(a, item); closeAlbumMenu(); };
    m.appendChild(b);
  });
  const add = document.createElement('button');
  add.className = 'item';
  add.innerHTML = '<span class="ck">＋</span><span>ألبوم جديد…</span>';
  add.onclick = () => { closeAlbumMenu(); newAlbum(); };
  m.appendChild(add);
  const bind = document.createElement('button');
  bind.className = 'item';
  bind.innerHTML = '<span class="ck">⌨</span><span>اربط زرار يفتح الفيلم ده…</span>';
  bind.onclick = () => { closeAlbumMenu(); bindHotkey('item', item.id, item.title); };
  m.appendChild(bind);
  document.body.appendChild(m);
  const r = anchor.getBoundingClientRect();
  m.style.left = Math.max(10, Math.min(window.innerWidth - m.offsetWidth - 10, r.left - m.offsetWidth / 2 + r.width / 2)) + 'px';
  m.style.top = Math.min(window.innerHeight - m.offsetHeight - 10, r.bottom + 8) + 'px';
  albumState.el = m;
  setTimeout(() => document.addEventListener('pointerdown', albumOutside), 10);
}

function albumOutside(ev) {
  if (albumState.el && !albumState.el.contains(ev.target)) closeAlbumMenu();
}

function closeAlbumMenu() {
  if (albumState.el) { albumState.el.remove(); albumState.el = null; }
  document.removeEventListener('pointerdown', albumOutside);
}

function toggleInAlbum(album, item) {
  const i = album.items.indexOf(item.id);
  if (i >= 0) album.items.splice(i, 1);
  else album.items.push(item.id);
  saveAlbums();
  render();
  toast(i >= 0 ? `شلته من «${album.name}»` : `ضفته في «${album.name}»`);
}

function renderAlbumsList() {
  const el = $('#albList');
  if (!el) return;
  el.innerHTML = '';
  const list = allAlbums();
  if (!list.length) {
    el.innerHTML = '<p class="hint">مفيش ألبومات. اعمل واحد وحدد له حرف يفتحه.</p>';
    return;
  }
  list.forEach((a) => {
    const row = document.createElement('div');
    row.className = 'albrow';
    const name = document.createElement('input');
    name.type = 'text'; name.value = a.name; name.title = 'اسم الألبوم';
    name.onchange = () => { a.name = name.value.trim() || a.name; saveAlbums(); render(); };
    const sel = document.createElement('select');
    ['', ...ALBUM_KEYS].forEach((k) => {
      const o = document.createElement('option');
      o.value = k; o.textContent = k || '—';
      if (k === a.key) o.selected = true;
      sel.appendChild(o);
    });
    sel.onchange = () => {
      const dup = state.albums.find((x) => x.id !== a.id && x.key === sel.value && sel.value);
      if (dup) { toast(`الحرف ${sel.value} مستخدم في «${dup.name}»`); sel.value = a.key; return; }
      a.key = sel.value;
      saveAlbums();
    };
    const pv = document.createElement('button');
    pv.textContent = a.private ? '★ خاص' : '☆ عام';
    pv.title = 'ألبوم خاص يبان بس لما تدوس النجمة *';
    pv.style.color = a.private ? 'var(--gold)' : '';
    pv.onclick = () => {
      a.private = !a.private;
      if (a.private) state.showPrivate = true;
      saveAlbums(); render();
      toast(a.private ? 'الألبوم بقى خاص — بيتحفظ عادي لكن مايظهرش غير بالنجمة *' : 'الألبوم بقى ظاهر في القايمة');
    };
    const del = document.createElement('button');
    del.textContent = 'حذف';
    del.onclick = () => confirmBox('حذف ألبوم', `تحذف «${a.name}»؟ الملفات نفسها مش هتتأثر.`, 'احذف', () => {
      state.albums = state.albums.filter((x) => x.id !== a.id);
      state.pAlbums = state.pAlbums.filter((x) => x.id !== a.id);
      if (state.filter === 'album:' + a.id) state.filter = 'all';
      saveAlbums();
      render();
      toast('اتحذف الألبوم');
    });
    row.append(name, sel, pv, del);
    el.appendChild(row);
  });
}

/* ---------------------------------- modal helpers ---------------------------------- */
function askText({ title, value = '', placeholder = '', ok = 'حفظ' }, cb) {
  const m = $('#modal'), sheet = $('#modalSheet');
  sheet.innerHTML = `<h3>${esc(title)}</h3>
    <input type="text" id="askInput" value="${esc(value)}" placeholder="${esc(placeholder)}">
    <div class="row"><button class="btn" id="askCancel">إلغاء</button><button class="btn primary" id="askOk">${esc(ok)}</button></div>`;
  m.hidden = false;
  const inp = $('#askInput');
  inp.focus(); inp.select();
  const close = () => { m.hidden = true; };
  $('#askCancel').onclick = close;
  $('#askOk').onclick = () => { const v = inp.value.trim(); close(); cb(v); };
  inp.onkeydown = (e) => {
    if (e.key === 'Enter') { const v = inp.value.trim(); close(); cb(v); }
    if (e.key === 'Escape') close();
  };
}

const KEYS_WALL = [
  ['0', 'افتح ملف أو مجلد (في أي وضع)'],
  ['← →', 'تنقّل بين الأغلفة'],
  ['Enter أو Space', 'تشغيل الغلاف اللي في النص'],
  ['عجلة الماوس', 'الغلاف اللي بعده أو اللي قبله'],
  ['C', 'الأغلفة تظهر وتختفي'],
  ['V', 'يكمّل آخر فيلم شغّلته'],
  ['*', 'الألبوم الخاص يظهر'],
  ['-', 'الألبوم الخاص يختفي'],
  ['؟', 'قائمة الاختصارات دي'],
];
const KEYS_PLAYER = [
  ['0', 'افتح ملف أو مجلد'],
  ['Space أو K', 'تشغيل أو إيقاف'],
  ['← →', 'قدّم أو رجّع ٥ ثواني (مع Shift: ٣٠)'],
  ['↑ ↓', 'الصوت يعلى أو يوطى'],
  ['M', 'الصوت يتكتم ويرجع'],
  ['F', 'ملء الشاشة'],
  ['N / P', 'الملف اللي بعده / اللي قبله'],
  ['Page Down / Page Up', 'الملف اللي بعده / اللي قبله'],
  ['S', 'الترجمة تظهر وتختفي'],
  ['V', 'شريط المشغّل يختفي ويظهر'],
  ['G', 'المكتبة فوق الفيلم (شبكة الأغلفة)'],
  ['R / Shift+R', 'الصورة تلفّ ٩٠° يمين أو شمال'],
  ['H', 'مرايا: الصورة تنقلب أفقي'],
  ['Shift+0', 'الصورة ترجع طبيعية'],
  ['Esc', 'إغلاق اللي مفتوح'],
];

function showKeys() {
  const m = $('#modal'), sheet = $('#modalSheet');
  const rows = (arr) => arr.map(([k, d]) => `<tr><td><kbd>${esc(k)}</kbd></td><td>${esc(d)}</td></tr>`).join('');
  sheet.innerHTML = `<h3>الاختصارات</h3>
    <div class="keyshelp">
      <h4>في المكتبة</h4><table>${rows(KEYS_WALL)}</table>
      <h4>في المشغّل</h4><table>${rows(KEYS_PLAYER)}</table>
    </div>
    <div class="row"><button class="btn primary" id="kkClose">تمام</button></div>`;
  m.hidden = false;
  $('#kkClose').onclick = () => { m.hidden = true; };
}

function confirmBox(title, text, ok, cb) {
  const m = $('#modal'), sheet = $('#modalSheet');
  sheet.innerHTML = `<h3>${esc(title)}</h3><p>${esc(text)}</p>
    <div class="row"><button class="btn" id="cfNo">إلغاء</button><button class="btn primary" id="cfYes">${esc(ok)}</button></div>`;
  m.hidden = false;
  $('#cfNo').onclick = () => { m.hidden = true; };
  $('#cfYes').onclick = () => { m.hidden = true; cb(); };
}

/* ---------------------------------- positions / favourites ---------------------------------- */
const positions = {
  async get(id) { if (state.hiddenMode) return null; return state.posCache.get(id) || null; },
  async set(id, t, d, done) {
    if (state.hiddenMode) return;
    const rec = { t, d, done: !!done, at: Date.now() };
    state.posCache.set(id, rec);
    await kvSet('pos:' + id, rec);
    const card = grid.querySelector(`.card[data-id="${cssq(id)}"] .prog i`);
    if (card) card.style.width = (d ? Math.min(100, (t / d) * 100) : 0) + '%';
  },
};
const transforms = {
  async get(id) {
    const rec = await kvGet('tr:' + id);
    return rec || null;
  },
  async set(id, rec) { await kvSet('tr:' + id, rec); },
};
const favourites = {
  has: (id) => state.favs.has(id),
  toggle: (id) => {
    if (state.favs.has(id)) state.favs.delete(id); else state.favs.add(id);
    kvSet('favs', [...state.favs]);
    render();
  },
};
const cssq = (s) => String(s).replace(/["\\]/g, '\\$&');

/* ---------------------------------- scanning ---------------------------------- */
async function* walk(dir, path = '', depth = 0) {
  for await (const [name, h] of dir.entries()) {
    if (name.startsWith('.') || name === 'System Volume Information') continue;
    const rel = path ? path + '/' + name : name;
    if (h.kind === 'file') yield { name, rel, handle: h };
    else if (h.kind === 'directory' && depth < 4) yield* walk(h, rel, depth + 1);
  }
}

async function scanFolder(dir) {
  scanBar.hidden = false;
  scanTxt.textContent = 'بقرأ الفولدر…';
  state.covers.forEach((u) => URL.revokeObjectURL(u));
  state.covers = [];
  const files = [];
  try {
    for await (const f of walk(dir)) {
      files.push(f);
      if (files.length % 68 === 0) scanTxt.textContent = `بقرأ الفولدر… ${files.length} ملف`;
    }
  } catch (e) {
    toast('مش قادر أقرأ الفولدر');
  }
  const vids = files.filter((f) => VIDEO_EXT.has(extOf(f.name)));
  const subs = files.filter((f) => SUB_EXT.has(extOf(f.name)));
  const imgs = files.filter((f) => IMG_EXT.has(extOf(f.name)));

  const items = vids.map((f) => {
    const d = dirOf(f.rel), b = baseOf(f.name).toLowerCase();
    const cover = imgs.find((i) => dirOf(i.rel) === d && baseOf(i.name).toLowerCase() === b);
    const mySubs = subs.filter((s) => {
      const sb = baseOf(s.name).toLowerCase();
      return dirOf(s.rel) === d && (sb === b || sb.startsWith(b + '.') || sb.startsWith(b + '-'));
    }).map((s) => ({
      label: baseOf(s.name).toLowerCase() === b ? 'عربي' : baseOf(s.name).slice(b.length + 1),
      getFile: () => s.handle.getFile(),
      name: s.name,
    }));
    const item = {
      id: f.rel, rel: f.rel, name: f.name, title: titleOf(f.name), ext: extOf(f.name),
      size: null, mtime: 0, subs: mySubs, coverUrl: null,
      getFile: () => f.handle.getFile(),
    };
    if (cover) item.coverHandle = cover.handle;
    return item;
  });

  // resolve sizes + covers
  for (const it of items) {
    try {
      const file = await it.getFile();
      it.size = file.size; it.mtime = file.lastModified;
    } catch (e) { /* skip */ }
    if (it.coverHandle) {
      try {
        const cf = await it.coverHandle.getFile();
        it.coverUrl = URL.createObjectURL(cf);
        state.covers.push(it.coverUrl);
      } catch (e) { it.coverUrl = null; }
    }
  }

  state.items = items;
  state.folder = dir.name;
  state.demo = false;
  scanBar.hidden = true;
  render();
  await kvSet('library', { folder: dir.name, at: Date.now(), items: items.map((i) => ({ id: i.id, name: i.name, rel: i.rel, ext: i.ext, size: i.size, mtime: i.mtime })) });
  queuePosters();
  toast(`لقيت ${items.length} فيلم في «${dir.name}»`);
}

/* ---------------------------------- demo ---------------------------------- */
async function loadDemo() {
  scanBar.hidden = false;
  scanTxt.textContent = 'بحمّل النسخة التجريبية…';
  try {
    const res = await fetch('demo/index.json?v=' + VERSION);
    const data = await res.json();
    const items = [];
    for (const c of data.clips) {
      const url = 'demo/' + c.file + '?v=' + VERSION;
      const size = 0;
      const item = {
        id: 'demo/' + c.file, rel: 'demo/' + c.file, name: c.name, title: baseOf(c.name), ext: 'mp4',
        size, mtime: 0, demo: true, coverUrl: c.cover ? 'demo/' + c.cover + '?v=' + VERSION : null,
        getFile: async () => new File([await (await fetch(url)).blob()], c.name, { type: 'video/mp4' }),
        subs: c.sub ? [{
          label: 'عربي', name: c.sub,
          getFile: async () => new File([await (await fetch('demo/' + c.sub + '?v=' + VERSION)).text()], c.sub, { type: 'text/plain' }),
        }] : [],
      };
      items.push(item);
    }
    state.items = items;
    state.folder = 'النسخة التجريبية';
    state.demo = true;
    scanBar.hidden = true;
    render();
    queuePosters();
    toast('دي نسخة تجريبية فيها ٦ مقاطع قصيرة');
  } catch (e) {
    scanBar.hidden = true;
    toast('مش قادر أحمّل النسخة التجريبية');
  }
}

/* ---------------------------------- posters ---------------------------------- */
const posterQueue = [];
let posterBusy = 0;

function queuePosters() {
  posterQueue.length = 0;
  state.items.forEach((it) => {
    if (state.posters.has(it.id) && it.duration) return;
    posterQueue.push(it);
  });
  pumpPosters();
}

function pumpPosters() {
  while (posterBusy < 2 && posterQueue.length) {
    const it = posterQueue.shift();
    posterBusy++;
    probe(it).finally(() => { posterBusy--; pumpPosters(); });
  }
}

async function probe(item) {
  const cacheKey = 'meta4:' + item.id;
  const cached = await kvGet(cacheKey);
  const stamp = (item.size || 0) + ':' + (item.mtime || 0);
  if (cached && cached.stamp === stamp) {
    item.duration = cached.duration; item.width = cached.width; item.height = cached.height;
    item.supported = cached.supported;
    if (!item.size && cached.size) item.size = cached.size;
    if (cached.poster) state.posters.set(item.id, cached.poster);
    paintCard(item);
    return;
  }
  const out = { stamp, duration: 0, width: 0, height: 0, supported: true, poster: null, size: 0 };
  let url = null;
  try {
    const file = await Promise.race([
      item.getFile(),
      new Promise((_, rej) => setTimeout(() => rej(new Error('file timeout')), 30000)),
    ]);
    if (!item.size) item.size = file.size;
    out.size = file.size;
    url = URL.createObjectURL(file);
    const v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.preload = 'metadata'; v.src = url;
    await once(v, 'loadedmetadata', 20000);
    if (!isFinite(v.duration) || !v.duration) {
      await new Promise((res) => {
        const t = setTimeout(res, 3500);
        v.addEventListener('durationchange', () => {
          if (isFinite(v.duration) && v.duration > 0) { clearTimeout(t); res(); }
        });
      });
    }
    out.duration = isFinite(v.duration) ? v.duration : 0;
    out.width = v.videoWidth; out.height = v.videoHeight;
    try {
      if (item.coverUrl) throw new Error('cover');
      v.currentTime = Math.min(Math.max((out.duration || 10) * 0.22, 1), 45);
      await once(v, 'seeked', 12000);
      if (!out.duration && isFinite(v.duration)) out.duration = v.duration;
      const c = document.createElement('canvas');
      const W = 480, H = 720;
      c.width = W; c.height = H;
      const g = c.getContext('2d');
      const vw = v.videoWidth || 1280, vh = v.videoHeight || 720;
      const sc = Math.max(W / vw, H / vh);
      g.fillStyle = '#070a11';
      g.fillRect(0, 0, W, H);
      g.save();
      try { g.filter = 'blur(30px) brightness(0.42) saturate(1.2)'; } catch (e) {}
      g.drawImage(v, (W - vw * sc) / 2, (H - vh * sc) / 2, vw * sc, vh * sc);
      g.restore();
      const fh = Math.round(W * vh / vw);
      const fy = Math.round((H - fh) * 0.34);
      g.drawImage(v, 0, fy, W, fh);
      const below = H - (fy + fh);
      const grad = g.createLinearGradient(0, fy + fh, 0, H);
      grad.addColorStop(0, 'rgba(7,10,17,.86)');
      grad.addColorStop(1, 'rgba(7,10,17,.99)');
      g.fillStyle = grad;
      g.fillRect(0, fy + fh, W, below);
      const grd = g.createLinearGradient(0, fy + fh - 40, 0, H);
      grd.addColorStop(0, 'rgba(7,10,17,0)');
      grd.addColorStop(.45, 'rgba(7,10,17,.82)');
      grd.addColorStop(1, 'rgba(7,10,17,.97)');
      g.fillStyle = grd;
      g.fillRect(0, fy + fh - 40, W, H - fy - fh + 40);
      const top = g.createLinearGradient(0, 0, 0, fy + 30);
      top.addColorStop(0, 'rgba(7,10,17,.68)');
      top.addColorStop(1, 'rgba(7,10,17,0)');
      g.fillStyle = top;
      g.fillRect(0, 0, W, fy + 30);
      g.fillStyle = 'rgba(226,188,102,.85)';
      g.fillRect(Math.round(W * 0.08), fy + fh + 26, 68, 4);
      out.poster = c.toDataURL('image/jpeg', 0.78);
      state.posters.set(item.id, out.poster);
    } catch (e) { /* no frame */ }
  } catch (e) {
    out.supported = false;
  } finally {
    if (url) URL.revokeObjectURL(url);
  }
  item.duration = out.duration; item.width = out.width; item.height = out.height; item.supported = out.supported;
  kvSet(cacheKey, out);
  paintCard(item);
}

function once(el, ev, ms) {
  return new Promise((res, rej) => {
    const t = setTimeout(() => { cleanup(); rej(new Error('timeout')); }, ms || 10000);
    const ok = () => { cleanup(); res(); };
    const bad = () => { cleanup(); rej(new Error('error')); };
    const cleanup = () => { clearTimeout(t); el.removeEventListener(ev, ok); el.removeEventListener('error', bad); };
    el.addEventListener(ev, ok, { once: true });
    el.addEventListener('error', bad, { once: true });
  });
}

function paintCard(item) {
  if (state.view === 'carousel' && state.queue.length) renderCarousel(state.queue);
  const el = grid.querySelector(`.card[data-id="${cssq(item.id)}"]`);
  if (!el) return;
  const ph = el.querySelector('.ph');
  const img = el.querySelector('img');
  const url = item.coverUrl || state.posters.get(item.id);
  if (url && !img) {
    const i = document.createElement('img');
    i.alt = ''; i.loading = 'lazy'; i.src = url;
    i.onload = () => ph && ph.remove();
    el.querySelector('.poster').prepend(i);
  }
  const p = el.querySelector('.meta p');
  if (p) p.innerHTML = infoLine(item);
  if (state.view === 'carousel' && state.queue.length) renderCarousel(state.queue);
  if (item.supported === false) {
    el.classList.add('unsupported');
    const b = el.querySelector('.badge');
    if (b) b.textContent = (item.ext || '').toUpperCase() + ' ✕';
  }
}

/* ---------------------------------- rendering ---------------------------------- */
function visibleItems() {
  let list = state.items.slice();
  if (!state.filter.startsWith('album:') || !state.showPrivate) {
    const pv = privateIds();
    if (pv.size) list = list.filter((i) => !pv.has(i.id) || (state.showPrivate && pv.has(i.id) && state.filter.startsWith('album:')));
  }
  if (state.filter === 'fav') list = list.filter((i) => state.favs.has(i.id));
  if (state.filter === 'new') list = list.filter((i) => { const p = state.posCache.get(i.id); return !p || (!p.done && p.t < 5); });
  if (state.filter === 'cont') list = list.filter((i) => { const p = state.posCache.get(i.id); return p && !p.done && p.t > 5; });
  if (state.filter.startsWith('album:')) {
    const alb = allAlbums().find((a) => a.id === state.filter.slice(6));
    const ids = new Set(alb ? alb.items : []);
    list = list.filter((i) => ids.has(i.id));
  }
  if (state.query) {
    const q = state.query.trim().toLowerCase();
    list = list.filter((i) => i.title.toLowerCase().includes(q) || i.name.toLowerCase().includes(q));
  }
  const by = {
    name: (a, b) => a.title.localeCompare(b.title, 'ar'),
    recent: (a, b) => (b.mtime || 0) - (a.mtime || 0),
    duration: (a, b) => (b.duration || 0) - (a.duration || 0),
    size: (a, b) => (b.size || 0) - (a.size || 0),
    watched: (a, b) => {
      const pa = state.posCache.get(a.id), pb = state.posCache.get(b.id);
      return (pb && pb.at || 0) - (pa && pa.at || 0);
    },
  }[state.sort] || by_name;
  return list.sort(by);
}
function by_name(a, b) { return a.title.localeCompare(b.title, 'ar'); }

function infoLine(item) {
  const list = state.queue.length ? state.queue : visibleItems();
  const i = list.findIndex((x) => x.id === item.id);
  const bits = [item.ext ? item.ext.toUpperCase() : 'MP4'];
  bits.push(item.duration ? fmtTime(item.duration) : '—');
  if (item.size) bits.push(fmtSize(item.size));
  if (i >= 0) bits.push(`${i + 1} من ${list.length}`);
  return bits.map((b) => `<span>${esc(b)}</span>`).join('<span>·</span>');
}

function render() {
  renderTabs();
  const list = visibleItems();
  state.queue = list;
  const has = list.length > 0;
  emptyEl.hidden = has;
  grid.innerHTML = '';
  $('#listview').innerHTML = '';
  $('#cStage').innerHTML = '';
  $('#carousel').hidden = !has || state.view !== 'carousel';
  $('#cinfo').hidden = !has || state.view !== 'carousel';
  grid.style.display = has && state.view === 'grid' ? '' : 'none';
  $('#listview').hidden = !has || state.view !== 'list';
  if (!has) {
    emptyEl.querySelector('h2').textContent = state.items.length ? 'مفيش حاجة بالفلتر ده' : 'المكتبة فاضية';
    $('#count').textContent = state.items.length ? `${state.items.length} ملف` : '';
    return;
  }
  if (state.view === 'grid') renderGrid(list);
  else if (state.view === 'list') renderList(list);
  else renderCarousel(list);
  const cont = list.filter((i) => { const p = state.posCache.get(i.id); return p && !p.done && p.t > 5; }).length;
  $('#count').textContent = `${list.length} ملف${cont ? ' · ' + cont + ' مكمّل' : ''}`;
  $('#libInfo').textContent = state.folder ? `«${state.folder}»` : '';
}

function renderTabs() {
  $$('#tabs .tab').forEach((b) => b.classList.toggle('on', b.dataset.tab === state.tab));
  const ns = $('#navSel');
  if (ns) {
    const known = !!ns.querySelector(`option[value="${state.tab}"]`);
    if (known && ns.value !== state.tab) ns.value = state.tab;
    if (!known) ns.value = 'viewers';
  }
  const chips = $('#chips');
  if (chips) chips.style.display = state.tab === 'doors' ? '' : 'none';
}

function renderGrid(list) {
  const frag = document.createDocumentFragment();
  list.forEach((item, i) => frag.appendChild(cardEl(item, list, i)));
  grid.appendChild(frag);
}

function renderCarousel(list) {
  if (state.sel > list.length - 1) state.sel = list.length - 1;
  if (state.sel < 0) state.sel = 0;
  const stage = $('#cStage');
  stage.innerHTML = '';
  const n = list.length;
  const want = Math.max(3, Number(state.settings.carouselCount) || 5);
  const k = Math.floor(want / 2);
  const wrap = (i) => ((i % n) + n) % n;
  const offsets = [];
  for (let o = -k; o <= k; o++) {
    if (Math.abs(o) > 0 && n <= Math.abs(o)) continue;
    offsets.push(o);
  }
  offsets.forEach((o) => {
    const i = wrap(state.sel + o);
    const it = list[i];
    const d = document.createElement('div');
    d.className = 'cslide' + (o === 0 ? ' cur' : Math.abs(o) === 1 ? ' d1' : ' d2');
    d.dataset.i = String(i);
    const url = it.coverUrl || state.posters.get(it.id);
    if (url) {
      const img = document.createElement('img');
      img.src = url; img.alt = '';
      d.appendChild(img);
    }
    const b = document.createElement('span');
    b.className = 'cbadge';
    b.textContent = (it.ext || '').toUpperCase();
    d.appendChild(b);
    const ct = document.createElement('span');
    ct.className = 'ctitle';
    ct.textContent = it.title;
    d.appendChild(ct);
    const hkRec = state.settings.keyBadges ? state.hotkeys.find((h) => h.kind === 'item' && h.id === it.id) : null;
    if (hkRec) {
      const kk = document.createElement('span');
      kk.className = 'ckey';
      kk.textContent = hkRec.key;
      d.appendChild(kk);
    }
    if (o === 0) {
      const bind = document.createElement('button');
      bind.className = 'cbind';
      bind.title = 'اربط زرار للفيلم ده';
      bind.textContent = '⌨';
      bind.onclick = (ev) => { ev.stopPropagation(); bindHotkey('item', it.id, it.title); };
      d.appendChild(bind);
    }
    d.onclick = () => {
      if (o === 0) openAt(list, state.sel);
      else { state.sel = i; render(); }
    };
    stage.appendChild(d);
  });
  const it = list[state.sel];
  $('#cTitle').textContent = it.title;
  $('#cFile').textContent = it.name;
  $('#cLine').innerHTML = carLine(it, list);
  $('#cPrev').disabled = n < 2;
  $('#cNext').disabled = n < 2;
}

function carLine(it, list) {
  const pos = list.findIndex((x) => x.id === it.id) + 1;
  return [
    `<b>${pos} / ${list.length}</b>`,
    it.size ? fmtSize(it.size) : '—',
    it.duration ? fmtTime(it.duration) : '—',
    (it.ext || '').toUpperCase(),
  ].join(' · ');
}

function renderList(list) {
  const lv = $('#listview');
  list.forEach((it, i) => {
    const r = document.createElement('div');
    r.className = 'lrow';
    const url = it.coverUrl || state.posters.get(it.id);
    const hk = state.settings.keyBadges ? state.hotkeys.find((h) => h.kind === 'item' && h.id === it.id) : null;
    const img = url ? `<img class="lp" src="${url}" alt="">` : '<span class="lp"></span>';
    r.innerHTML = `${img}<span class="ln">${esc(it.title)}</span><span class="lm">${esc((it.ext || '').toUpperCase())}</span><span class="lm">${it.duration ? fmtTime(it.duration) : '—'}</span><span class="lm">${it.size ? fmtSize(it.size) : '—'}</span><span class="lk">${hk ? esc(hk.key) : ''}</span>`;
    r.onclick = () => openAt(list, i);
    lv.appendChild(r);
  });
}

function applyCovers() {
  document.body.classList.toggle('nocovers', !state.settings.showCovers);
  const cb = $('#setCovers');
  if (cb) cb.checked = !!state.settings.showCovers;
}
function toggleCovers() {
  state.settings.showCovers = !state.settings.showCovers;
  saveSettings();
  applyCovers();
  toast(state.settings.showCovers ? 'الأغلفة ظهرت' : 'الأغلفة اتخفت');
}

function setTab(t) {
  state.tab = t;
  if (t === 'viewers') { state.filter = 'all'; state.view = state.settings.view || 'carousel'; }
  else if (t === 'doors') { state.view = 'carousel'; if (!state.filter.startsWith('album:') && state.filter !== 'fav') state.filter = 'all'; }
  else if (t === 'fav') { state.filter = 'fav'; state.view = 'carousel'; }
  else if (t === 'covers') { state.view = 'grid'; state.filter = 'all'; }
  else if (t === 'files') { state.view = 'list'; state.filter = 'all'; }
  else if (t === 'queue') { state.view = 'list'; }
  render();
}

function cardEl(item, list, i) {
  const el = document.createElement('article');
  el.className = 'card';
  el.tabIndex = -1;
  el.dataset.id = item.id;
  el.dataset.idx = String(i);
  const pos = state.posCache.get(item.id);
  const pct = pos && pos.d ? Math.min(100, (pos.t / pos.d) * 100) : 0;
  const fav = state.favs.has(item.id);
  const inAlbums = allAlbums().some((a) => a.items.includes(item.id));
  const hkRec = state.settings.keyBadges ? state.hotkeys.find((h) => h.kind === 'item' && h.id === item.id) : null;
  const hk = hkRec ? hkRec.key : '';
  el.innerHTML = `
    <div class="poster">
      <div class="ph"></div>
      <span class="badge">${esc((item.ext || '').toUpperCase())}</span>
      <button class="fav${fav ? ' on' : ''}" title="مفضلة">${ICON[fav ? 'starOn' : 'star']}</button>
      <button class="alb${inAlbums ? ' has' : ''}" title="ضيف لألبوم">${inAlbums ? '✓' : '＋'}</button>
      <div class="play"><i>${ICON.play}</i></div>
      ${hk ? `<span class="hk" title="زرار ${esc(hk)}">${esc(hk)}</span>` : ''}
      <div class="prog"><i style="width:${pct}%"></i></div>
    </div>
    <div class="meta"><h3>${esc(item.title)}</h3><p>${infoLine(item)}</p></div>`;
  el.querySelector('.fav').addEventListener('click', (ev) => { ev.stopPropagation(); favourites.toggle(item.id); });
  el.querySelector('.alb').addEventListener('click', (ev) => { ev.stopPropagation(); openAlbumMenu(item, ev.currentTarget); });
  el.addEventListener('click', () => openAt(list, i));
  el.addEventListener('focus', () => { state.focusIdx = i; });
  if (item.coverUrl) {
    const img = document.createElement('img');
    img.alt = ''; img.src = item.coverUrl;
    img.onload = () => { const ph = el.querySelector('.ph'); if (ph) ph.remove(); };
    el.querySelector('.poster').prepend(img);
  } else if (state.posters.has(item.id)) {
    const img = document.createElement('img');
    img.alt = ''; img.src = state.posters.get(item.id);
    img.onload = () => { const ph = el.querySelector('.ph'); if (ph) ph.remove(); };
    el.querySelector('.poster').prepend(img);
  }
  if (item.supported === false) el.classList.add('unsupported');
  return el;
}

/* ---------------------------------- player wiring ---------------------------------- */
const player = new Player({
  root: $('#player'),
  settings: state.settings,
  saveSettings,
  positions,
  transforms,
  favourites,
  metaLine: (it) => infoLine(it).replace(/<\/?span>/g, ' ').replace(/\s+/g, ' ').trim(),
  onStep: (n) => { if (state.queue[n]) openAt(state.queue, n); },
  onToggleWall: (force) => toggleWall(force),
  onExit: () => { exitHidden(); render(); focusCard(state.focusIdx); },
  onOpenChooser: () => { player.close(); setTimeout(() => pressOpenKey('0'), 200); },
});

let lastPlayed = null;
function toggleWall(force) {
  const on = typeof force === 'boolean' ? force : !document.body.classList.contains('wall-open');
  if (on && !player.isOpen) {
    if (lastPlayed && lastPlayed.list[lastPlayed.i]) { openAt(lastPlayed.list, lastPlayed.i); return; }
    toast('اختار فيلم الأول');
    return;
  }
  document.body.classList.toggle('wall-open', on);
  if (on) { render(); setTimeout(() => focusCard(state.focusIdx), 30); }
}

function openAt(list, i, opts) {
  if (!list[i]) return;
  state.focusIdx = i;
  state.sel = i;
  lastPlayed = { list, i };
  document.body.classList.remove('wall-open');
  player.open(list[i], list, i).then(() => {
    if (opts && opts.fullscreen) player.toggleFull();
  });
}

/* ---------------------------------- grid keyboard ---------------------------------- */
function cols() {
  const cards = $$('.card', grid);
  if (!cards.length) return 1;
  const top = cards[0].offsetTop;
  let n = 0;
  for (const c of cards) { if (c.offsetTop === top) n++; else break; }
  return Math.max(1, n);
}

function focusCard(i) {
  const cards = $$('.card', grid);
  if (!cards.length) return;
  i = Math.max(0, Math.min(cards.length - 1, i));
  state.focusIdx = i;
  cards[i].focus({ preventScroll: true });
  cards[i].scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

grid.addEventListener('keydown', (e) => {
  const cards = $$('.card', grid);
  if (!cards.length) return;
  const n = cols();
  let i = state.focusIdx;
  const k = e.key;
  if (k === 'ArrowLeft') { e.preventDefault(); i += 1; }
  else if (k === 'ArrowRight') { e.preventDefault(); i -= 1; }
  else if (k === 'ArrowDown') { e.preventDefault(); i += n; }
  else if (k === 'ArrowUp') { e.preventDefault(); i -= n; }
  else if (k === 'Home') { e.preventDefault(); i = 0; }
  else if (k === 'End') { e.preventDefault(); i = cards.length - 1; }
  else if (k === 'Enter' || k === ' ') { e.preventDefault(); openAt(state.queue, state.focusIdx); return; }
  else return;
  focusCard(i);
});

/* ------------------------- wheel over the carousel ------------------------- */
const _wheel = { lock: 0, last: 0, acc: 0 };
function wheelStep(dir) {
  const n = state.queue.length;
  if (n < 2) return;
  state.sel = (state.sel + dir + n) % n;
  render();
}
function onCarouselWheel(e) {
  if (player.isOpen || state.view !== 'carousel' || state.queue.length < 2) return;
  const dy = e.deltaY || 0, dx = e.deltaX || 0;
  const d = Math.abs(dy) >= Math.abs(dx) ? dy : dx;
  e.preventDefault();                       // the page never scrolls under the carousel
  const now = performance.now();
  const gap = now - _wheel.last;
  _wheel.last = now;
  if (gap > 168) _wheel.acc = 0;            // a fresh gesture
  if (Math.abs(d) < 2) return;
  _wheel.acc += d;
  if (now < _wheel.lock) return;            // throttled: one cover per gesture
  if (gap > 168 || Math.abs(_wheel.acc) >= 268) {
    _wheel.lock = now + 190;
    _wheel.acc = 0;
    wheelStep(d > 0 ? 1 : -1);              // down / right = next
  }
}
function bindCarouselWheel() {
  ['#carousel', '#cinfo'].forEach((sel) => {
    const el = $(sel);
    if (el) el.addEventListener('wheel', onCarouselWheel, { passive: false });
  });
}

document.addEventListener('keydown', (e) => {
  const k = keyLetter(e);
  const typing = isTextEntry(e.target);
  if (!$('#modal').hidden) {
    if (e.key === 'Escape' || k === 'Escape') { $('#modal').hidden = true; }
    return;
  }
  if (e.key === '?' || e.key === '؟' || (k === '?' )) { e.preventDefault(); showKeys(); return; }
  const wallOpen = document.body.classList.contains('wall-open');
  if (typing && e.key !== 'Escape') return;          // letters belong to the search box
  if (player.isOpen && !wallOpen) return;
  if (!player.isOpen && k === '0') { e.preventDefault(); pressOpenKey('0'); return; }
  if (k === 'c') { e.preventDefault(); toggleCovers(); return; }
  if (!player.isOpen && k === 'v') { e.preventDefault(); toggleWall(); return; }
  if (!player.isOpen && (e.key === '*' || e.key === 'Multiply')) { e.preventDefault(); revealPrivate(true); return; }
  if (!player.isOpen && state.view === 'carousel' && (k === 'ArrowLeft' || k === 'ArrowRight' || k === 'Enter' || k === ' ')) {
    e.preventDefault();
    if (k === 'Enter' || k === ' ') { openAt(state.queue, state.sel); return; }
    const n = state.queue.length;
    if (n) state.sel = k === 'ArrowLeft' ? (state.sel + 1) % n : ((state.sel - 1) % n + n) % n;
    render();
    return;
  }
  if (!player.isOpen && k.length === 1 && /[a-z0-9]/.test(k)) {
    if (playHotkey(k.toUpperCase())) { e.preventDefault(); return; }
  }
  if (!player.isOpen && k.length === 1 && /[a-z]/.test(k)) {
    const K = k.toUpperCase();
    const alb = allAlbums().find((a) => a.key === K);
    if (alb) { e.preventDefault(); setFilter(state.filter === 'album:' + alb.id ? 'all' : 'album:' + alb.id); return; }
    if (K === 'F') { e.preventDefault(); setFilter(state.filter === 'fav' ? 'all' : 'fav'); return; }
  }
  if (!player.isOpen && (e.key === '-' || e.key === 'Subtract')) { e.preventDefault(); closeAlbumMenu(); revealPrivate(false); return; }
  if (!player.isOpen && (e.key === 'Escape' || k === 'Escape')) {
    if (albumState.el) { closeAlbumMenu(); return; }
    if (state.showPrivate) { revealPrivate(false); return; }
    if (wallOpen) { toggleWall(false); return; }
  }
  if (state.view === 'grid' && (k === 'ArrowLeft' || k === 'ArrowRight' || k === 'ArrowDown' || k === 'ArrowUp')) {
    if (!document.activeElement || !grid.contains(document.activeElement)) {
      e.preventDefault(); focusCard(state.focusIdx);
    }
  }
});

/* ---------------------------------- settings drawer ---------------------------------- */
function bindDrawer() {
  const s = state.settings;
  const set = (k, v) => { s[k] = v; saveSettings(); };
  const k0s = $('#btnK0Set'), k0c = $('#btnK0Clear');
  if (k0s) k0s.onclick = () => bindKeyToFile('0');
  if (k0c) k0c.onclick = async () => { await kvDel('keyfile:0'); paintKeySlots(); toast('اتمسح الربط'); };
  paintKeySlots();
  const md = $('#setMode');
  if (md) { md.value = s.mode || 'normal'; md.onchange = (e) => { set('mode', e.target.value); toast(e.target.value === 'hidden' ? 'الوضع المتخفي شغال' : 'الوضع العادي'); }; }
  const sync = () => {
    $('#setTheme').value = s.theme;
    $('#setSubSize').value = s.subSize; $('#outSubSize').textContent = s.subSize + 'px';
    $('#setSubBottom').value = s.subBottom; $('#outSubBottom').textContent = s.subBottom + '%';
    $('#setSubBg').value = s.subBg; $('#outSubBg').textContent = s.subBg + '%';
    $('#setSubColor').value = s.subColor;
    $('#setSubOn').checked = !!s.subOn;
    $('#setAutoNext').checked = !!s.autoNext;
    $('#setResume').value = s.resumeMode;
    $('#setMaxBoost').value = s.maxBoost; $('#outMaxBoost').textContent = s.maxBoost + '%';
    $('#setFast').value = s.fast;
    $('#vol').max = String(s.maxBoost);
    $('#appVer').textContent = String(VERSION);
  };
  sync();

  $('#setTheme').onchange = (e) => { set('theme', e.target.value); applyTheme(); };
  $('#setSubSize').oninput = (e) => { set('subSize', +e.target.value); $('#outSubSize').textContent = e.target.value + 'px'; player.applySubStyle(); };
  $('#setSubBottom').oninput = (e) => { set('subBottom', +e.target.value); $('#outSubBottom').textContent = e.target.value + '%'; player.applySubStyle(); };
  $('#setSubBg').oninput = (e) => { set('subBg', +e.target.value); $('#outSubBg').textContent = e.target.value + '%'; player.applySubStyle(); };
  $('#setSubColor').onchange = (e) => { set('subColor', e.target.value); player.applySubStyle(); };
  $('#setSubOn').onchange = (e) => set('subOn', e.target.checked);
  const aon = $('#setAiOn');
  if (aon) { aon.checked = s.aiOn !== false; aon.onchange = (e) => { set('aiOn', e.target.checked); toast(e.target.checked ? 'الترجمة التلقائية بالـAI شغالة' : 'الترجمة التلقائية بالـAI مقفولة'); }; }
  $('#setAutoNext').onchange = (e) => set('autoNext', e.target.checked);
  $('#setResume').onchange = (e) => set('resumeMode', e.target.value);
  $('#setMaxBoost').oninput = (e) => { set('maxBoost', +e.target.value); $('#outMaxBoost').textContent = e.target.value + '%'; $('#vol').max = e.target.value; };
  $('#setFast').onchange = (e) => set('fast', e.target.value);
  const kb = $('#setKeyBadges');
  if (kb) { kb.checked = !!s.keyBadges; kb.onchange = (e) => { set('keyBadges', e.target.checked); render(); }; }
  const cc = $('#setCarCount');
  if (cc) { cc.value = String(s.carouselCount || 5); cc.onchange = (e) => { set('carouselCount', Number(e.target.value)); render(); }; }
  const sv = $('#setView');
  if (sv) { sv.value = s.view || 'carousel';
    const cv = $('#setCovers');
    if (cv) { cv.checked = !!s.showCovers; cv.onchange = () => { state.settings.showCovers = cv.checked; saveSettings(); applyCovers(); }; }
    const bg = $('#btnCoversGrid');
    if (bg) bg.onclick = () => { $('#drawer').hidden = true; setTab('viewers'); state.view = 'grid'; render(); }; sv.onchange = (e) => { set('view', e.target.value); if (state.tab === 'viewers') { state.view = e.target.value; render(); } }; }

  // ---- AI (Gemini) ----
  (async () => {
    const sel = $('#setAiModel');
    if (sel) {
      sel.innerHTML = MODELS.map(([id, label]) => `<option value="${id}">${label}</option>`).join('');
      sel.value = await getModel();
      sel.onchange = async () => { await saveModel(sel.value); toast('اتحفظ الموديل'); };
    }
    const inp = $('#setAiKey');
    const stateEl = $('#aiKeyState');
    const paint = async () => {
      const k = await getKey();
      if (stateEl) stateEl.textContent = k ? 'المفتاح محفوظ على جهازك ✓' : 'مفيش مفتاح محفوظ';
      if (inp) inp.value = '';
    };
    await paint();
    const bs = $('#btnAiSaveKey');
    if (bs) bs.onclick = async () => {
      const raw = (inp && inp.value) || '';
      const chk = checkKeyFormat(raw);
      if (!chk.ok) {
        if (stateEl) stateEl.textContent = 'مش هينفع: ' + chk.reason;
        toast('المفتاح مش شكله صح: ' + chk.reason);
        return;
      }
      await saveKey(chk.key);
      await paint();
      if (stateEl) stateEl.textContent = 'بختبر المفتاح مع جوجل…';
      const t = await testKey(chk.key);
      if (stateEl) {
        stateEl.textContent = t.ok
          ? 'المفتاح شغال ✓ (موديل ' + t.model + ')'
          : 'جوجل رفضت المفتاح: ' + t.message + (t.status ? ' [' + t.status + ']' : '');
      }
      toast(t.ok ? 'المفتاح اتحفظ وشغال' : 'المفتاح اتحفظ بس جوجل مش قابلة');
    };
    const bc = $('#btnAiClearKey');
    if (bc) bc.onclick = async () => { await clearKey(); await paint(); toast('اتمسح المفتاح'); };
  })();

  $('#btnClearPos').onclick = () => {
    confirmBox('مسح السجل؟', 'هيمسح سجل المشاهدة ومواضع التوقف كلها. المفضلة والمفاتيح المربوطة مش هتتمسح.', 'امسح', async () => {
      await kvDelPrefix('pos:');
      state.posCache.clear();
      render();
      toast('اتمسح السجل');
    });
  };
  $('#btnClearPosters').onclick = async () => { await kvDelPrefix('meta4:'); state.posters.clear(); render(); queuePosters(); toast('امسحت البوسترات، هتتعمل من جديد'); };
  $('#btnForget').onclick = async () => { await kvDel('handle:root'); state.items = []; render(); toast('نسيت الفولدر'); };

  $('#btnSettings').onclick = () => { const w = $('#wallMore'); if (w) w.hidden = true; $('#drawer').hidden = false; };
  const bk = $('#btnKeys'); if (bk) bk.onclick = () => showKeys();
  $('#dClose').onclick = () => { $('#drawer').hidden = true; };
}

/* ---------------------------------- folder ---------------------------------- */
/* ---------------------- نسخة ويندوز (Electron) ---------------------- */
const IS_DESKTOP = () => !!(window.desktop && window.desktop.isDesktop);

async function fileFromPath(rec) {
  const url = window.desktop.urlFor(rec.path);
  const r = await fetch(url);
  const b = await r.blob();
  return new File([b], rec.name, { type: b.type || '' });
}

function itemFromPath(rec, hidden) {
  return {
    id: (hidden ? 'hidden:' : 'path:') + rec.path,
    rel: rec.name, name: rec.name, title: titleOf(rec.name), ext: extOf(rec.name),
    size: rec.size || 0, mtime: rec.mtime || 0, coverUrl: null, hidden: !!hidden,
    subs: (rec.subs || []).map((s) => ({ name: s.name, label: s.name.replace(/\.[^.]+$/, ''), getFile: () => fileFromPath(s) })),
    getFile: () => fileFromPath(rec),
  };
}

function itemsFromDesktop(files) {
  return (files || [])
    .filter((f) => VIDEO_EXT.has(extOf(f.name)))
    .map((f) => itemFromPath(f, false));
}

async function desktopPickFolder() {
  const r = await window.desktop.pickFolder();
  if (!r) return;
  if (state.settings.mode === 'hidden') {
    const items = itemsFromDesktop(r.files).map((it) => ({ ...it, id: 'hidden:' + it.id, hidden: true }));
    if (!items.length) { toast('مفيش فيديو في الفولدر ده'); return; }
    hiddenBackup = { items: state.items, folder: state.folder, demo: state.demo, sel: state.sel };
    state.hiddenMode = true; state.items = items; state.demo = false; state.folder = ''; state.sel = 0;
    openAt(state.items, 0);
    return;
  }
  const items = itemsFromDesktop(r.files);
  state.items = items; state.folder = r.dir; state.demo = false; state.sel = 0;
  render(); queuePosters();
  toast(`لقيت ${items.length} فيلم في الفولدر`);
}

async function desktopRestoreFolder() {
  try {
    const r = await window.desktop.lastFolder();
    if (!r || !r.files || !r.files.length) return false;
    state.items = itemsFromDesktop(r.files);
    state.folder = r.dir; state.demo = false;
    render(); queuePosters();
    return true;
  } catch (e) { return false; }
}

async function pickFolder() {
  if (IS_DESKTOP()) { await desktopPickFolder(); return; }
  if (!window.showDirectoryPicker) {
    toast('المتصفح ده مش بيدعم اختيار فولدر. استخدم كروم أو إيدج.');
    return;
  }
  try {
    const dir = await window.showDirectoryPicker({ id: 'mishkat-lib', mode: 'read' });
    if (state.settings.mode === 'hidden') { await openHiddenDir(dir); return; }   // الوضع المتخفي: مفيش أي تسجيل
    await kvSet('handle:root', dir);
    await scanFolder(dir);
  } catch (e) {
    if (e && e.name === 'AbortError') return;
    toast('مش قادر أفتح الفولدر');
  }
}

let hiddenBackup = null;

async function openHidden(handles) {
  try {
    const items = [];
    for (const h of handles) {
      let f;
      try { f = await h.getFile(); } catch (e) { continue; }
      if (!VIDEO_EXT.has(extOf(f.name))) continue;
      items.push({
        id: 'hidden:' + f.name + ':' + f.size + ':' + f.lastModified,
        rel: f.name, name: f.name, title: titleOf(f.name), ext: extOf(f.name),
        size: f.size, mtime: f.lastModified, subs: [], coverUrl: null, hidden: true,
        getFile: () => h.getFile(),
      });
    }
    if (!items.length) { toast('مفيش فيديو في اللي اختارته'); return; }
    hiddenBackup = { items: state.items, folder: state.folder, demo: state.demo, sel: state.sel };
    state.hiddenMode = true;
    state.items = items;
    state.demo = false;
    state.folder = '';
    state.sel = 0;
    openAt(state.items, 0);
  } catch (e) {
    if (e && e.name === 'AbortError') return;
    toast('مش قادر أفتح الملف');
  }
}

async function openHiddenDir(dir) {
  const handles = [];
  try {
    for await (const f of walk(dir)) if (VIDEO_EXT.has(extOf(f.name))) handles.push(f.handle);
  } catch (e) {}
  if (!handles.length) { toast('مفيش فيديو في الفولدر ده'); return; }
  await openHidden(handles);
}

function exitHidden() {
  if (!state.hiddenMode) return;
  state.hiddenMode = false;
  for (const it of state.items) { if (it.coverUrl) URL.revokeObjectURL(it.coverUrl); }
  if (hiddenBackup) {
    state.items = hiddenBackup.items;
    state.folder = hiddenBackup.folder;
    state.demo = hiddenBackup.demo;
    state.sel = hiddenBackup.sel;
    hiddenBackup = null;
  }
  render();
}

/* ---------------------- مفاتيح سريعة مربوطة بملف ---------------------- */
const KEY_SLOTS = ['0'];

async function keyBinding(key) {
  try { return await kvGet('keyfile:' + key); } catch (e) { return null; }
}

async function itemFromHandle(handle, hidden) {
  const f = await handle.getFile();
  return {
    id: (hidden ? 'hidden:' : 'key:') + f.name + ':' + f.size + ':' + f.lastModified,
    rel: f.name, name: f.name, title: titleOf(f.name), ext: extOf(f.name),
    size: f.size, mtime: f.lastModified, subs: [], coverUrl: null, hidden: !!hidden,
    getFile: () => handle.getFile(),
  };
}

async function pressOpenKey(key) {
  const b = await keyBinding(key);
  if (b && b.handle) {
    try {
      if (b.handle.queryPermission) {
        const p = await b.handle.queryPermission({ mode: 'read' });
        if (p !== 'granted') await b.handle.requestPermission({ mode: 'read' });
      }
      if (state.settings.mode === 'hidden') { await openHidden([b.handle]); return; }
      const it = await itemFromHandle(b.handle, false);
      openAt([it], 0);
      return;
    } catch (e) {
      toast('الملف المربوط بحرف ' + key + ' مش مفتوح — اربطه من الإعدادات');
    }
  }
  if (window.desktop && b && b.path) {
    // نسخة ويندوز: مسار على القرص
    const it = { id: 'key:' + b.path, rel: b.name, name: b.name, title: titleOf(b.name), ext: extOf(b.name), size: b.size || 0, mtime: b.mtime || 0, subs: [], coverUrl: null, getFile: async () => (await fetch(window.desktop.urlFor(b.path))).blob() };
    openAt([it], 0);
    return;
  }
  showOpenChooser();
}

async function bindKeyToFile(key) {
  if (window.desktop) {
    const files = await window.desktop.pickFile({ multiple: false });
    if (!files || !files.length) return;
    const f = files[0];
    await kvSet('keyfile:' + key, { path: f.path, name: f.name, size: f.size, mtime: f.mtime });
    paintKeySlots();
    toast('اتربط حرف ' + key + ' بـ«' + f.name + '»');
    return;
  }
  if (!window.showOpenFilePicker) { toast('المتصفح ده مش بيدعم اختيار ملف'); return; }
  try {
    const ext = [...VIDEO_EXT].map((e) => '.' + e);
    const hs = await window.showOpenFilePicker({ id: 'mishkat-key-' + key, multiple: false, types: [{ description: 'فيديو', accept: { 'video/*': ext } }] });
    const h = hs && hs[0];
    if (!h) return;
    const f = await h.getFile();
    await kvSet('keyfile:' + key, { handle: h, name: f.name, size: f.size, mtime: f.lastModified });
    paintKeySlots();
    toast('اتربط حرف ' + key + ' بـ«' + f.name + '»');
  } catch (e) { if (e && e.name === 'AbortError') return; toast('مش قادر أربط الملف'); }
}

async function paintKeySlots() {
  for (const k of KEY_SLOTS) {
    const el = $('#k' + k + 'Name');
    if (!el) continue;
    const b = await keyBinding(k);
    el.textContent = b && (b.handle || b.path) ? 'مربوط بـ«' + (b.name || 'ملف') + '»' : 'مش مربوط';
  }
}

function showOpenChooser() {
  const bp = $('#openPanel');
  if (bp) { bp.hidden = false; }
}

async function pickFiles() {
  if (IS_DESKTOP()) {
    const files = await window.desktop.pickFile({ multiple: true });
    if (!files || !files.length) return;
    if (state.settings.mode === 'hidden') {
      const items = itemsFromDesktop(files).map((it) => ({ ...it, id: 'hidden:' + it.id, hidden: true }));
      if (!items.length) { toast('مفيش فيديو في اللي اختارته'); return; }
      hiddenBackup = { items: state.items, folder: state.folder, demo: state.demo, sel: state.sel };
      state.hiddenMode = true; state.items = items; state.demo = false; state.folder = ''; state.sel = 0;
      openAt(state.items, 0);
      return;
    }
    const items = itemsFromDesktop(files);
    if (!items.length) { toast('مفيش فيديو في اللي اختارته'); return; }
    state.items = items.concat(state.items.filter((x) => !items.some((y) => y.id === x.id)));
    state.demo = false;
    render(); queuePosters();
    openAt(items, 0);
    return;
  }
  if (!window.showOpenFilePicker) {
    toast('المتصفح ده مش بيدعم اختيار ملف. استخدم كروم أو إيدج.');
    return;
  }
  try {
    const ext = [...VIDEO_EXT].map((e) => '.' + e);
    const handles = await window.showOpenFilePicker({
      id: 'mishkat-files', multiple: true,
      types: [{ description: 'فيديو', accept: { 'video/*': ext } }],
    });
    if (state.settings.mode === 'hidden') { await openHidden(handles); return; }
    await addLooseFiles(handles);
  } catch (e) {
    if (e && e.name === 'AbortError') return;
    toast('مش قادر أفتح الملف');
  }
}

async function addLooseFiles(handles, opts) {
  const silent = !!(opts && opts.silent);
  const base = state.demo ? [] : state.items.slice();
  let added = 0, firstId = null;
  for (const h of handles) {
    let f;
    try { f = await h.getFile(); } catch (e) { continue; }
    if (!VIDEO_EXT.has(extOf(f.name))) { if (!silent) toast(`«${f.name}» مش فيديو`); continue; }
    const id = 'file:' + f.name + ':' + f.size + ':' + f.lastModified;
    if (base.some((i) => i.id === id)) continue;
    base.push({
      id, rel: f.name, name: f.name, title: titleOf(f.name), ext: extOf(f.name),
      size: f.size, mtime: f.lastModified, subs: [], coverUrl: null,
      getFile: () => h.getFile(), handle: h,
    });
    if (!firstId) firstId = id;
    added++;
  }
  if (!added) { if (!silent) toast('مفيش ملفات جديدة'); return; }
  state.items = base;
  state.demo = false;
  if (!state.folder) state.folder = 'ملفات من الجهاز';
  render();
  queuePosters();
  if (!silent) {
    toast(added === 1 ? 'اتفتح الملف' : `اتفتحت ${added} ملفات`);
    const i = state.items.findIndex((x) => x.id === firstId);
    if (i >= 0) openAt(state.items, i);
  }
  try { await kvSet('handles:files', state.items.map((x) => x.handle).filter(Boolean)); } catch (e) {}
}

async function restoreFiles() {
  const hs = await kvGet('handles:files');
  if (!Array.isArray(hs) || !hs.length) return;
  const ok = [];
  for (const h of hs) {
    try { if ((await h.queryPermission({ mode: 'read' })) === 'granted') ok.push(h); } catch (e) {}
  }
  if (ok.length) await addLooseFiles(ok, { silent: true });
}

async function restoreFolder() {
  const dir = await kvGet('handle:root');
  if (!dir) return 'none';
  try {
    const p = await dir.queryPermission({ mode: 'read' });
    if (p === 'granted') { await scanFolder(dir); return 'ok'; }
    const snap = await kvGet('library');
    emptyEl.hidden = false;
    emptyEl.querySelector('h2').textContent = `فولدر «${dir.name}» محفوظ`;
    emptyEl.querySelector('p').innerHTML = 'اضغط الزرار ده علشان أرجع أقرأ الفولدر اللي اختارته قبل كده.';
    const row = emptyEl.querySelector('.row');
    row.innerHTML = '<button class="btn primary" id="btnReopen">افتح فولدر «' + esc(dir.name) + '»</button><button class="btn" id="btnDemo2">جرّب النسخة التجريبية</button>';
    grid.style.display = 'none';
    $('#btnReopen').onclick = async () => {
      const r = await dir.requestPermission({ mode: 'read' });
      if (r === 'granted') { emptyEl.querySelector('p').innerHTML = 'بنقرأ الفولدر…'; await scanFolder(dir); }
      else toast('لازم تسمح بالوصول للفولدر');
    };
    $('#btnDemo2').onclick = loadDemo;
    if (snap && snap.items && snap.items.length) $('#libInfo').textContent = `${snap.items.length} ملف في «${dir.name}» (محتاج إذن)`;
    return 'ask';
  } catch (e) { return 'none'; }
}

/* ---------------------------------- init ---------------------------------- */
async function init() {
  await loadState();
  applyTheme();
  applyCovers();
  bindDrawer();
  $$('[data-icon]').forEach((el) => { const n = el.dataset.icon; if (ICON[n]) el.innerHTML = ICON[n]; });
  $('#btnTheme').innerHTML = ICON[document.documentElement.dataset.theme === 'day' ? 'sun' : 'moon'];
  $('#sort').value = state.sort;

  $('#tabs').addEventListener('click', (e) => {
    const b = e.target.closest('.tab');
    if (b && b.dataset.tab) setTab(b.dataset.tab);
  });
  const navSel = $('#navSel');
  if (navSel) { navSel.value = state.tab; navSel.onchange = (e) => setTab(e.target.value); }
  const moreBtn = $('#btnMore'), morePanel = $('#wallMore');
  if (moreBtn && morePanel) {
    moreBtn.onclick = (e) => { e.stopPropagation(); morePanel.hidden = !morePanel.hidden; };
    document.addEventListener('pointerdown', (e) => {
      if (!morePanel.hidden && !morePanel.contains(e.target) && !moreBtn.contains(e.target)) morePanel.hidden = true;
    });
  }
  bindCarouselWheel();
  $('#cPrev').onclick = () => { const n = state.queue.length; if (n) { state.sel = ((state.sel - 1) % n + n) % n; render(); } };
  $('#cNext').onclick = () => { const n = state.queue.length; if (n) { state.sel = (state.sel + 1) % n; render(); } };
  $('#btnPick2').onclick = pickFolder;
  const pf = $('#btnPickFile'); if (pf) pf.onclick = pickFiles;
  const bo = $('#btnOpen'), bp = $('#openPanel');
  if (bo && bp) {
    bo.onclick = (e) => { e.stopPropagation(); bp.hidden = !bp.hidden; };
    document.addEventListener('pointerdown', (e) => {
      if (!bp.hidden && !bp.contains(e.target) && !bo.contains(e.target)) bp.hidden = true;
    });
    $('#btnOpenFile').onclick = () => { bp.hidden = true; pickFiles(); };
    $('#btnOpenFolder').onclick = () => { bp.hidden = true; pickFolder(); };
  }
  $('#btnDemo').onclick = loadDemo;
  $('#q').oninput = (e) => { state.query = e.target.value; render(); };
  $('#sort').onchange = (e) => { state.sort = e.target.value; render(); };
  $('#chips').addEventListener('click', (e) => {
    const b = e.target.closest('.chip'); if (!b || !b.dataset.f) return;
    setFilter(b.dataset.f);
  });
  renderChips();
  renderAlbumsList();
  const bna = $('#btnNewAlbum');
  if (bna) bna.onclick = () => newAlbum(false);
  const bnp = $('#btnNewPrivateAlbum');
  if (bnp) bnp.onclick = () => newAlbum(true);
  renderHotkeysList();
  const bfb = $('#btnBindFolder');
  if (bfb) bfb.onclick = () => pickFolderToBind();
  const bif = $('#btnBindItem');
  if (bif) bif.onclick = () => pickItemToBind();
  $('#btnTheme').onclick = () => {
    const cur = document.documentElement.dataset.theme === 'day' ? 'day' : 'night';
    state.settings.theme = cur === 'day' ? 'night' : 'day';
    saveSettings(); applyTheme();
  };

  // drag & drop video files
  window.addEventListener('dragover', (e) => { e.preventDefault(); });
  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    const files = [...(e.dataTransfer ? e.dataTransfer.files : [])].filter((f) => VIDEO_EXT.has(extOf(f.name)));
    if (!files.length) return;
    state.items = files.map((f) => ({
      id: 'drop/' + f.name, rel: f.name, name: f.name, title: titleOf(f.name), ext: extOf(f.name),
      size: f.size, mtime: f.lastModified, subs: [], coverUrl: null, getFile: async () => f,
    }));
    state.folder = 'الملفات اللي سحبتها';
    state.demo = false;
    render(); queuePosters();
    toast(`سحبت ${files.length} ملف`);
  });

  if (IS_DESKTOP()) {
    const ok = await desktopRestoreFolder();
    if (!ok) render();
  } else {
    const restored = await restoreFolder();
    if (restored === 'none') render();
  }
  try { await restoreFiles(); } catch (e) {}

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  const params = new URLSearchParams(location.search);
  if (params.get('demo') === '1' && !state.items.length) loadDemo();
}

window.addEventListener('pagehide', () => { state.showPrivate = false; });

window.__m = { state, render, visibleItems, probe, queuePosters };

init();
