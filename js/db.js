// tiny IndexedDB key/value store
const NAME = 'mishkat';
const VER = 1;
let _p = null;

function open() {
  if (_p) return _p;
  _p = new Promise((res, rej) => {
    const r = indexedDB.open(NAME, VER);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv');
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return _p;
}

export async function kvGet(k) {
  const d = await open();
  return new Promise((res, rej) => {
    const q = d.transaction('kv', 'readonly').objectStore('kv').get(k);
    q.onsuccess = () => res(q.result);
    q.onerror = () => rej(q.error);
  });
}

export async function kvSet(k, v) {
  const d = await open();
  return new Promise((res, rej) => {
    const q = d.transaction('kv', 'readwrite').objectStore('kv').put(v, k);
    q.onsuccess = () => res(true);
    q.onerror = () => rej(q.error);
  });
}

export async function kvDel(k) {
  const d = await open();
  return new Promise((res, rej) => {
    const q = d.transaction('kv', 'readwrite').objectStore('kv').delete(k);
    q.onsuccess = () => res(true);
    q.onerror = () => rej(q.error);
  });
}

export async function kvKeys() {
  const d = await open();
  return new Promise((res, rej) => {
    const q = d.transaction('kv', 'readonly').objectStore('kv').getAllKeys();
    q.onsuccess = () => res(q.result || []);
    q.onerror = () => rej(q.error);
  });
}

export async function kvDelPrefix(prefix) {
  const keys = await kvKeys();
  for (const k of keys) if (typeof k === 'string' && k.startsWith(prefix)) await kvDel(k);
}
