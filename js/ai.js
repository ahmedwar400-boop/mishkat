// ترجمة تلقائية بالـAI (Gemini): بنفك الصوت من الفيديو هنا في المتصفح،
// بنقسّمه أجزاء صغيرة، ونبعت كل جزء لجوجل، والنتيجة بتتحفظ لكل فيلم مرة واحدة.
// المفتاح بيتخزن في المتصفح بس (IndexedDB) وعمره ما بيتحط في الكود ولا بيتبعت لحد غير جوجل.
import { kvGet, kvSet, kvDel } from './db.js?v=68';

const KEY_ID = 'ai:key';
const MODEL_ID = 'ai:model';
const DEFAULT_MODEL = 'gemini-3.6-flash';
const SAMPLE_RATE = 16800;
const CHUNK_SEC = 210;                       // ≈ ٣.٥ دقيقة في الطلب الواحد (حوالي ٧ ميجا WAV)
const FIRST_SEC = 55;                        // أول جزء صغير عشان أول ترجمة تظهر بسرعة
const SLICE = 4 << 20;                       // بنقرأ الملف ٤ ميجا كل مرة
const API = 'https://generativelanguage.googleapis.com/v1beta/models/';

export const MODELS = [
  ['gemini-3.6-flash', 'فلاش ٣.٦ (المجرب والشغال)'],
  ['gemini-3.8-flash', 'فلاش ٣.٨ (أحدث)'],
  ['gemini-transcribe-1', 'ترانسكرايب ١'],
];

/* --------------------------------- المفتاح والإعدادات --------------------------------- */
export async function getKey() { return (await kvGet(KEY_ID)) || ''; }
// المفتاح بيتنضف من أي مسافات أو أسطر جديدة، وبنتأكد إن شكله معقول قبل ما نحفظه
export function cleanKey(v) { return String(v == null ? '' : v).replace(/\s+/g, ''); }

export function checkKeyFormat(raw) {
  const k = cleanKey(raw);
  if (!k) return { ok: false, key: k, reason: 'فاضي' };
  if (k.length < 20) return { ok: false, key: k, reason: 'قصير أوي (' + k.length + ' حرف) — المفتاح عادة ٣٩ حرف أو أكتر' };
  if (k.length > 200) return { ok: false, key: k, reason: 'طويل أوي (' + k.length + ' حرف) — شكله مش مفتاح' };
  if (!/^(AIza|AQ\.)/.test(k)) return { ok: false, key: k, reason: 'مش بيبدأ بـ AIza أو AQ. — اتأكد إنه مفتاح API من AI Studio مش باسورد' };
  if (/[^A-Za-z0-9._\-]/.test(k)) return { ok: false, key: k, reason: 'فيه رموز غريبة — غالبًا اتحفظ ناقص أو معاه حاجة تانية' };
  return { ok: true, key: k, reason: '' };
}

export async function saveKey(v) { return kvSet(KEY_ID, cleanKey(v)); }
export async function clearKey() { return kvDel(KEY_ID); }
export async function getModel() { return (await kvGet(MODEL_ID)) || DEFAULT_MODEL; }
export async function saveModel(v) { return kvSet(MODEL_ID, v || DEFAULT_MODEL); }

/* --------------------------------- الكاش لكل فيلم --------------------------------- */
function cacheId(item) { return 'ai:' + item.id + ':' + (item.size || 0) + ':' + (item.mtime || 0); }
export async function getCache(item) {
  const rec = await kvGet(cacheId(item));
  return rec && Array.isArray(rec.cues) && rec.cues.length ? rec : null;
}
export async function clearCache(item) {
  const cid = cacheId(item);
  const rec = await kvGet(cid);
  await kvDel(cid);
  if (rec && rec.chunks) for (let i = 0; i < rec.chunks; i++) await kvDel('ai:chunk:' + cid + ':' + i);
}

/* --------------------------------- أدوات صوت --------------------------------- */
function wavHeader(dataLen, sampleRate) {
  const h = new ArrayBuffer(44), v = new DataView(h);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + dataLen, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, dataLen, true);
  return new Uint8Array(h);
}

function toWav(samples) {
  const out = new Uint8Array(44 + samples.length * 2);
  out.set(wavHeader(samples.length * 2, SAMPLE_RATE), 0);
  const dv = new DataView(out.buffer);
  for (let i = 0; i < samples.length; i++) {
    let s = samples[i];
    if (s > 1) s = 1; else if (s < -1) s = -1;
    dv.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return out;
}

class Down {
  constructor(src, dst) {
    this.step = src / dst;
    this.buf = new Float32Array(0);
    this.pos = 0;
  }
  push(inp) {
    if (this.step === 1) return inp;
    const buf = new Float32Array(this.buf.length + inp.length);
    buf.set(this.buf); buf.set(inp, this.buf.length);
    const n = Math.max(0, Math.floor((buf.length - 1 - this.pos) / this.step) + 1);
    const out = new Float32Array(n);
    let p = this.pos;
    for (let i = 0; i < n; i++) {
      const j = Math.floor(p), f = p - j;
      out[i] = buf[j] * (1 - f) + (buf[j + 1] || 0) * f;
      p += this.step;
    }
    const cut = Math.min(Math.floor(p), buf.length);
    this.buf = buf.slice(cut);
    this.pos = p - cut;
    return out;
  }
}

function mono(audioData) {
  const ch = audioData.numberOfChannels;
  const n = audioData.numberOfFrames;
  const out = new Float32Array(n);
  if (ch === 1) {
    audioData.copyTo(out, { planeIndex: 0, format: 'f32-planar' });
    return out;
  }
  const tmp = new Float32Array(n);
  for (let c = 0; c < ch; c++) {
    audioData.copyTo(tmp, { planeIndex: c, format: 'f32-planar' });
    for (let i = 0; i < n; i++) out[i] += tmp[i] / ch;
  }
  return out;
}

/* --------------------------------- فك الصوت من MP4 (WebCodecs) --------------------------------- */
function aacConfig(info) {
  const t = info.audioTracks && info.audioTracks[0];
  if (!t) return null;
  const entry = t.trak && t.trak.mdia && t.trak.mdia.minf &&
    t.trak.mdia.minf.stbl && t.trak.mdia.minf.stbl.stsd && t.trak.mdia.minf.stbl.stsd.entries[0];
  let description;
  const esds = entry && entry.esds;
  if (esds && esds.esd && esds.esd.descs) {
    for (const d of esds.esd.descs) if (d.tag === 0x05 && d.data) description = d.data;
  }
  return {
    codec: t.codec,
    sampleRate: t.audio && t.audio.sample_rate,
    numberOfChannels: (t.audio && t.audio.channel_count) || 1,
    description,
    trackId: t.id,
    nbSamples: t.nb_samples,
  };
}

// بيرجّع أجزاء WAV واحدة واحدة عبر onChunk
async function extractMp4(file, { onChunk, onProgress, signal }) {
  const MP4Box = window.MP4Box;
  if (!MP4Box) throw new Error('no-mp4box');
  if (typeof AudioDecoder === 'undefined') throw new Error('no-webcodecs');

  const mp4 = MP4Box.createFile();
  let cfg = null, dec = null, total = 0;
  let samples = [];
  let pcm = [];
  let pcmLen = 0;
  let chunkIndex = 0;
  let chunkStart = 0;
  let resampler = null;
  let decodedSec = 0;

  const chunkLen = (i) => (i === 0 ? FIRST_SEC : CHUNK_SEC);

  const takePcm = (n) => {
    const out = new Float32Array(n);
    let o = 0;
    while (o < n && pcm.length) {
      const head = pcm[0];
      const need = n - o;
      if (head.length <= need) { out.set(head, o); o += head.length; pcm.shift(); }
      else { out.set(head.subarray(0, need), o); pcm[0] = head.subarray(need); o += need; }
    }
    pcmLen -= o;
    return o === n ? out : out.subarray(0, o);
  };

  const flushChunk = async (final) => {
    const need = Math.round(chunkLen(chunkIndex) * SAMPLE_RATE);
    if (!final && pcmLen < need) return;
    if (!pcmLen) return;
    const all = takePcm(Math.min(need, pcmLen));
    if (!all.length) return;
    await onChunk({ index: chunkIndex, start: chunkStart, wav: toWav(all) });
    chunkStart += all.length / SAMPLE_RATE;
    chunkIndex++;
  };

  const pushPcm = async (f32) => {
    if (!f32 || !f32.length) return;
    pcm.push(f32); pcmLen += f32.length;
    decodedSec += f32.length / SAMPLE_RATE;
    if (onProgress) onProgress({ phase: 'extract', seconds: decodedSec, total: Math.min(100, Math.round((offset / file.size) * 100)) });
    while (pcmLen >= Math.round(chunkLen(chunkIndex) * SAMPLE_RATE)) await flushChunk(false);
  };

  mp4.onError = (e) => { throw new Error('mp4:' + (e && e.message)); };
  mp4.onReady = (info) => {
    cfg = aacConfig(info);
    if (!cfg) throw new Error('no-audio');
    total = cfg.nbSamples || 0;
    resampler = new Down(cfg.sampleRate || 48000, SAMPLE_RATE);
    dec = new AudioDecoder({
      output: (data) => {
        const f32 = mono(data);
        data.close();
        const down = resampler.push(f32);
        if (down.length) pending.push(pushPcm(down));
      },
      error: (e) => { throw new Error('decode:' + (e && e.message)); },
    });
    const conf = { codec: cfg.codec, sampleRate: cfg.sampleRate, numberOfChannels: cfg.numberOfChannels };
    if (cfg.description) conf.description = cfg.description;
    dec.configure(conf);
    mp4.setExtractionOptions(cfg.trackId, null, { nbSamples: 200 });
    mp4.start();
  };
  mp4.onSamples = (id, user, list) => { for (const s of list) samples.push(s); };

  const pending = [];
  let offset = 0;
  const drain = async () => {
    if (!samples.length || !dec) return;
    const batch = samples.splice(0, samples.length);
    for (const s of batch) {
      const ts = Math.round((s.cts * 1e6) / s.timescale);
      const dur = Math.round((s.duration * 1e6) / s.timescale);
      dec.decode(new EncodedAudioChunk({ type: 'key', timestamp: ts, duration: dur, data: s.data }));
      while (dec.decodeQueueSize > 12) await new Promise((r) => setTimeout(r, 4));
      if (signal && signal.aborted) throw new DOMException('aborted', 'AbortError');
    }
    while (pending.length) await pending.shift();
  };

  while (offset < file.size) {
    if (signal && signal.aborted) throw new DOMException('aborted', 'AbortError');
    const buf = await file.slice(offset, offset + SLICE).arrayBuffer();
    buf.fileStart = offset;
    offset += SLICE;
    mp4.appendBuffer(buf);
    await drain();
    try { mp4.releaseUsedSamples(cfg ? cfg.trackId : 0, samples.length); } catch (e) {}
    if (onProgress) onProgress({ phase: 'extract', seconds: decodedSec, total: Math.min(100, Math.round((offset / file.size) * 100)) });
  }
  try { mp4.flush(); } catch (e) {}
  await drain();
  if (dec) { try { await dec.flush(); } catch (e) {} }
  while (pending.length) await pending.shift();
  await flushChunk(true);
  try { dec && dec.close(); } catch (e) {}
  return { seconds: decodedSec, chunks: chunkIndex };
}

// احتياطي: نفك الملف كله مرة واحدة (مناسب للملفات اللي مش MP4 أو لو WebCodecs مش موجود)
async function extractDecodeAudioData(file, { onChunk, onProgress, signal }) {
  const ab = await file.arrayBuffer();
  if (signal && signal.aborted) throw new DOMException('aborted', 'AbortError');
  const ac = new OfflineAudioContext(1, 1, SAMPLE_RATE);
  const buf = await ac.decodeAudioData(ab);
  const ch = buf.numberOfChannels, n = buf.length;
  const all = new Float32Array(n);
  for (let c = 0; c < ch; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < n; i++) all[i] += d[i] / ch;
  }
  let index = 0, pos = 0, startSec = 0;
  while (pos < n) {
    if (signal && signal.aborted) throw new DOMException('aborted', 'AbortError');
    const secs = index === 0 ? FIRST_SEC : CHUNK_SEC;
    const len = Math.round(secs * SAMPLE_RATE);
    await onChunk({ index, start: startSec, wav: toWav(all.subarray(pos, Math.min(n, pos + len))) });
    if (onProgress) onProgress({ phase: 'extract', seconds: Math.min(buf.duration, (pos + len) / SAMPLE_RATE), total: Math.min(100, Math.round(((pos + len) / n) * 100)) });
    pos += len; startSec += secs; index++;
  }
  return { seconds: buf.duration, chunks: index };
}

export async function extractAudio(file, opts) {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  const mp4ish = ['mp4', 'm4v', 'mov', 'm4a'].includes(ext);
  try {
    if (mp4ish && window.MP4Box && typeof AudioDecoder !== 'undefined') return await extractMp4(file, opts);
    return await extractDecodeAudioData(file, opts);
  } catch (e) {
    if (e && e.name === 'AbortError') throw e;
    if (mp4ish && e && !/no-audio/.test(e.message)) {
      // جرّب الطريقة الاحتياطية قبل ما نستسلم
      return await extractDecodeAudioData(file, opts);
    }
    throw e;
  }
}

/* --------------------------------- جيميني --------------------------------- */
const PROMPT = (offset, secs) => `You are subtitling a film for an Arabic-speaking viewer.
This audio clip is ${secs.toFixed(1)} seconds long and starts at ${offset.toFixed(1)} seconds into the film.
1) Transcribe the speech, 2) translate it into clear Modern Standard Arabic (فصحى مبسطة) suitable for subtitles.
Rules: skip music, noise and non-speech; keep names and numbers as they are; each subtitle max 42 characters per line, max 2 lines; do not merge two different sentences into one subtitle.
Return ONLY JSON: {"segments":[{"s":0.0,"e":2.4,"t":"النص العربي"}]} where s and e are seconds measured from the START OF THIS CLIP.`;

function b68(bytes) {
  let s = '';
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  return btoa(s);
}

async function callGemini({ model, key, wav, offset, secs, signal, noThinking }) {
  const body = {
    contents: [{ role: 'user', parts: [
      { text: PROMPT(offset, secs) },
      { inline_data: { mime_type: 'audio/wav', data: b68(wav) } },
    ] }],
    generationConfig: {
      temperature: 0.15,
      ...(!noThinking && /flash/.test(model) ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
      responseMimeType: 'application/json',
      responseSchema: {
        type: 'OBJECT',
        properties: {
          segments: {
            type: 'ARRAY',
            items: {
              type: 'OBJECT',
              properties: { s: { type: 'NUMBER' }, e: { type: 'NUMBER' }, t: { type: 'STRING' } },
              required: ['s', 'e', 't'],
            },
          },
        },
        required: ['segments'],
      },
    },
  };
  const url = API + encodeURIComponent(model) + ':generateContent?key=' + encodeURIComponent(key);
  // لو الشبكة علّقت، منستناش للأبد
  const to = new AbortController();
  const timer = setTimeout(() => to.abort(new DOMException('timeout', 'TimeoutError')), 90000);
  const onAbort = () => to.abort();
  if (signal) signal.addEventListener('abort', onAbort, { once: true });
  let r;
  try {
    r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: to.signal });
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
  if (!r.ok) {
    const txt = await r.text().catch(() => '');
    let msg = '', code = '';
    try {
      const j = JSON.parse(txt);
      msg = (j.error && j.error.message) || '';
      code = (j.error && j.error.status) || '';
    } catch (e) { msg = txt.slice(0, 200); }
    const safe = String(msg).replace(/AIza[0-9A-Za-z_\-]{8,}|AQ\.[0-9A-Za-z_.\-]{8,}/g, '[key]');
    const err = new Error('api:' + r.status + ':' + code + ':' + safe.slice(0, 240));
    err.status = r.status;
    err.google = safe;
    err.googleCode = code;
    throw err;
  }
  const j = await r.json();
  const text = ((j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts) || [])
    .map((p) => p.text || '').join('');
  let data = null;
  try { data = JSON.parse(text); } catch (e) {
    const m = text.match(/\{[\s\S]*\}/);
    if (m) { try { data = JSON.parse(m[0]); } catch (e2) {} }
  }
  const segs = (data && data.segments) || [];
  return segs.map((x) => ({
    start: offset + Math.max(0, Number(x.s) || 0),
    end: offset + Math.max(0.4, Number(x.e) || 0),
    text: String(x.t || '').trim(),
  })).filter((x) => x.text && x.end > x.start);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function sendWithRetry(args, tries = 3) {
  // لو موديل وقع أو الشبكة قطعت، بنجرب الموديل اللي بعده
  const chain = [args.model, ...MODELS.map((m) => m[0]).filter((m) => m !== args.model)];
  let last = null;
  for (let i = 0; i < tries; i++) {
    const model = chain[Math.min(i, chain.length - 1)];
    try { return await callGemini({ ...args, model }); }
    catch (e) {
      if (e && e.name === 'AbortError') throw e;
      last = e;
      const st = e && e.status;
      if (st === 400 && /Thinking is not enabled/i.test(String(e.message))) {
        try { return await callGemini({ ...args, model, noThinking: true }); } catch (e2) { last = e2; }
      }
      if (st === 503) { await sleep(3000 * (i + 1)); continue; }
      if (st === 429 || !st) { await sleep(1500 * Math.pow(2, i)); continue; }
      throw e;
    }
  }
  throw last;
}

/* --------------------------------- التشغيل الكامل --------------------------------- */
// onProgress({phase, done, total, seconds, text})
export async function translateItem(item, { onProgress, onPartial, signal } = {}) {
  const key = await getKey();
  if (!key) { const e = new Error('no-key'); e.code = 'no-key'; throw e; }
  const model = await getModel();
  // الوضع المخفي: مفيش أي أثر على الجهاز
  const cid = item.hidden ? 'ai:hidden:' + Date.now() : cacheId(item);
  const report = (o) => { try { onProgress && onProgress(o); } catch (e) {} };

  const cached = item.hidden ? null : await kvGet(cid);
  const doneChunks = new Set();
  if (cached && cached.chunks) {
    for (let i = 0; i < cached.chunks; i++) {
      const c = await kvGet('ai:chunk:' + cid + ':' + i);
      if (c && Array.isArray(c.cues)) doneChunks.add(i);
    }
  }

  const cues = [];
  let sent = 0, planned = 0;
  const queue = [];

  const flush = async (final) => {
    if (!final && queue.length < 1) return;
    const c = queue.shift();
    if (!c) return;
    if (doneChunks.has(c.index)) { report({ phase: 'send', done: sent, total: planned || c.index + 1, skipped: true }); return; }
    if (signal && signal.aborted) throw new DOMException('aborted', 'AbortError');
    const secs = c.wav.length / 2 / SAMPLE_RATE;
    const segs = await sendWithRetry({ model, key, wav: c.wav, offset: c.start, secs, signal });
    if (!item.hidden) await kvSet('ai:chunk:' + cid + ':' + c.index, { cues: segs, at: Date.now() });
    for (const s of segs) cues.push(s);
    sent++;
    if (onPartial && segs.length) {
      const sofar = cues.slice().sort((a, b) => a.start - b.start);
      try { onPartial(sofar); } catch (e) {}
    }
    report({ phase: 'send', done: sent, total: planned || c.index + 1, seconds: c.start });
  };

  const onChunk = async (c) => {
    queue.push(c);
    planned = Math.max(planned, c.index + 1);
    while (queue.length >= 1) await flush(false);
  };

  const dur = item.duration || 0;
  if (dur) planned = Math.ceil(dur / CHUNK_SEC);

  let info = null;
  try {
    const file = await item.getFile();
    info = await extractAudio(file, {
      signal,
      onChunk,
      onProgress: (p) => report({ phase: 'extract', done: p.total || 0, total: 100, seconds: p.seconds, dur: dur || 0 }),
    });
    while (queue.length) await flush(true);
  } finally {
    // مفيش تنظيف خاص
  }

  // لو الطلب مقصوص نص، نجمع اللي اتخزن
  if (!cues.length) {
    for (let i = 0; i < (info ? info.chunks : 0); i++) {
      const c = await kvGet('ai:chunk:' + cid + ':' + i);
      if (c && Array.isArray(c.cues)) for (const s of c.cues) cues.push(s);
    }
  }

  const uniq = [];
  const seen = new Set();
  for (const c of cues.sort((a, b) => a.start - b.start)) {
    const k = Math.round(c.start * 10) + '|' + c.text;
    if (seen.has(k)) continue;
    seen.add(k);
    uniq.push(c);
  }
  const rec = { cues: uniq, model, at: Date.now(), chunks: (info && info.chunks) || planned, seconds: (info && info.seconds) || dur };
  if (!item.hidden) await kvSet(cid, rec);
  report({ phase: 'done', done: uniq.length, total: uniq.length, seconds: rec.seconds });
  return rec;
}

// فحص سريع للمفتاح: طلب نصي صغير جدًا ونرجّع رد جوجل بالظبط
export async function testKey(keyOverride) {
  const key = cleanKey(keyOverride || (await getKey()));
  const fmt = checkKeyFormat(key);
  if (!fmt.ok) return { ok: false, stage: 'format', message: fmt.reason };
  const model = await getModel();
  const url = API + encodeURIComponent(model) + ':generateContent?key=' + encodeURIComponent(key);
  try {
    const r = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'اكتب كلمة: تمام' }] }], generationConfig: { maxOutputTokens: 8 } }),
      signal: AbortSignal.timeout(30000),
    });
    const txt = await r.text();
    if (r.ok) return { ok: true, stage: 'done', model, message: 'المفتاح شغال' };
    let msg = '', code = '';
    try { const j = JSON.parse(txt); msg = (j.error && j.error.message) || ''; code = (j.error && j.error.status) || ''; } catch (e) { msg = txt.slice(0, 200); }
    return { ok: false, stage: 'api', status: r.status, code, model, message: String(msg).replace(/AIza[0-9A-Za-z_\-]{8,}|AQ\.[0-9A-Za-z_.\-]{8,}/g, '[key]').slice(0, 240) };
  } catch (e) {
    return { ok: false, stage: 'network', model, message: String((e && e.message) || e).slice(0, 200) };
  }
}

export const AI_INFO = { CHUNK_SEC, SAMPLE_RATE, DEFAULT_MODEL };
