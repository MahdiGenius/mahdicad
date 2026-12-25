import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { takeSharedFiles, SHARE_CACHE } from '../src/io/share.js';

const SW_SRC = readFileSync(resolve(process.cwd(), 'public/sw.js'), 'utf8');

/** Run public/sw.js in a stand-in worker scope with named caches that really store. */
function shareWorker(origin = 'https://cad.example', scope = `${origin}/`) {
  const listeners = {};
  const stores = new Map();
  const cacheFor = (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const map = stores.get(name);
    return {
      put: async (req, res) => {
        const url = typeof req === 'string' ? req : req.url;
        map.set(url, res);
      },
      keys: async () => [...map.keys()].map((url) => ({ url })),
      delete: async (req) => map.delete(typeof req === 'string' ? req : req.url),
      match: async (req) => {
        const url = typeof req === 'string' ? req : req.url;
        return map.get(url)?.clone();
      },
    };
  };
  const caches = {
    open: async (name) => cacheFor(name),
    match: async () => undefined,
    keys: async () => [...stores.keys()],
    delete: async (name) => stores.delete(name),
  };
  const self = {
    location: { origin },
    registration: { scope },
    addEventListener: (type, fn) => (listeners[type] = fn),
    skipWaiting() {},
    clients: { claim() {} },
  };
  const fetch = async () => {
    throw new Error('offline');
  };
  new Function('self', 'caches', 'fetch', SW_SRC)(self, caches, fetch);
  const post = async (path, form) => {
    let answer;
    const req = new Request(new URL(path, scope), { method: 'POST', body: form });
    listeners.fetch({ request: req, respondWith: (p) => (answer = p) });
    return answer ? await answer : null;
  };
  const answered = (path, init) => {
    let called = false;
    listeners.fetch({ request: new Request(new URL(path, scope), init), respondWith: () => (called = true) });
    return called;
  };
  return { post, answered, stores, cacheFor };
}

const pageCaches = (sw) => ({ open: async (name) => sw.cacheFor(name) });

describe('files shared to MahdiCAD from another app', () => {
  it('receives a shared drawing, keeps it for the page and sends the page to it', async () => {
    const sw = shareWorker();
    const form = new FormData();
    form.append('drawing', new File([new Uint8Array([1, 2, 3])], 'plan.dxf', { type: 'image/vnd.dxf' }));
    const res = await sw.post('/share-target', form);
    expect(res.status).toBe(303);
    const m = /^https:\/\/cad\.example\/\?shared=([\w-]+)$/.exec(res.headers.get('location'));
    expect(m).toBeTruthy();
    const id = m[1];

    // The page takes the file out of the share cache and opens it.
    const files = await takeSharedFiles(id, { cacheStore: pageCaches(sw), base: 'https://cad.example/' });
    expect(files).toHaveLength(1);
    expect(files[0].name).toBe('plan.dxf');
    expect([...new Uint8Array(files[0].buffer)]).toEqual([1, 2, 3]);

    // Taken once: the share cache is empty afterwards.
    expect(await takeSharedFiles(id, { cacheStore: pageCaches(sw), base: 'https://cad.example/' })).toEqual([]);
  });

  it('keeps several shared files in order and drops an earlier share that was never opened', async () => {
    const sw = shareWorker();
    const first = new FormData();
    first.append('drawing', new File(['old'], 'old.dwg'));
    const r1 = await sw.post('/share-target', first);
    const id1 = new URL(r1.headers.get('location')).searchParams.get('shared');

    const second = new FormData();
    second.append('drawing', new File(['one'], 'one.dxf'));
    second.append('drawing', new File(['two'], 'two.dwg'));
    const r2 = await sw.post('/share-target', second);
    const id2 = new URL(r2.headers.get('location')).searchParams.get('shared');

    expect(await takeSharedFiles(id1, { cacheStore: pageCaches(sw), base: 'https://cad.example/' })).toEqual([]);
    const files = await takeSharedFiles(id2, { cacheStore: pageCaches(sw), base: 'https://cad.example/' });
    expect(files.map((f) => f.name)).toEqual(['one.dxf', 'two.dwg']);
    expect(files.map((f) => new TextDecoder().decode(f.buffer))).toEqual(['one', 'two']);
  });

  it('sends a share with no files back to the app and stores nothing', async () => {
    const sw = shareWorker();
    const res = await sw.post('/share-target', new FormData());
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('https://cad.example/');
    expect(sw.stores.get(SHARE_CACHE)?.size ?? 0).toBe(0);
  });

  it('works when the app is served from a sub-path', async () => {
    const sw = shareWorker('https://example.com', 'https://example.com/apps/cad/');
    const form = new FormData();
    form.append('drawing', new File(['sub'], 'sub.dxf'));
    const res = await sw.post('/apps/cad/share-target', form);
    expect(res.status).toBe(303);
    const location = res.headers.get('location');
    expect(location).toMatch(/^https:\/\/example\.com\/apps\/cad\/\?shared=[\w-]+$/);
    const id = new URL(location).searchParams.get('shared');
    const files = await takeSharedFiles(id, { cacheStore: pageCaches(sw), base: 'https://example.com/apps/cad/' });
    expect(files.map((f) => f.name)).toEqual(['sub.dxf']);
  });

  it('leaves other POST requests to the browser', () => {
    const sw = shareWorker();
    expect(sw.answered('/other', { method: 'POST', body: 'x' })).toBe(false);
  });
});

describe('install manifest', () => {
  const manifest = JSON.parse(readFileSync(resolve(process.cwd(), 'public/manifest.json'), 'utf8'));
  const publicFile = (rel) => resolve(process.cwd(), 'public', rel.replace(/^\.\//, ''));

  it('registers MahdiCAD in the Android share sheet for drawing files', () => {
    expect(manifest.share_target).toMatchObject({
      action: './share-target',
      method: 'POST',
      enctype: 'multipart/form-data',
    });
    const files = manifest.share_target.params.files;
    expect(files).toHaveLength(1);
    expect(files[0].name).toBe('drawing');
    for (const ext of ['.dwg', '.dxf', '.cad']) expect(files[0].accept).toContain(ext);
    expect(files[0].accept).toContain('application/octet-stream');
  });

  it('offers home screen shortcuts for a new drawing, opening a file and My drawings', () => {
    const byUrl = Object.fromEntries(manifest.shortcuts.map((s) => [s.url, s]));
    expect(Object.keys(byUrl).sort()).toEqual(['./?library=1', './?new=1', './?open=1']);
    for (const s of manifest.shortcuts) {
      expect(s.name).toBeTruthy();
      expect(s.icons?.[0]?.src).toBe('./icons/icon-192.png');
      expect(existsSync(publicFile(s.icons[0].src))).toBe(true);
    }
  });

  it('lists real screenshots with the sizes it promises', () => {
    expect(manifest.screenshots.map((s) => s.form_factor).sort()).toEqual(['narrow', 'wide']);
    for (const shot of manifest.screenshots) {
      const file = publicFile(shot.src);
      expect(existsSync(file)).toBe(true);
      const png = readFileSync(file);
      // PNG signature and IHDR: width and height are the two 32-bit values at bytes 16 and 20.
      expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      expect(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`).toBe(shot.sizes);
      expect(shot.type).toBe('image/png');
    }
  });
});
