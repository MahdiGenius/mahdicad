import { describe, it, expect, vi, afterEach } from 'vitest';

/** A minimal IndexedDB with separate object stores; asks to upgrade on a newer version. */
function fakeIndexedDB({ failOpens = false } = {}) {
  const stores = new Map();
  const created = [];
  let version = 0;
  let opens = 0;
  const idb = {
    get opens() {
      return opens;
    },
    get version() {
      return version;
    },
    get storeNames() {
      return [...stores.keys()];
    },
    created,
    open(_name, v) {
      opens++;
      const req = {};
      setTimeout(() => {
        if (failOpens) {
          req.error = new Error('open failed');
          return req.onerror();
        }
        const db = {
          objectStoreNames: { contains: (n) => stores.has(n) },
          createObjectStore(name, opts = {}) {
            created.push({ name, keyPath: opts.keyPath });
            stores.set(name, new Map());
          },
          close() {},
          transaction(name) {
            const data = stores.get(name);
            if (!data) throw new Error(`No object store named ${name}`);
            const t = {
              objectStore: () => ({
                put: (val) => (data.set(val.id, val), { result: val.id }),
                get: (k) => ({ result: data.get(k) }),
                delete: (k) => (data.delete(k), { result: undefined }),
                getAll: () => ({ result: [...data.values()] }),
              }),
            };
            setTimeout(() => t.oncomplete?.(), 0);
            return t;
          },
        };
        req.result = db;
        if (v > version) {
          version = v;
          req.onupgradeneeded?.();
        }
        req.onsuccess?.();
      }, 0);
      return req;
    },
  };
  return idb;
}

async function load(idb) {
  vi.resetModules();
  globalThis.indexedDB = idb;
  return import('../src/io/storage.js');
}

afterEach(() => {
  delete globalThis.indexedDB;
});

describe('My drawings storage', () => {
  it('creates its own store on upgrade beside the recovery stores and keeps entries by id', async () => {
    const idb = fakeIndexedDB();
    const { library } = await load(idb);
    // Opening for the first use runs the upgrade from version 1 (recovery) to 2 (with the library).
    expect(await library.all()).toEqual([]);
    expect(idb.version).toBe(2);
    expect(idb.storeNames).toEqual(['docs', 'meta', 'library']);
    expect(idb.created).toContainEqual({ name: 'library', keyPath: 'id' });

    const first = { id: 'lib-1', name: 'Plan', created: 1, updatedAt: 2, size: 3, data: 'bytes-1' };
    const second = { id: 'lib-2', name: 'House', created: 3, updatedAt: 4, size: 5, data: 'bytes-2' };
    expect(await library.put(first)).toBe(true);
    expect(await library.put(second)).toBe(true);
    expect(await library.get('lib-1')).toEqual(first);
    expect(await library.all()).toEqual([first, second]);

    // Saving again under the same id replaces that drawing instead of adding a second copy.
    const updated = { ...first, name: 'Plan B', updatedAt: 9, data: 'bytes-1b' };
    expect(await library.put(updated)).toBe(true);
    expect(await library.all()).toEqual([updated, second]);

    expect(await library.delete('lib-1')).toBe(true);
    expect(await library.get('lib-1')).toBeUndefined();
    expect(await library.all()).toEqual([second]);
  });

  it('tells an empty library apart from storage that cannot be read', async () => {
    const idb = fakeIndexedDB();
    const { library } = await load(idb);
    expect(await library.all()).toEqual([]);
    expect(await library.get('missing')).toBeUndefined();

    // A browser without IndexedDB at all.
    delete globalThis.indexedDB;
    vi.resetModules();
    const off = await import('../src/io/storage.js');
    expect(await off.library.put({ id: 'x' })).toBe(false);
    expect(await off.library.get('x')).toBeNull();
    expect(await off.library.delete('x')).toBe(false);
    expect(await off.library.all()).toBeNull();
  });

  it('reports writes that fail and reads that fail without throwing', async () => {
    const idb = fakeIndexedDB({ failOpens: true });
    const { library } = await load(idb);
    expect(await library.put({ id: 'x' })).toBe(false);
    expect(await library.get('x')).toBeNull();
    expect(await library.delete('x')).toBe(false);
    expect(await library.all()).toBeNull();
  });
});
