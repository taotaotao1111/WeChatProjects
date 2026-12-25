const entries = new Map();
let revision = 0;

export function cacheRevision() { return revision; }

export function invalidateCache() {
  revision += 1;
  entries.clear();
}

export function readCached(key, fetcher, { force = false, ttl = 60000 } = {}) {
  const existing = entries.get(key);
  if (existing?.pending) return existing.pending;
  if (!force && existing && Date.now() < existing.expiresAt) return Promise.resolve(existing.value);
  const entry = {};
  const version = revision;
  entry.pending = Promise.resolve().then(fetcher).then((value) => {
    if (version === revision && entries.get(key) === entry) {
      entries.set(key, { value, expiresAt: Date.now() + ttl });
    }
    return value;
  }, (error) => {
    if (entries.get(key) === entry) entries.delete(key);
    throw error;
  });
  entries.set(key, entry);
  if (entries.size > 80) {
    for (const [oldKey, value] of entries) {
      if (!value.pending && oldKey !== key) { entries.delete(oldKey); break; }
    }
  }
  return entry.pending;
}
