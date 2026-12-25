/**
 * Where drawings live:
 *   device   files on this device (File System Access API where available,
 *            otherwise download and file input)
 *   local    IndexedDB recovery copies of open drawings, so work survives a
 *            reload and the app works offline without an account
 *   library  "My drawings": drawings saved in this browser on purpose, each
 *            kept as its own compressed .cad file so it can be opened, shared
 *            or exported again
 *
 * Drawings are files, never key-value records.
 */

/** Readable message of an error. */
export function errorText(err) {
  return err?.message || err?.error?.message || (typeof err === 'string' ? err : '');
}

// Device files -----------------------------------------------------------------

const FS_ACCESS = typeof window !== 'undefined' && 'showOpenFilePicker' in window && window.self === window.top;

export async function deviceOpen() {
  if (FS_ACCESS) {
    try {
      const [handle] = await window.showOpenFilePicker({
        types: [{ description: 'Drawings', accept: { 'application/octet-stream': ['.cad', '.dwg', '.dxf'] } }],
        excludeAcceptAllOption: false,
      });
      const file = await handle.getFile();
      return { name: file.name, handle, buffer: await file.arrayBuffer() };
    } catch (err) {
      if (err?.name === 'AbortError') return null;
      // Fall through to the input element (for example in cross-origin frames).
    }
  }
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.cad,.dwg,.dxf';
    // Safari on iPhone and iPad only opens the picker for an input that is in the page.
    input.style.position = 'fixed';
    input.style.left = '-9999px';
    input.style.top = '0';
    input.style.opacity = '0';
    input.setAttribute('aria-hidden', 'true');
    input.tabIndex = -1;
    const done = () => input.remove();
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      done();
      if (!file) return resolve(null);
      file.arrayBuffer().then(
        (buffer) => resolve({ name: file.name, buffer }),
        (err) => reject(err),
      );
    });
    input.addEventListener('cancel', () => {
      done();
      resolve(null);
    });
    document.body.append(input);
    try {
      input.click();
    } catch (err) {
      done();
      reject(err);
    }
  });
}

/**
 * Save to a device file. Returns { name, handle } when written, { name,
 * downloaded: true } when the browser can only download it, or null when
 * the user cancelled.
 */
export async function deviceSave(blob, name, handle) {
  if (handle && FS_ACCESS) {
    try {
      // Handles kept from an earlier visit need permission again.
      if (handle.requestPermission && (await handle.requestPermission({ mode: 'readwrite' })) !== 'granted') throw new Error('Permission denied');
      const w = await handle.createWritable();
      await w.write(blob);
      await w.close();
      return { name: handle.name, handle };
    } catch (err) {
      if (err?.name === 'AbortError') return null;
    }
  }
  if (FS_ACCESS) {
    try {
      const ext = name.slice(name.lastIndexOf('.'));
      const h = await window.showSaveFilePicker({
        suggestedName: name,
        types: [{ description: ext === '.dxf' ? 'DXF drawing' : ext === '.dwg' ? 'DWG drawing' : 'Drawing', accept: { 'application/octet-stream': [ext] } }],
      });
      const w = await h.createWritable();
      await w.write(blob);
      await w.close();
      return { name: h.name, handle: h };
    } catch (err) {
      if (err?.name === 'AbortError') return null;
    }
  }
  download(blob, name);
  return { name, downloaded: true };
}

export function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

// Local recovery (IndexedDB) ----------------------------------------------------

const DB_NAME = 'cad';
const DB_VERSION = 2;
const DB_OPEN_MS = 5000;
let dbPromise = null;

/**
 * The open database. A failed open, or a connection the browser closes
 * (Safari can drop it), is forgotten so that the next call opens it again.
 */
function db() {
  if (dbPromise) return dbPromise;
  const p = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('No IndexedDB'));
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    // Some browsers at times never answer an open; the app must not wait on it forever.
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      reject(new Error('IndexedDB did not open'));
    }, DB_OPEN_MS);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains('docs')) d.createObjectStore('docs', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta');
      if (!d.objectStoreNames.contains('library')) d.createObjectStore('library', { keyPath: 'id' });
    };
    req.onsuccess = () => {
      const d = req.result;
      clearTimeout(timer);
      if (late) return d.close();
      d.onclose = () => forgetDb(p);
      d.onversionchange = () => {
        d.close();
        forgetDb(p);
      };
      resolve(d);
    };
    req.onerror = () => {
      clearTimeout(timer);
      reject(req.error);
    };
  });
  dbPromise = p;
  p.catch(() => forgetDb(p));
  return p;
}

function forgetDb(p) {
  if (dbPromise === p) dbPromise = null;
}

function tx(store, mode, fn, retry = true) {
  const p = db();
  return p.then((d) => {
    let t;
    try {
      t = d.transaction(store, mode);
    } catch (err) {
      // The connection was closed under us: open it again, once.
      if (!retry || err?.name !== 'InvalidStateError') throw err;
      forgetDb(p);
      return tx(store, mode, fn, false);
    }
    return new Promise((resolve, reject) => {
      const s = t.objectStore(store);
      const r = fn(s);
      t.oncomplete = () => resolve(r?.result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  });
}

export const recovery = {
  /** Store a record; resolves false when storage is unavailable or full. */
  async put(record) {
    try {
      await tx('docs', 'readwrite', (s) => s.put(record));
      return true;
    } catch {
      return false;
    }
  },
  async get(id) {
    try {
      return await tx('docs', 'readonly', (s) => s.get(id));
    } catch {
      return null;
    }
  },
  async delete(id) {
    try {
      await tx('docs', 'readwrite', (s) => s.delete(id));
    } catch {
      /* ignore */
    }
  },
  /** Every stored record, or null when they cannot be read (which is not the same as none). */
  async all() {
    try {
      return (await tx('docs', 'readonly', (s) => s.getAll())) || [];
    } catch {
      return null;
    }
  },
  async setSession(value) {
    try {
      await tx('meta', 'readwrite', (s) => s.put(value, 'session'));
    } catch {
      /* ignore */
    }
  },
  /** The stored session, undefined when there is none, or null when it cannot be read. */
  async getSession() {
    try {
      return await tx('meta', 'readonly', (s) => s.get('session'));
    } catch {
      return null;
    }
  },
};

/**
 * My drawings: drawings the user chose to keep in this browser, each record
 * { id, name, created, updatedAt, size, data } with data being the compressed
 * .cad file (a Blob). Kept apart from the recovery copies, which come and go
 * with the open session.
 */
export const library = {
  /** Store a drawing; resolves false when storage is unavailable or full. */
  async put(entry) {
    try {
      await tx('library', 'readwrite', (s) => s.put(entry));
      return true;
    } catch {
      return false;
    }
  },
  async get(id) {
    try {
      return await tx('library', 'readonly', (s) => s.get(id));
    } catch {
      return null;
    }
  },
  async delete(id) {
    try {
      await tx('library', 'readwrite', (s) => s.delete(id));
      return true;
    } catch {
      return false;
    }
  },
  /** Every saved drawing, or null when they cannot be read (which is not the same as none). */
  async all() {
    try {
      return (await tx('library', 'readonly', (s) => s.getAll())) || [];
    } catch {
      return null;
    }
  },
};

/**
 * Ask the browser to keep this app's storage (recovery copies and My drawings)
 * when the device runs low on space. Resolves true when storage is persistent.
 */
export async function requestPersistence() {
  try {
    const s = typeof navigator !== 'undefined' ? navigator.storage : null;
    if (!s?.persist) return false;
    if (s.persisted && (await s.persisted())) return true;
    return !!(await s.persist());
  } catch {
    return false;
  }
}

/**
 * Claim the recovery session for this tab. Resolves true when this tab owns
 * it (the lock is held until the tab closes), false when another tab does.
 */
export function acquireSessionLock() {
  if (typeof navigator === 'undefined' || !navigator.locks) return Promise.resolve(true);
  return new Promise((resolve) => {
    navigator.locks
      .request('cad-session', { ifAvailable: true }, (lock) => {
        if (!lock) {
          resolve(false);
          return undefined;
        }
        resolve(true);
        return new Promise(() => {});
      })
      .catch(() => resolve(true));
  });
}
