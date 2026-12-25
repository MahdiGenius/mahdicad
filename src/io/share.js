/**
 * Files shared to MahdiCAD from another app (Android share sheet). The service
 * worker receives the share POST, keeps the files in a cache and sends the
 * page to ./?shared=<id>; the page takes them out of that cache and opens them.
 */

export const SHARE_CACHE = 'mahdicad-share';
const SHARE_PATH = '__shared';

/**
 * Read and remove the files of one share, in the order they were shared.
 * Returns [{ name, buffer }]; empty when the share is gone or storage is unavailable.
 */
export async function takeSharedFiles(
  id,
  { cacheStore = typeof caches !== 'undefined' ? caches : null, base = typeof location !== 'undefined' ? location.href : '' } = {},
) {
  if (!id || !cacheStore || !base) return [];
  try {
    const cache = await cacheStore.open(SHARE_CACHE);
    const prefix = new URL(`./${SHARE_PATH}/${id}/`, base).href;
    const keys = (await cache.keys()).filter((k) => k.url.startsWith(prefix));
    keys.sort((a, b) => Number(a.url.slice(prefix.length)) - Number(b.url.slice(prefix.length)));
    const files = [];
    for (const key of keys) {
      const res = await cache.match(key);
      await cache.delete(key);
      if (!res) continue;
      const raw = res.headers.get('x-file-name') || '';
      let name = raw;
      try {
        name = decodeURIComponent(raw);
      } catch {
        /* keep the stored name */
      }
      files.push({ name: name || 'shared.dwg', buffer: await res.arrayBuffer() });
    }
    return files;
  } catch {
    return [];
  }
}
