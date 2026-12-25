// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const lib = new Map();
let putOk = true;
let libraryOk = true;
let deviceResult = { downloaded: true };
const deviceSaves = [];
const toasts = [];

vi.mock('../src/io/storage.js', () => ({
  library: {
    put: vi.fn(async (entry) => {
      if (!putOk) return false;
      lib.set(entry.id, entry);
      return true;
    }),
    get: vi.fn(async (id) => lib.get(id)),
    delete: vi.fn(async (id) => {
      if (!libraryOk) return false;
      lib.delete(id);
      return true;
    }),
    all: vi.fn(async () => (libraryOk ? [...lib.values()] : null)),
  },
  deviceSave: vi.fn(async (blob, name) => {
    deviceSaves.push({ blob, name });
    return deviceResult ? { name, handle: null, ...deviceResult } : null;
  }),
  errorText: (err) => err?.message || '',
}));

vi.mock('../src/io/native.js', async (orig) => ({
  ...(await orig()),
  encodeDrawing: vi.fn(async (drawing) => new Blob([JSON.stringify({ format: 'cad-drawing', tag: drawing.tag ?? '' })], { type: 'application/octet-stream' })),
}));

vi.mock('../src/ui/dialog.js', async (orig) => ({
  ...(await orig()),
  toast: vi.fn((message, opts = {}) => {
    toasts.push({ message, ...opts });
    return { remove() {} };
  }),
}));

// jsdom's Blob is an older implementation without the reading methods browsers have.
if (typeof Blob !== 'undefined' && !Blob.prototype.arrayBuffer) {
  const read = (blob, how) =>
    new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.onerror = () => reject(fr.error);
      fr[how](blob);
    });
  Blob.prototype.arrayBuffer = function () {
    return read(this, 'readAsArrayBuffer');
  };
  Blob.prototype.text = function () {
    return read(this, 'readAsText');
  };
}

const { App } = await import('../src/app.js');

const tick = () => new Promise((r) => setTimeout(r, 0));

function makeDoc(over = {}) {
  const drawing = {
    revision: 3,
    savedRevision: 2,
    get modified() {
      return this.revision !== this.savedRevision;
    },
    tag: 'v1',
    markSaved: vi.fn(function (rev) {
      this.savedRevision = rev;
    }),
  };
  return { id: 'd1', name: 'Drawing1', file: null, drawing, selection: new Set(), ...over };
}

function makeApp() {
  const app = Object.create(App.prototype);
  Object.assign(app, {
    docs: [],
    doc: null,
    shell: { doctabs: document.createElement('div') },
    refreshAll: vi.fn(),
    autosave: vi.fn(),
    saveSession: vi.fn(),
    updateTitle: vi.fn(),
    activate: vi.fn(),
    fileError: vi.fn(),
  });
  return app;
}

const text = (blob) => blob.text();

beforeEach(() => {
  lib.clear();
  putOk = true;
  libraryOk = true;
  deviceResult = { downloaded: true };
  deviceSaves.length = 0;
  toasts.length = 0;
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe('My drawings in the app', () => {
  it('lists saved drawings newest first, and tells “cannot read” apart from “none”', async () => {
    const app = makeApp();
    expect(await app.myDrawings()).toEqual([]);
    lib.set('a', { id: 'a', name: 'Old', updatedAt: 10 });
    lib.set('b', { id: 'b', name: 'New', updatedAt: 30 });
    lib.set('c', { id: 'c', name: 'Mid', updatedAt: 20 });
    expect((await app.myDrawings()).map((e) => e.name)).toEqual(['New', 'Mid', 'Old']);
    libraryOk = false;
    expect(await app.myDrawings()).toBeNull();
  });

  it('saves the open drawing as a compressed .cad file and links the drawing to that entry', async () => {
    const app = makeApp();
    const doc = makeDoc();
    app.doc = doc;
    const entry = await app.saveToLibrary(doc, 'Plan');
    expect(entry.id).toMatch(/^lib-/);
    expect(entry).toMatchObject({ name: 'Plan', size: expect.any(Number), created: expect.any(Number), updatedAt: expect.any(Number) });
    expect(entry.data).toBeInstanceOf(Blob);
    expect(lib.get(entry.id)).toBe(entry);
    expect(doc.file).toEqual({ source: 'library', libraryId: entry.id, kind: 'native', name: 'Plan.cad', path: null });
    expect(doc.name).toBe('Plan');
    expect(doc.drawing.markSaved).toHaveBeenCalledWith(3);
    expect(app.refreshAll).toHaveBeenCalled();
    expect(app.autosave).toHaveBeenCalledWith(doc);
    expect(app.saveSession).toHaveBeenCalled();
    expect(toasts.at(-1)).toMatchObject({ message: 'Saved in My drawings: Plan', kind: 'success' });

    // Saving over the same entry keeps its id and creation time and leaves one copy.
    const created = entry.created;
    const oldBlob = entry.data;
    doc.drawing.revision = 4;
    doc.drawing.tag = 'v2';
    const again = await app.saveToLibrary(doc, 'Plan', { id: entry.id });
    expect(again.id).toBe(entry.id);
    expect(again.created).toBe(created);
    expect(again.data).not.toBe(oldBlob);
    expect(await text(again.data)).toContain('v2');
    expect(lib.size).toBe(1);
  });

  it('reports a failed save and leaves the drawing as it was', async () => {
    putOk = false;
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    const app = makeApp();
    const doc = makeDoc();
    app.doc = doc;
    expect(await app.saveToLibrary(doc, 'Plan')).toBeNull();
    quiet.mockRestore();
    expect(doc.file).toBeNull();
    expect(doc.drawing.markSaved).not.toHaveBeenCalled();
    expect(toasts.at(-1).kind).toBe('error');
    expect(toasts.at(-1).message).toContain('Could not save to My drawings');
    expect(app.autosave).not.toHaveBeenCalled();
  });

  it('Save writes a library drawing back into My drawings instead of asking for a file', async () => {
    const app = makeApp();
    const doc = makeDoc();
    app.doc = doc;
    const entry = await app.saveToLibrary(doc, 'Plan');
    const saveAs = vi.spyOn(app, 'saveAs').mockResolvedValue(false);
    doc.drawing.revision = 5;
    doc.drawing.tag = 'v3';
    toasts.length = 0;
    expect(await app.save()).toBe(true);
    expect(saveAs).not.toHaveBeenCalled();
    expect(deviceSaves).toEqual([]);
    const stored = lib.get(entry.id);
    expect(stored.id).toBe(entry.id);
    expect(stored.created).toBe(entry.created);
    expect(await text(stored.data)).toContain('v3');
    expect(doc.file).toMatchObject({ source: 'library', libraryId: entry.id, kind: 'native' });
    expect(doc.drawing.savedRevision).toBe(5);
    expect(doc.drawing.modified).toBe(false);
    expect(toasts.at(-1)).toMatchObject({ message: 'Saved in My drawings: Plan', kind: 'success' });
    expect(lib.size).toBe(1);
  });

  it('still asks for a file when saving a drawing that is not in My drawings', async () => {
    const app = makeApp();
    const doc = makeDoc({ file: null });
    app.doc = doc;
    const saveAs = vi.spyOn(app, 'saveAs').mockResolvedValue('chosen');
    expect(await app.save()).toBe('chosen');
    expect(saveAs).toHaveBeenCalledWith(doc);
  });

  it('opens a library entry from its stored bytes and brings forward an already open one', async () => {
    const app = makeApp();
    const data = new Blob([JSON.stringify({ format: 'cad-drawing', entities: [] })]);
    const entry = { id: 'lib-open', name: 'House', data };
    let opened = null;
    app.openBuffer = vi.fn(async (buffer, name, file) => {
      opened = { buffer, name, file };
      return 'the-doc';
    });
    expect(await app.openLibraryEntry(entry)).toBe('the-doc');
    expect(opened.name).toBe('House.cad');
    expect(opened.file).toEqual({ source: 'library', libraryId: 'lib-open', kind: 'native', name: 'House.cad', path: null });
    expect(new TextDecoder().decode(opened.buffer)).toBe(JSON.stringify({ format: 'cad-drawing', entities: [] }));

    // Already open: just switch to its tab.
    const doc = makeDoc({ file: { source: 'library', libraryId: 'lib-open', kind: 'native', name: 'House.cad', path: null } });
    app.docs = [doc];
    app.openBuffer.mockClear();
    expect(await app.openLibraryEntry(entry)).toBe(doc);
    expect(app.activate).toHaveBeenCalledWith(doc);
    expect(app.openBuffer).not.toHaveBeenCalled();
    expect(await app.openLibraryEntry(null)).toBeNull();
  });

  it('recognises an open library drawing when its bytes are opened again', async () => {
    const app = makeApp();
    const doc = makeDoc({ file: { source: 'library', libraryId: 'lib-1', kind: 'native', name: 'Plan.cad', path: null } });
    app.docs = [doc];
    const r = await App.prototype._openBuffer.call(app, new ArrayBuffer(0), 'Plan.cad', {
      source: 'library',
      libraryId: 'lib-1',
      kind: 'native',
      name: 'Plan.cad',
      path: null,
    });
    expect(r).toBe(doc);
    expect(app.activate).toHaveBeenCalledWith(doc);
  });

  it('renames an entry and every open drawing that belongs to it', async () => {
    const app = makeApp();
    const doc = makeDoc();
    app.doc = doc;
    app.docs = [doc];
    const entry = await app.saveToLibrary(doc, 'Plan');
    app.updateTitle.mockClear();
    app.saveSession.mockClear();
    const next = await app.renameLibraryEntry(entry.id, 'House');
    expect(next).toMatchObject({ id: entry.id, name: 'House', created: entry.created, size: entry.size });
    expect(lib.get(entry.id).name).toBe('House');
    expect(doc.name).toBe('House');
    expect(doc.file).toMatchObject({ source: 'library', libraryId: entry.id, kind: 'native', name: 'House.cad' });
    expect(app.updateTitle).toHaveBeenCalled();
    expect(app.saveSession).toHaveBeenCalled();
    expect(app.shell.doctabs.textContent).toContain('House');
    expect(await app.renameLibraryEntry('missing', 'X')).toBeNull();
  });

  it('deletes an entry and detaches an open drawing, which then saves as a new file', async () => {
    const app = makeApp();
    const doc = makeDoc();
    app.doc = doc;
    app.docs = [doc];
    const entry = await app.saveToLibrary(doc, 'Plan');
    app.updateTitle.mockClear();
    expect(await app.deleteLibraryEntry(entry.id)).toBe(true);
    expect(lib.has(entry.id)).toBe(false);
    expect(doc.file).toBeNull();
    expect(app.updateTitle).toHaveBeenCalled();
    expect(app.saveSession).toHaveBeenCalled();
    const saveAs = vi.spyOn(app, 'saveAs').mockResolvedValue(false);
    expect(await app.save()).toBe(false);
    expect(saveAs).toHaveBeenCalled();

    libraryOk = false;
    expect(await app.deleteLibraryEntry('anything')).toBe(false);
  });

  it('shares the .cad file through the phone share sheet where available', async () => {
    const app = makeApp();
    const doc = makeDoc();
    const entry = await app.saveToLibrary(doc, 'Plan');
    const share = vi.fn(async () => {});
    const canShare = vi.fn(() => true);
    vi.stubGlobal('navigator', { share, canShare });
    expect(await app.shareLibraryEntry(entry)).toEqual({ method: 'share' });
    expect(canShare).toHaveBeenCalledWith({ files: [expect.any(File)] });
    const arg = share.mock.calls[0][0];
    expect(arg.title).toBe('Plan');
    expect(arg.files).toHaveLength(1);
    expect(arg.files[0].name).toBe('Plan.cad');
    expect(arg.files[0].type).toBe('application/octet-stream');
    expect(arg.files[0].size).toBe(entry.data.size);
    expect(deviceSaves).toEqual([]);
  });

  it('treats a cancelled share sheet as cancelled rather than falling back', async () => {
    const app = makeApp();
    const doc = makeDoc();
    const entry = await app.saveToLibrary(doc, 'Plan');
    const share = vi.fn(async () => {
      throw Object.assign(new Error('Share canceled'), { name: 'AbortError' });
    });
    vi.stubGlobal('navigator', { share, canShare: () => true });
    expect(await app.shareLibraryEntry(entry)).toBeNull();
    expect(deviceSaves).toEqual([]);
    expect(toasts.some((t) => t.kind === 'error')).toBe(false);
  });

  it('falls back to saving a copy when sharing files is unavailable or fails', async () => {
    const app = makeApp();
    const doc = makeDoc();
    const entry = await app.saveToLibrary(doc, 'Plan');

    // No Web Share at all (most desktop browsers).
    vi.stubGlobal('navigator', {});
    expect(await app.shareLibraryEntry(entry)).toEqual({ method: 'download', name: 'Plan.cad' });
    expect(deviceSaves).toHaveLength(1);
    expect(deviceSaves[0].name).toBe('Plan.cad');
    expect(deviceSaves[0].blob).toBe(entry.data);

    // The browser shares links/text but not files.
    deviceSaves.length = 0;
    vi.stubGlobal('navigator', { share: vi.fn(), canShare: () => false });
    expect((await app.shareLibraryEntry(entry)).method).toBe('download');
    expect(deviceSaves).toHaveLength(1);

    // The share sheet errors for another reason.
    deviceSaves.length = 0;
    const failing = vi.fn(async () => {
      throw new Error('Not allowed');
    });
    vi.stubGlobal('navigator', { share: failing, canShare: () => true });
    expect((await app.shareLibraryEntry(entry)).method).toBe('download');
    expect(failing).toHaveBeenCalledTimes(1);
    expect(deviceSaves).toHaveLength(1);

    // No way to save a copy either.
    deviceSaves.length = 0;
    deviceResult = null;
    vi.stubGlobal('navigator', {});
    expect(await app.shareLibraryEntry(entry)).toBeNull();
  });

  it('exports a library drawing to a file and returns the result', async () => {
    const app = makeApp();
    const doc = makeDoc();
    const entry = await app.saveToLibrary(doc, 'Plan');
    const r = await app.exportLibraryEntry(entry);
    expect(r).toEqual({ name: 'Plan.cad', handle: null, downloaded: true });
    expect(deviceSaves).toHaveLength(1);
    expect(deviceSaves[0]).toMatchObject({ name: 'Plan.cad', blob: entry.data });
    deviceResult = null;
    expect(await app.exportLibraryEntry(entry)).toBeNull();
  });

  it('opens the My drawings dialog from the command and the application menu', async () => {
    const app = makeApp();
    Object.assign(app, { settings: {}, commands: [], isPhoneShell: () => false });
    const dialog = vi.spyOn(app, 'myDrawingsDialog').mockReturnValue('dlg');
    expect(app.myDrawingsDialog()).toBe('dlg');
    expect(dialog).toHaveBeenCalledTimes(1);
    // The menu item runs the MYDRAWINGS command, which App.commands maps to myDrawingsDialog.
    const ran = [];
    app.run = (name) => ran.push(name);
    app.cmdline = { log() {} };
    app.appMenu(document.body);
    await tick();
    const item = [...document.querySelectorAll('.menu-item')].find((b) => b.textContent.includes('My drawings'));
    expect(item).toBeTruthy();
    item.click();
    expect(ran).toEqual(['MYDRAWINGS']);
  });
});
