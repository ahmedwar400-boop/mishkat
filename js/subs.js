// SRT / VTT parsing + overlay rendering
function toSec(s) {
  const m = s.trim().match(/(\d{1,2}):(\d{1,2}):(\d{1,2})[,.](\d{1,3})/) || s.trim().match(/(\d{1,2}):(\d{1,2})[,.](\d{1,3})/);
  if (!m) return null;
  if (m.length === 5) return (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]) + (+m[4].padEnd(3, '0')) / 1000;
  return (+m[1]) * 60 + (+m[2]) + (+m[3].padEnd(3, '0')) / 1000;
}

function clean(line) {
  return line
    .replace(/<[^>]*>/g, '')
    .replace(/\{\\[^}]*\}/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .trim();
}

export function parseSubtitles(text) {
  const out = [];
  if (!text) return out;
  const body = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/^WEBVTT[^\n]*\n/, '');
  for (const block of body.split(/\n{2,}/)) {
    const lines = block.split('\n').filter((l) => l.trim() !== '');
    if (!lines.length) continue;
    const i = lines.findIndex((l) => l.includes('-->'));
    if (i < 0) continue;
    const [a, b] = lines[i].split('-->');
    const start = toSec((a || '').trim());
    const bTrim = (b || '').trim();
    const end = toSec(bTrim.split(/\s+/)[0] || '');
    if (start == null || end == null || end <= start) continue;
    const txt = lines.slice(i + 1).map(clean).filter(Boolean).join('\n');
    if (!txt) continue;
    out.push({ start, end, text: txt });
  }
  out.sort((x, y) => x.start - y.start);
  return out;
}

export class SubtitleView {
  constructor(el) {
    this.el = el;
    this.cues = [];
    this._cur = -1;
    this._key = '';
  }
  setCues(cues) {
    this.cues = cues || [];
    this._cur = -1;
    this._key = '';
    this.el.textContent = '';
  }
  update(t) {
    if (!this.cues.length) return;
    let lo = 0, hi = this.cues.length - 1, hit = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const c = this.cues[mid];
      if (t < c.start) hi = mid - 1;
      else if (t > c.end) lo = mid + 1;
      else { hit = mid; break; }
    }
    if (hit === this._cur) return;
    this._cur = hit;
    if (hit < 0) { this.el.textContent = ''; return; }
    const txt = this.cues[hit].text;
    if (txt === this._key) return;
    this._key = txt;
    this.el.textContent = '';
    txt.split('\n').forEach((line, i) => {
      if (i) this.el.appendChild(document.createElement('br'));
      this.el.appendChild(document.createTextNode(line));
    });
  }
  clear() { this.setCues([]); }
}
