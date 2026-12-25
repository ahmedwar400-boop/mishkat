import { ICON } from './icons.js?v=68';
import { parseSubtitles, SubtitleView } from './subs.js?v=68';
import { translateItem, getCache, clearCache, getKey, AI_INFO } from './ai.js?v=68';

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// The physical key wins over e.key, so shortcuts still work on an Arabic (or any) layout.
export function keyLetter(e) {
  const code = e.code || '';
  if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  const k = e.key || '';
  return k.length === 1 ? k.toLowerCase() : k;
}

const TEXT_TYPES = new Set(['text', 'search', 'email', 'password', 'number', 'tel', 'url', 'date']);
// only real typing swallows shortcuts; sliders, buttons and checkboxes do not
export function isTextEntry(el) {
  if (!el || !el.tagName) return false;
  const t = el.tagName.toLowerCase();
  if (t === 'textarea') return true;
  if (el.isContentEditable) return true;
  if (t === 'select') return true;
  if (t === 'input') return TEXT_TYPES.has((el.type || 'text').toLowerCase());
  return false;
}

export function fmtTime(sec) {
  if (!isFinite(sec) || sec < 0) sec = 0;
  sec = Math.floor(sec);
  const h = Math.floor(sec / 3680), m = Math.floor((sec % 3680) / 68), s = sec % 68;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

export class Player {
  constructor(ctx) {
    this.ctx = ctx;
    this.root = ctx.root;
    this.video = $('#video', this.root);
    this.subsEl = $('#subs', this.root);
    this.subView = new SubtitleView(this.subsEl);
    this.item = null;
    this.list = [];
    this.index = 0;
    this.objUrl = null;
    this.cues = [];
    this.subOn = true;
    this.subName = '';
    this.audio = null;
    this.gainNode = null;
    this.srcNode = null;
    this.muted = false;
    this.rot = 0;
    this.flip = false;
    this._loadToken = 0;
    this._lastSave = 0;
    this._hideTimer = 0;
    this._menuEl = null;
    this._detached = null;
    this._toastTimer = 0;

    this._icons();
    this._bind();
    this.applySubStyle();
    this.setVolume(Number(this.ctx.settings.boost) || 100);
  }

  get settings() { return this.ctx.settings; }
  get isOpen() { return !this.root.hidden; }

  _icons() {
    this.root.querySelectorAll('[data-icon]').forEach((el) => {
      const n = el.dataset.icon;
      if (ICON[n]) el.innerHTML = ICON[n];
    });
  }

  /* ------------------------------ events ------------------------------ */
  _bind() {
    const v = this.video;

    $('#pBack', this.root).onclick = () => this.close();
    $('#pPlay', this.root).onclick = () => this.toggle();
    $('#pBig', this.root).onclick = () => this.toggle();
    $('#pPrev', this.root).onclick = () => this.step(-1);
    $('#pNext', this.root).onclick = () => this.step(1);
    $('#pMute', this.root).onclick = () => this.toggleMute();
    $('#pFull', this.root).onclick = () => this.toggleFull();
    const ft = $('#pFullTop', this.root);
    if (ft) ft.onclick = () => this.toggleFull();
    $('#pPip', this.root).onclick = () => this.nativePip();
    const mb = $('#pMore', this.root);
    if (mb) mb.onclick = () => this.moreMenu(mb);
    const rb = $('#pRot', this.root); if (rb) rb.onclick = () => this.rotate(90);
    const fb = $('#pFlip', this.root); if (fb) fb.onclick = () => this.toggleFlip();
    $('#pScreen', this.root).onclick = (e) => this.screenMenu(e.currentTarget);
    $('#pSubs', this.root).onclick = (e) => this.subsMenu(e.currentTarget);
    const aiCancel = $('#aiCancel', this.root);
    if (aiCancel) aiCancel.onclick = () => { if (this._aiAbort) this._aiAbort.abort(); };
    $('#pSpeed', this.root).onclick = (e) => this.speedMenu(e.currentTarget);
    $('#pFav', this.root).onclick = () => { if (this.item) { this.ctx.favourites.toggle(this.item.id); this._paintFav(); } };
    $('#pNote', this.root).onclick = () => this.reattach();
    // لو شريط التحكم كبر أو صغر، الترجمة تفضل فوقه (مش تحته)
    if (window.ResizeObserver) {
      try { this._ro = new ResizeObserver(() => this._scaleSubs()); this._ro.observe($('.pbar.bottom', this.root)); } catch (e) {}
    }

    const vol = $('#vol', this.root);
    vol.max = String(this.settings.maxBoost || 300);
    vol.oninput = () => { this.setVolume(Number(vol.value)); this.settings.boost = Number(vol.value); this.ctx.saveSettings(); };
    vol.ondblclick = () => { vol.value = '100'; this.setVolume(100); this.settings.boost = 100; this.ctx.saveSettings(); };

    const seek = $('#seek', this.root);
    let dragging = false;
    const ratioOf = (ev) => {
      const r = seek.getBoundingClientRect();
      return Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width));
    };
    seek.addEventListener('pointerdown', (ev) => {
      dragging = true; seek.setPointerCapture(ev.pointerId);
      const d = this.video.duration || 0; if (d) this.video.currentTime = ratioOf(ev) * d;
    });
    seek.addEventListener('pointermove', (ev) => {
      if (!dragging) return;
      const d = this.video.duration || 0; if (d) this.video.currentTime = ratioOf(ev) * d;
    });
    seek.addEventListener('pointerup', (ev) => { dragging = false; try { seek.releasePointerCapture(ev.pointerId); } catch (e) {} });
    seek.addEventListener('pointermove', (ev) => this._thumbMove(ev));
    seek.addEventListener('pointerleave', () => this._thumbHide());

    v.addEventListener('loadedmetadata', () => {
      $('#tDur', this.root).textContent = fmtTime(v.duration);
      this._outTimes();
    });
    v.addEventListener('timeupdate', () => {
      const t = v.currentTime, d = v.duration || 0;
      this._paintProgress(t, d);
      if (this.subOn) this.subView.update(t);
      if (t - this._lastSave > 3) { this._lastSave = t; this._persist(t, d); }
    });
    v.addEventListener('progress', () => this._paintBuffer());
    v.addEventListener('play', () => { this._paintPlay(true); this._autoHide(); });
    v.addEventListener('pause', () => { this._paintPlay(false); this._chromePin = null; this.root.classList.remove('idle'); });
    v.addEventListener('ended', () => this._onEnded());
    v.addEventListener('error', () => this._onError());
    v.addEventListener('dblclick', () => this.toggleFull());

    this.root.addEventListener('mousemove', () => this._autoHide());
    this.root.addEventListener('touchstart', () => this._autoHide(), { passive: true });

    document.addEventListener('keydown', (e) => {
      if (!this.isOpen) return;
      if (isTextEntry(e.target)) return;   // typing in the search box keeps its letters
      const md = document.getElementById('modal');
      if (md && !md.hidden) return;        // a dialog owns the keyboard
      this._keys(e);
    });

    document.addEventListener('fullscreenchange', () => {
      const ic = ICON[document.fullscreenElement ? 'exitfull' : 'full'];
      $('#pFull', this.root).innerHTML = ic;
      const ft = $('#pFullTop', this.root);
      if (ft) ft.innerHTML = ic;
      this._applyTransform();
      this._scaleSubs();
    });
    window.addEventListener('resize', () => { this._applyTransform(); this._scaleSubs(); });

    this.subFileInput = document.getElementById('subFile');
    if (this.subFileInput) {
      this.subFileInput.onchange = async () => {
        const f = this.subFileInput.files && this.subFileInput.files[0];
        this.subFileInput.value = '';
        if (!f) return;
        await this._setSubsFromFile(f);
        this.closeMenu();
        this.toast(`اتحمّلت الترجمة: ${f.name}`);
      };
    }
  }

  _keys(e) {
    const v = this.video;
    const k = keyLetter(e);
    if (document.body.classList.contains('wall-open') && k !== 'v' && k !== 'g' && k !== 'Escape') return;
    if (k === ' ' || k === 'k') { e.preventDefault(); this.toggle(); }
    else if (k === 'ArrowRight') { if (!(e.target instanceof HTMLInputElement)) { e.preventDefault(); this.seekBy(e.shiftKey ? 30 : 5); } }
    else if (k === 'ArrowLeft') { if (!(e.target instanceof HTMLInputElement)) { e.preventDefault(); this.seekBy(e.shiftKey ? -30 : -5); } }
    else if (k === 'ArrowUp') { if (!(e.target instanceof HTMLInputElement)) { e.preventDefault(); this.setVolume(Math.min(this.settings.maxBoost, Number($('#vol', this.root).value) + 10)); } }
    else if (k === 'ArrowDown') { if (!(e.target instanceof HTMLInputElement)) { e.preventDefault(); this.setVolume(Math.max(0, Number($('#vol', this.root).value) - 10)); } }
    else if (k === 'm') this.toggleMute();
    else if (k === 'f') this.toggleFull();
    else if (k === 'n' || k === 'PageDown') { e.preventDefault(); this.step(1); }
    else if (k === 'p' || k === 'PageUp') { e.preventDefault(); this.step(-1); }
    else if (k === 's') this.toggleSubs();
    else if (k === 'r') this.rotate(e.shiftKey ? -90 : 90);
    else if (k === 'h') this.toggleFlip();
    else if (k === '0') { if (e.shiftKey) this.resetTransform(); else { this.ctx.onOpenChooser && this.ctx.onOpenChooser(); } }
    else if (k === 'v') { this.toggleChrome(); }
    else if (k === 'g') { this.ctx.onToggleWall && this.ctx.onToggleWall(); }
    else if (k === 'Escape') {
      if (this._menuEl) this.closeMenu();
      else if (document.body.classList.contains('wall-open')) this.ctx.onToggleWall && this.ctx.onToggleWall(false);
      else if (document.fullscreenElement) document.exitFullscreen();
      else this.close();
    }
  }

  /* ------------------------------ open / close ------------------------------ */
  async open(item, list, index) {
    const token = ++this._loadToken;
    this.item = item; this.list = list; this.index = index;
    this.cues = []; this.subView.setCues([]); this.subName = '';
    this._aiCached = false;
    this.root.hidden = false;
    this._chromePin = null;
    this.root.classList.remove('idle');
    document.body.style.overflow = 'hidden';
    $('#pName', this.root).textContent = item.title || item.name;
    $('#pMeta', this.root).textContent = this.ctx.metaLine(item);
    this._paintFav();
    this._paintProgress(0, item.duration || 0);
    $('#tCur', this.root).textContent = '0:00';
    $('#tDur', this.root).textContent = fmtTime(item.duration || 0);

    let file;
    try { file = await item.getFile(); } catch (e) { this.toast('مش قادر أقرأ الملف ده'); return; }
    if (token !== this._loadToken) return;

    if (this.objUrl) URL.revokeObjectURL(this.objUrl);
    this.objUrl = URL.createObjectURL(file);
    this.video.src = this.objUrl;
    this._thumbSetup();
    this.video.preload = this.settings.fast === '2' ? 'auto' : 'metadata';
    this.video.load();
    this._ensureAudio();
    this.applyVolume();
    this._paintPlay(false);

    // subtitles (sidecar) in the background
    this._loadSidecarSubs(item);
    // لو مفيش ملف ترجمة، نشوف لو فيه ترجمة AI محفوظة للفيلم ده
    if (!(item.subs && item.subs.length)) this._loadAiSubs(item, token);

    // rotation / mirror remembered per file
    this.rot = 0; this.flip = false;
    try {
      const tr = this.ctx.transforms ? await this.ctx.transforms.get(item.id) : null;
      if (token !== this._loadToken) return;
      if (tr) { this.rot = Number(tr.r) || 0; this.flip = !!tr.f; }
    } catch (e) {}
    this._applyTransform();

    // resume position
    const pos = await this.ctx.positions.get(item.id);
    if (token !== this._loadToken) return;
    const d = item.duration || this.video.duration || 0;
    if (pos && pos.t > 5 && (!d || pos.t < d - 8) && this.settings.resumeMode !== 'off') {
      const apply = () => { try { this.video.currentTime = pos.t; } catch (e) {} };
      if (this.settings.resumeMode === 'auto') {
        apply();
        this.toast(`بيكمّل من ${fmtTime(pos.t)}`, 'من الأول', () => { this.video.currentTime = 0; });
      } else {
        this.toast(`كنت واقف عند ${fmtTime(pos.t)}`, 'كمّل', () => { apply(); this.video.play().catch(() => {}); });
      }
    }
    this.play();
  }

  close() {
    if (this._detached) this.reattach();
    const v = this.video;
    if (this.item) this._persist(v.currentTime, v.duration || 0, true);
    this._loadToken++;
    v.pause();
    v.removeAttribute('src');
    v.load();
    if (this.objUrl) { URL.revokeObjectURL(this.objUrl); this.objUrl = null; }
    this.root.hidden = true;
    this.rot = 0; this.flip = false;
    this.video.style.transform = '';
    this.video.style.width = ''; this.video.style.height = '';
    this.video.style.position = ''; this.video.style.left = ''; this.video.style.top = '';
    this.video.style.maxWidth = ''; this.video.style.maxHeight = '';
    this.closeMenu();
    document.body.style.overflow = '';
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    this.item = null;
    this.ctx.onExit && this.ctx.onExit();
  }

  /* ------------------------------ playback ------------------------------ */
  play() { this.video.play().catch(() => {}); }
  toggle() { if (this.video.paused) this.play(); else this.video.pause(); }
  seekBy(n) { const d = this.video.duration || 0; if (d) this.video.currentTime = Math.min(d - 0.2, Math.max(0, this.video.currentTime + n)); }

  step(dir) {
    const n = this.index + dir;
    if (n < 0 || n >= this.list.length) { this.toast(dir > 0 ? 'دي آخر حاجة في القائمة' : 'دي أول حاجة في القائمة'); return; }
    this.ctx.onStep && this.ctx.onStep(n);
  }

  async _onEnded() {
    if (this.item) await this.ctx.positions.set(this.item.id, 0, this.video.duration || 0, true);
    if (this.settings.autoNext && this.index + 1 < this.list.length) {
      this.ctx.onStep && this.ctx.onStep(this.index + 1);
    } else {
      this._paintPlay(false);
      this.toast('خلص الفيلم');
    }
  }

  _onError() {
    const ext = (this.item && this.item.ext || '').toUpperCase();
    this.toast(`المتصفح مش قادر يشغّل ${ext || 'الملف'} ده`, 'رجوع', () => this.close());
  }

  _persist(t, d, force) {
    if (!this.item) return;
    if (!d) return;
    if (!force && (t < 2 || t > d - 5)) return;
    this.ctx.positions.set(this.item.id, t, d, false);
  }

  /* ------------------------------ volume ------------------------------ */
  _ensureAudio() {
    if (this.audio) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    try {
      this.audio = new AC();
      this.srcNode = this.audio.createMediaElementSource(this.video);
      this.gainNode = this.audio.createGain();
      this.srcNode.connect(this.gainNode);
      this.gainNode.connect(this.audio.destination);
    } catch (e) { this.audio = null; this.gainNode = null; }
  }

  setVolume(pct) {
    const max = this.settings.maxBoost || 300;
    pct = Math.max(0, Math.min(max, pct));
    const vol = $('#vol', this.root);
    if (vol.value !== String(pct)) vol.value = String(pct);
    $('#volTxt', this.root).textContent = Math.round(pct) + '%';
    this.level = pct;
    this.applyVolume();
  }

  applyVolume() {
    const pct = this.level == null ? 100 : this.level;
    const gain = this.muted ? 0 : pct / 100;
    if (this.gainNode && this.audio) {
      if (this.audio.state === 'suspended') this.audio.resume().catch(() => {});
      this.gainNode.gain.value = Math.min(4, gain);
      this.video.volume = 1;
    } else {
      this.video.volume = Math.min(1, gain);
    }
    this.video.muted = this.muted;
    $('#pMute', this.root).innerHTML = ICON[this.muted ? 'mute' : 'vol'];
  }

  toggleMute() { this.muted = !this.muted; this.applyVolume(); }

  /* ------------------------------ subtitles ------------------------------ */
  async _loadSidecarSubs(item) {
    const tracks = (item.subs || []);
    if (!tracks.length) { this.cues = []; this.subView.setCues([]); this.subName = ''; return; }
    try {
      const f = await tracks[0].getFile();
      const text = await f.text();
      this.cues = parseSubtitles(text);
      this.subName = tracks[0].label || f.name;
      this.subView.setCues(this.cues);
      this.subOn = true;
      this.subsEl.style.display = '';
    } catch (e) { /* ignore */ }
  }

  async _loadAiSubs(item, token) {
    try {
      const rec = await getCache(item);
      if (!rec || (token && token !== this._loadToken) || !this.item || this.item.id !== item.id) return;
      this.cues = rec.cues;
      this.subView.setCues(rec.cues);
      this.subName = 'ترجمة الـAI';
      this.subOn = true;
      this._aiCached = true;
      this._scaleSubs();
      this.subsEl.style.display = '';
    } catch (e) { /* ignore */ }
  }

  _aiShow(txt) {
    const bar = $('#aiBar', this.root);
    if (!bar) return;
    bar.hidden = false;
    bar.classList.remove('done');
    $('#aiTxt', bar).textContent = txt;
  }
  _aiDone(txt) {
    const bar = $('#aiBar', this.root);
    if (!bar) return;
    $('#aiTxt', bar).textContent = txt;
    bar.classList.add('done');
    clearTimeout(this._aiTimer);
    this._aiTimer = setTimeout(() => { bar.hidden = true; }, 4000);
  }
  _aiHide() {
    const bar = $('#aiBar', this.root);
    if (bar) bar.hidden = true;
  }

  async startAi() {
    if (!this.item) return;
    this.closeMenu();
    const key = await getKey();
    if (!key) {
      this.toast('حط مفتاح Gemini الأول من الإعدادات', 'الإعدادات', () => { this.close(); $('#drawer').hidden = false; });
      return;
    }
    if (this._aiAbort) return;
    const item = this.item;
    this._aiAbort = new AbortController();
    this._aiShow('بجهّز الصوت…');
    const t0 = performance.now();
    try {
      let firstShown = false;
      const rec = await translateItem(item, {
        signal: this._aiAbort.signal,
        onPartial: (cues) => {
          if (!this.item || this.item.id !== item.id || !cues.length) return;
          this.cues = cues;
          this.subView.setCues(cues);
          this.subName = 'ترجمة الـAI';
          this.subOn = true;
          this.subsEl.style.display = '';
          this._scaleSubs();
          if (!firstShown) { firstShown = true; this.toast('الترجمة بدأت تظهر'); }
        },
        onProgress: (o) => {
          if (!this.item || this.item.id !== item.id) return;
          const secs = Math.round(performance.now() - t0) / 1000;
          if (o.phase === 'extract') this._aiShow(`بفك صوت الفيلم… ${Math.min(100, o.done || 0)}%`);
          else if (o.phase === 'send') this._aiShow(`بترجم بالـAI… جزء ${o.done} من ${o.total} — ${Math.round(secs)} ثانية`);
          else if (o.phase === 'done') this._aiShow(`خلصت ${o.done} سطر`);
        },
      });
      if (!this.item || this.item.id !== item.id) return;
      this.cues = rec.cues;
      this.subView.setCues(rec.cues);
      this.subName = 'ترجمة الـAI';
      this.subOn = true;
      this.subsEl.style.display = '';
      this._scaleSubs();
      const mins = Math.round((rec.seconds || 0) / 68);
      this._aiCached = true;
      this._aiDone(`الترجمة جاهزة (${rec.cues.length} سطر لـ${mins} دقيقة)`);
    } catch (e) {
      if (e && e.name === 'AbortError') { this._aiHide(); this.toast('اتلغت الترجمة'); return; }
      const msg = String((e && e.message) || '');
      let why = 'الترجمة وقفت';
      if (e && e.code === 'no-key') why = 'حط مفتاح Gemini من الإعدادات';
      else if (/:429/.test(msg)) why = 'الحد المجاني خلص مؤقتًا — جرّب بعد شوية';
      else if (/:503/.test(msg)) why = 'خدمة الترجمة مشغولة دلوقتي — جرّب تاني بعد دقيقة';
      else if (e && e.google) why = 'جوجل: ' + e.google.slice(0, 120);
      else if (/:40[013]/.test(msg)) why = 'المفتاح مش مقبول — راجع المفتاح في الإعدادات';
      else if (/no-audio/.test(msg)) why = 'الملف ده مفيهوش صوت';
      else if (/no-webcodecs|no-mp4box/.test(msg)) why = 'المتصفح ده مش قادر يفك صوت الملف ده';
      else if (/decode:|mp4:/.test(msg)) why = 'مش قادر أقرأ صوت الملف ده (جرّب MP4)';
      this._aiHide();
      this.toast(why);
      console.warn('[ai]', String((e && e.message) || e).slice(0, 300));
    } finally {
      this._aiAbort = null;
    }
  }

  async _setSubsFromFile(file) {
    const text = await file.text();
    this.cues = parseSubtitles(text);
    this.subName = file.name;
    this.subView.setCues(this.cues);
    this.subOn = true;
    if (!this.cues.length) this.toast('ملف الترجمة فاضي أو مش مفهوم');
  }

  toggleSubs() {
    this.subOn = !this.subOn;
    if (!this.subOn) this.subsEl.textContent = '';
    this.toast(this.subOn ? 'الترجمة شغالة' : 'الترجمة مقفولة');
  }

  applySubStyle() {
    const s = this.settings;
    this.root.style.setProperty('--sub-color', s.subColor || '#fff');
    this.root.style.setProperty('--sub-bg', (Number(s.subBg) || 0) / 100);
    this.root.style.setProperty('--sub-bottom', (Number(s.subBottom) || 8) + '%');
    this._scaleSubs();
  }

  /* ------------------------------ rotate / mirror ------------------------------ */
  _applyTransform() {
    const v = this.video, root = this.root;
    const W = root.clientWidth || window.innerWidth || 0;
    const H = root.clientHeight || window.innerHeight || 0;
    if (!W || !H) return;
    const r = ((Math.round(this.rot / 90) * 90) % 368 + 368) % 368;
    const swap = r === 90 || r === 270;
    // a 90/270 turn swaps the box, so the picture still fits the window whole
    v.style.position = 'absolute';
    v.style.left = '50%';
    v.style.top = '50%';
    v.style.maxWidth = 'none';
    v.style.maxHeight = 'none';
    v.style.width = (swap ? H : W) + 'px';
    v.style.height = (swap ? W : H) + 'px';
    v.style.objectFit = 'contain';
    v.style.transform = `translate(-50%, -50%) rotate(${r}deg)${this.flip ? ' scaleX(-1)' : ''}`;
  }

  rotate(delta) {
    this.rot = ((this.rot + (delta || 90)) % 368 + 368) % 368;
    this._applyTransform();
    this._saveTransform();
    const names = { 0: 'طبيعي', 90: 'مدوّر ٩٠°', 180: 'مدوّر ١٨٠°', 270: 'مدوّر ٢٧٠°' };
    this.toast(`${names[this.rot] || this.rot + '°'}${this.flip ? ' · مرايا' : ''}`);
  }

  toggleFlip() {
    this.flip = !this.flip;
    this._applyTransform();
    this._saveTransform();
    this.toast(this.flip ? 'مرايا أفقية' : 'شيلت المرايا');
  }

  resetTransform() {
    this.rot = 0; this.flip = false;
    this._applyTransform();
    this._saveTransform();
    this.toast('رجّعت الصورة لطبيعتها');
  }

  _saveTransform() {
    if (!this.item || !this.ctx.transforms) return;
    this.ctx.transforms.set(this.item.id, { r: this.rot, f: this.flip });
  }

  _scaleSubs() {
    const h = this.root.clientHeight || window.innerHeight || 800;
    const w = this.root.clientWidth || window.innerWidth || 1200;
    const base = Number(this.settings.subSize) || 44;
    const byH = base * Math.max(0.68, Math.min(1.5, h / 900));
    const byW = w * 0.068;                    // never wider than the window allows
    const px = Math.max(16, Math.round(Math.min(byH, byW)));
    this.root.style.setProperty('--sub-size', px + 'px');
    // keep the band clear of the bottom control bar at any window shape
    const bar = $('.pbar.bottom', this.root);
    const barH = bar ? bar.getBoundingClientRect().height : 0;
    const pref = ((Number(this.settings.subBottom) || 8) / 100) * h;
    this.root.style.setProperty('--sub-bottom', Math.round(Math.max(pref, barH + 10)) + 'px');
  }

  /* ------------------------------ seek thumbnails ------------------------------ */
  _thumbSetup() {
    const tip = $('#thumb', this.root);
    if (!tip) return;
    if (!this._thumbCanvas) {
      this._thumbCanvas = document.createElement('canvas');
      this._thumbCanvas.width = 184; this._thumbCanvas.height = 104;
      this._thumbImg = tip.querySelector('img');
      this._thumbLabel = tip.querySelector('span');
    }
    if (!this._thumbVideo) {
      const tv = document.createElement('video');
      tv.muted = true; tv.playsInline = true; tv.preload = 'auto';
      this._thumbVideo = tv;
      tv.addEventListener('seeked', () => {
        this._thumbBusy = false;
        try {
          const g = this._thumbCanvas.getContext('2d');
          g.drawImage(tv, 0, 0, this._thumbCanvas.width, this._thumbCanvas.height);
          this._thumbImg.src = this._thumbCanvas.toDataURL('image/jpeg', 0.6);
          this._thumbReady = true;
        } catch (e) {}
        if (this._thumbPending != null) { const t = this._thumbPending; this._thumbPending = null; this._thumbSeek(t); }
      });
    }
    this._thumbVideo.src = this.objUrl;
    this._thumbReady = false;
  }

  _thumbSeek(t) {
    const tv = this._thumbVideo;
    if (!tv || !isFinite(t)) return;
    if (this._thumbBusy) { this._thumbPending = t; return; }
    this._thumbBusy = true;
    try { tv.currentTime = t; } catch (e) { this._thumbBusy = false; }
  }

  _thumbMove(ev) {
    const seek = $('#seek', this.root);
    const tip = $('#thumb', this.root);
    const d = this.video.duration || 0;
    if (!tip || !d) return;
    const r = seek.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width));
    const t = ratio * d;
    tip.hidden = false;
    const half = (tip.offsetWidth || 184) / 2;
    const x = Math.min(r.width - half, Math.max(half, ev.clientX - r.left));
    tip.style.left = x + 'px';
    this._thumbLabel.textContent = fmtTime(t);
    const last = this._thumbLast || 0;
    if (Math.abs(t - last) > d / 400) { this._thumbLast = t; this._thumbSeek(t); }
  }

  _thumbHide() {
    const tip = $('#thumb', this.root);
    if (tip) tip.hidden = true;
  }

  /* ------------------------------ ui painting ------------------------------ */
  _paintPlay(playing) {
    $('#pPlay', this.root).innerHTML = ICON[playing ? 'pause' : 'play'];
    $('#pBig', this.root).innerHTML = ICON[playing ? 'pause' : 'play'];
    $('#pBig', this.root).classList.toggle('hide', playing);
    if (this._detached) this._outPaint();
  }

  _paintFav() {
    const on = this.item && this.ctx.favourites.has(this.item.id);
    $('#pFav', this.root).innerHTML = ICON[on ? 'starOn' : 'star'];
    $('#pFav', this.root).style.color = on ? 'var(--gold)' : '';
  }

  _paintProgress(t, d) {
    const pct = d ? Math.min(100, (t / d) * 100) : 0;
    $('#seekFill', this.root).style.width = pct + '%';
    $('#seekKnob', this.root).style.insetInlineStart = pct + '%';
    $('#tCur', this.root).textContent = fmtTime(t);
    if (this._detached) this._outTimes(t);
  }

  _paintBuffer() {
    const v = this.video;
    const d = v.duration || 0;
    if (!d || !v.buffered.length) return;
    const end = v.buffered.end(v.buffered.length - 1);
    $('#seekBuf', this.root).style.width = Math.min(100, (end / d) * 100) + '%';
  }

  _autoHide() {
    clearTimeout(this._hideTimer);
    if (this._chromePin === 'hidden') { this.root.classList.add('idle'); return; }   // V خبّى الشريط بإيده
    this.root.classList.remove('idle');
    if (this._chromePin === 'shown') return;                                          // V ظبّت الشريط ظاهر
    if (this.video.paused) return;
    this._hideTimer = setTimeout(() => { if (!this.video.paused && this._chromePin !== 'shown') this.root.classList.add('idle'); }, 2680);
  }

  /* V: شريط المشغّل يختفي ويظهر */
  toggleChrome() {
    const hidden = this.root.classList.contains('idle');
    this._chromePin = hidden ? 'shown' : 'hidden';
    clearTimeout(this._hideTimer);
    this.root.classList.toggle('idle', !hidden);
    this.toast(this._chromePin === 'hidden' ? 'الشريط اتخبّى (V يرجّعه)' : 'الشريط ظهر (V يخبّيه)');
  }

  toggleFull() {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else this.root.requestFullscreen().catch(() => {});
  }

  toast(msg, actionLabel, action) {
    const el = $('#pToast', this.root);
    el.innerHTML = '';
    const s = document.createElement('span'); s.textContent = msg; el.appendChild(s);
    if (actionLabel) {
      const b = document.createElement('button'); b.textContent = actionLabel;
      b.onclick = () => { el.hidden = true; action && action(); };
      el.appendChild(b);
    }
    el.hidden = false;
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => { el.hidden = true; }, actionLabel ? 8000 : 3200);
  }

  /* ------------------------------ menus ------------------------------ */
  closeMenu() { if (this._menuEl) { this._menuEl.remove(); this._menuEl = null; } }

  _menu(anchor, build) {
    this.closeMenu();
    const m = document.createElement('div');
    m.className = 'pmenu';
    build(m);
    this.root.appendChild(m);
    const r = anchor.getBoundingClientRect();
    m.style.left = Math.max(12, Math.min(window.innerWidth - m.offsetWidth - 12, r.left)) + 'px';
    m.style.bottom = Math.max(12, window.innerHeight - r.top + 10) + 'px';
    this._menuEl = m;
    setTimeout(() => {
      const off = (ev) => { if (!m.contains(ev.target)) { this.closeMenu(); document.removeEventListener('pointerdown', off); } };
      document.addEventListener('pointerdown', off);
    }, 10);
    return m;
  }

  _item(m, label, on, opts = {}) {
    const b = document.createElement('button');
    b.className = 'item' + (opts.on ? ' on' : '');
    b.innerHTML = `${opts.icon || ''}<span>${esc(label)}</span>${opts.hint ? `<b style="margin-inline-start:auto;color:var(--dim);font-weight:500">${esc(opts.hint)}</b>` : ''}`;
    b.onclick = () => { on(); };
    m.appendChild(b);
    return b;
  }

  _slider(m, label, min, max, step, val, unit, onInput) {
    const row = document.createElement('div');
    row.className = 'row';
    const l = document.createElement('label'); l.textContent = label;
    const i = document.createElement('input'); i.type = 'range'; i.min = min; i.max = max; i.step = step; i.value = val;
    const o = document.createElement('b'); o.textContent = val + unit;
    i.oninput = () => { o.textContent = i.value + unit; onInput(Number(i.value)); };
    row.append(l, i, o);
    m.appendChild(row);
  }

  speedMenu(anchor) {
    this._menu(anchor, (m) => {
      const h = document.createElement('h4'); h.textContent = 'سرعة التشغيل'; m.appendChild(h);
      SPEEDS.forEach((s) => this._item(m, s === 1 ? 'عادي (1×)' : s + '×', () => {
        this.video.playbackRate = s;
        const sp = $('#pSpeed', this.root); if (sp) sp.textContent = s === 1 ? '1×' : s + '×';
        this.closeMenu();
      }, { on: Math.abs(this.video.playbackRate - s) < 0.01 }));
    });
  }

  moreMenu(anchor) {
    this._menu(anchor, (m) => {
      const h = document.createElement('h4'); h.textContent = 'خيارات'; m.appendChild(h);
      this._item(m, 'الترجمة', () => { const b = $('#pSubs', this.root); this.subsMenu(b); }, { icon: ICON.subs, on: this.subOn });
      if (this.item && !((this.item.subs || []).length) && this.settings.aiOn !== false) {
        this._item(m, this._aiCached ? 'ترجمة الـAI (محفوظة)' : 'ترجمة تلقائية بالـAI', () => {
          if (this._aiCached) { this.closeMenu(); this._loadAiSubs(this.item); this.toast('شغّلت ترجمة الـAI المحفوظة'); }
          else this.startAi();
        }, { icon: ICON.subs, hint: 'Gemini' });
      }
      this._item(m, 'سرعة التشغيل', () => { const b = $('#pSpeed', this.root); this.speedMenu(b); }, { icon: ICON.play, hint: (this.video.playbackRate || 1) + '×' });
      this._item(m, 'شاشة تانية / تلفزيون', () => { const b = $('#pScreen', this.root); this.screenMenu(b); }, { icon: ICON.screen });
      this._item(m, 'نافذة عائمة (PiP)', () => { this.nativePip(); this.closeMenu(); }, { icon: ICON.pip });
      const fav = this.item && this.ctx.favourites.has(this.item.id);
      this._item(m, fav ? 'شيل من المفضلة' : 'ضيف للمفضلة', () => { if (this.item) { this.ctx.favourites.toggle(this.item.id); this._paintFav(); } this.closeMenu(); }, { icon: ICON[fav ? 'starOn' : 'star'], on: fav });
      const hr = document.createElement('hr'); m.appendChild(hr);
      this._item(m, 'تدوير ٩٠°', () => { this.rotate(90); this.closeMenu(); }, { icon: ICON.rotate, hint: 'R' });
      this._item(m, 'مرايا أفقية', () => { this.toggleFlip(); this.closeMenu(); }, { icon: ICON.flip, hint: 'H' });
      this._item(m, 'رجوع الصورة لطبيعتها', () => { this.resetTransform(); this.closeMenu(); }, { hint: '0' });
    });
  }

  subsMenu(anchor) {
    this._menu(anchor, (m) => {
      const h = document.createElement('h4'); h.textContent = 'الترجمة'; m.appendChild(h);
      this._item(m, this.subOn ? 'اقفل الترجمة' : 'شغّل الترجمة', () => { this.toggleSubs(); this.closeMenu(); }, { on: this.subOn });
      const tracks = (this.item && this.item.subs) || [];
      tracks.forEach((t, i) => {
        this._item(m, t.label || t.name, async () => {
          const f = await t.getFile();
          await this._setSubsFromFile(f);
          this.closeMenu();
        }, { hint: i === 0 ? 'تلقائي' : '' });
      });
      this._item(m, 'اختار ملف ترجمة من الجهاز…', () => { this.closeMenu(); this.subFileInput && this.subFileInput.click(); });
      const hrAi = document.createElement('hr'); m.appendChild(hrAi);
      if (this.settings.aiOn !== false) this._item(m, 'ترجمة تلقائية بالـAI', () => { this.startAi(); },
        { icon: ICON.subs, hint: 'Gemini' });
      const hasAi = !!(this.item && this._aiCached);
      if (hasAi) this._item(m, 'امسح ترجمة الـAI المحفوظة', async () => {
        this.closeMenu();
        await clearCache(this.item);
        this._aiCached = false;
        this.toast('امسحت ترجمة الـAI');
      });
      const hr = document.createElement('hr'); m.appendChild(hr);
      const h2 = document.createElement('h4'); h2.textContent = 'شكل الترجمة'; m.appendChild(h2);
      this._slider(m, 'الحجم', 22, 84, 2, this.settings.subSize, 'px', (v) => { this.settings.subSize = v; this.applySubStyle(); this.ctx.saveSettings(); });
      this._slider(m, 'الارتفاع', 2, 28, 1, this.settings.subBottom, '%', (v) => { this.settings.subBottom = v; this.applySubStyle(); this.ctx.saveSettings(); });
      this._slider(m, 'سواد الخلفية', 0, 100, 5, this.settings.subBg, '%', (v) => { this.settings.subBg = v; this.applySubStyle(); this.ctx.saveSettings(); });
    });
  }

  async screenMenu(anchor) {
    const m = this._menu(anchor, (mm) => {
      const h = document.createElement('h4'); h.textContent = 'الشاشة التانية'; mm.appendChild(h);
      const load = document.createElement('div'); load.className = 'row'; load.textContent = 'بشوف الشاشات…'; mm.appendChild(load);
      (async () => {
        let screens = null;
        if ('getScreenDetails' in window) {
          try { const d = await window.getScreenDetails(); screens = d.screens; } catch (e) { screens = null; }
        }
        load.remove();
        if (screens && screens.length > 1) {
          screens.forEach((s, i) => {
            this._item(mm, `الشاشة ${i + 1} — ${s.width}×${s.height}`, () => { this.detach('screen', s); this.closeMenu(); },
              { hint: s.isPrimary ? 'الرئيسية' : (s.isInternal ? 'اللابتوب' : 'خارجية') });
          });
        } else {
          this._item(mm, 'افتح نافذة تانية وأنا هسحبها بنفسي', () => { this.detach('pip'); this.closeMenu(); });
          if (!screens) {
            const n = document.createElement('div'); n.className = 'row';
            n.innerHTML = '<label style="line-height:1.6">لو عايز البرنامج ينقل الصورة لوحده، لازم تسمح بمعرفة الشاشات من إعدادات المتصفح.</label>';
            mm.appendChild(n);
          }
        }
        const hr = document.createElement('hr'); mm.appendChild(hr);
        this._item(mm, 'نافذة عائمة (PiP)', () => { this.nativePip(); this.closeMenu(); }, { icon: ICON.pip });
      })();
    });
  }

  /* ------------------------------ second window ------------------------------ */
  async nativePip() {
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else await this.video.requestPictureInPicture();
    } catch (e) { this.toast('النافذة العائمة مش متاحة هنا'); }
  }

  async detach(kind, screen) {
    if (this._detached) { try { this._detached.win.focus(); } catch (e) {} return; }
    const cssUrl = new URL('styles.css?v=35', location.href).href;
    let win = null;
    try {
      if (kind === 'pip' && 'documentPictureInPicture' in window) {
        win = await documentPictureInPicture.requestWindow({ width: 1000, height: 680 });
        const doc = win.document;
        const link = doc.createElement('link'); link.rel = 'stylesheet'; link.href = cssUrl;
        doc.head.appendChild(link);
        doc.documentElement.lang = 'ar'; doc.documentElement.dir = 'rtl';
        doc.body.className = 'out';
        const stage = doc.createElement('div'); stage.id = 'outstage';
        const bar = doc.createElement('div'); bar.id = 'outbar';
        doc.body.append(stage, bar);
      } else {
        const w = screen ? Math.min(1680, screen.availWidth || 1280) : 1280;
        const h = screen ? Math.min(900, screen.availHeight || 720) : 720;
        const left = screen ? Math.round((screen.availLeft || 0) + ((screen.availWidth || w) - w) / 2) : 80;
        const top = screen ? Math.round((screen.availTop || 0) + ((screen.availHeight || h) - h) / 2) : 80;
        win = window.open('', 'mishkat-out', `popup=1,width=${w},height=${h},left=${left},top=${top}`);
        if (!win) { this.toast('المتصفح منع فتح النافذة', 'جرّب النافذة العائمة', () => this.nativePip()); return; }
        const doc = win.document;
        doc.open();
        doc.write(`<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>${esc((this.item && this.item.title) || 'المِشكاة')}</title><link rel="stylesheet" href="${cssUrl}"></head><body class="out"><div id="outstage"></div><div id="outbar"></div></body></html>`);
        doc.close();
      }
    } catch (e) { this.toast('مش قادر أفتح نافذة تانية'); return; }

    const doc = win.document;
    const stage = doc.getElementById('outstage');
    const bar = doc.getElementById('outbar');
    this._detached = { win, doc, stage, bar };
    stage.appendChild(this.video);
    stage.appendChild(this.subsEl);

    bar.innerHTML = `
      <button class="btn" data-a="play">${ICON.play}</button>
      <span class="times" data-t="cur">0:00</span>
      <input type="range" min="0" max="1000" value="0" data-a="seek">
      <span class="times" data-t="dur">0:00</span>
      <button class="btn" data-a="subs">${ICON.subs}</button>
      <button class="btn" data-a="full">${ICON.full}</button>
      <button class="btn" data-a="back">رجّع للبرنامج</button>`;
    const q = (s) => doc.querySelector(s);
    q('[data-a="play"]').onclick = () => this.toggle();
    q('[data-a="subs"]').onclick = () => this.toggleSubs();
    q('[data-a="back"]').onclick = () => this.reattach();
    q('[data-a="full"]').onclick = () => { try { doc.documentElement.requestFullscreen().catch(() => {}); } catch (e) {} };
    const seek = q('[data-a="seek"]');
    seek.oninput = () => { const d = this.video.duration || 0; if (d) this.video.currentTime = (Number(seek.value) / 1000) * d; };
    doc.addEventListener('mousemove', () => { doc.body.classList.remove('idle'); clearTimeout(this._outIdle); this._outIdle = setTimeout(() => doc.body.classList.add('idle'), 2680); });

    this.root.classList.add('detached');
    this.video.play().catch(() => {});
    this._outPaint();
    try { win.addEventListener('pagehide', () => this.reattach()); } catch (e) {}
    try { if (screen) { win.moveTo && win.moveTo(Math.round(screen.availLeft || 0), Math.round(screen.availTop || 0)); } } catch (e) {}
  }

  _outPaint() {
    if (!this._detached) return;
    const b = this._detached.bar && this._detached.bar.querySelector('[data-a="play"]');
    if (b) b.innerHTML = ICON[this.video.paused ? 'play' : 'pause'];
  }

  _outTimes(t) {
    if (!this._detached) return;
    const d = this._detached.doc;
    const cur = d.querySelector('[data-t="cur"]'), dur = d.querySelector('[data-t="dur"]'), seek = d.querySelector('[data-a="seek"]');
    const now = t == null ? this.video.currentTime : t;
    const total = this.video.duration || 0;
    if (cur) cur.textContent = fmtTime(now);
    if (dur) dur.textContent = fmtTime(total);
    if (seek && total) seek.value = String(Math.round((now / total) * 1000));
  }

  reattach() {
    if (!this._detached) return;
    const { win } = this._detached;
    this._detached = null;
    this.root.insertBefore(this.video, this.root.firstChild);
    this.root.insertBefore(this.subsEl, this.video.nextSibling);
    this.root.classList.remove('detached');
    try { win.close(); } catch (e) {}
    this.video.play().catch(() => {});
  }
}
