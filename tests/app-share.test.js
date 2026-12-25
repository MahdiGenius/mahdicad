// @vitest-environment jsdom
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';

const shared = [];
const toasts = [];

vi.mock('../src/io/share.js', () => ({
  takeSharedFiles: vi.fn(async (id) => (id === 'gone' ? [] : shared)),
}));

vi.mock('../src/io/storage.js', () => ({
  deviceOpen: vi.fn(async () => null),
  errorText: (err) => err?.message || '',
}));

vi.mock('../src/ui/dialog.js', async (orig) => ({
  ...(await orig()),
  toast: vi.fn((message, opts = {}) => {
    toasts.push({ message, ...opts });
    return { remove() {} };
  }),
}));

const { App } = await import('../src/app.js');
const { takeSharedFiles } = await import('../src/io/share.js');

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
  };
});

afterEach(() => {
  document.querySelectorAll('dialog').forEach((d) => d.remove());
  document.body.replaceChildren();
  shared.length = 0;
  toasts.length = 0;
  delete window.launchQueue;
  vi.clearAllMocks();
});

describe('shared files from other apps', () => {
  it('opens every shared file as a drawing from the device', async () => {
    shared.push({ name: 'plan.dxf', buffer: new ArrayBuffer(4) }, { name: 'part.dwg', buffer: new ArrayBuffer(8) });
    const app = Object.create(App.prototype);
    app.openBuffer = vi.fn(async () => null);
    await app.openShared('share-1');
    expect(takeSharedFiles).toHaveBeenCalledWith('share-1');
    expect(app.openBuffer.mock.calls.map((c) => [c[1], c[2]])).toEqual([
      ['plan.dxf', { source: 'device', handle: null, path: null }],
      ['part.dwg', { source: 'device', handle: null, path: null }],
    ]);
  });

  it('says so when the shared file is no longer there', async () => {
    const app = Object.create(App.prototype);
    app.openBuffer = vi.fn();
    await app.openShared('gone');
    expect(app.openBuffer).not.toHaveBeenCalled();
    expect(toasts.at(-1)).toMatchObject({ kind: 'error' });
    expect(toasts.at(-1).message).toMatch(/shared file/i);
  });
});

describe('app shortcuts', () => {
  const makeApp = () => {
    const a = Object.create(App.prototype);
    a.newDrawing = vi.fn();
    a.openSample = vi.fn();
    a.myDrawingsDialog = vi.fn();
    a.openFilePrompt = vi.fn();
    a.openShared = vi.fn();
    return a;
  };

  it('runs the action named by a launch URL', () => {
    const a = makeApp();
    a.handleLaunchUrl('https://cad.example/?new=1');
    expect(a.newDrawing).toHaveBeenCalledTimes(1);
    a.handleLaunchUrl('https://cad.example/?library=1');
    expect(a.myDrawingsDialog).toHaveBeenCalledTimes(1);
    a.handleLaunchUrl('https://cad.example/?open=1');
    expect(a.openFilePrompt).toHaveBeenCalledTimes(1);
    a.handleLaunchUrl('https://cad.example/?shared=abc');
    expect(a.openShared).toHaveBeenCalledWith('abc');
    a.handleLaunchUrl('https://cad.example/?sample');
    expect(a.openSample).toHaveBeenCalledTimes(1);
    a.handleLaunchUrl('https://cad.example/');
    expect(a.newDrawing).toHaveBeenCalledTimes(1);
  });

  it('runs a shortcut used while the app is already open, but not the launch that opened it', async () => {
    let consumer = null;
    window.launchQueue = { setConsumer: (cb) => (consumer = cb) };
    const a = makeApp();
    a._openedWith = 'https://cad.example/?new=1';
    a.openBuffer = vi.fn(async () => null);
    a.fileError = vi.fn();
    a.handleLaunchItems();
    expect(consumer).toBeTypeOf('function');

    // The fresh launch: start() already ran ?new=1.
    await consumer({ targetURL: 'https://cad.example/?new=1', files: [] });
    expect(a.newDrawing).not.toHaveBeenCalled();

    // A shortcut used later in the same window.
    await consumer({ targetURL: 'https://cad.example/?new=1', files: [] });
    expect(a.newDrawing).toHaveBeenCalledTimes(1);
    await consumer({ targetURL: 'https://cad.example/?library=1', files: [] });
    expect(a.myDrawingsDialog).toHaveBeenCalledTimes(1);

    // Files opened with the app still arrive through the launch queue.
    const handle = { getFile: async () => ({ name: 'plan.dxf', arrayBuffer: async () => new ArrayBuffer(2) }) };
    await consumer({ targetURL: 'https://cad.example/', files: [handle] });
    expect(a.openBuffer).toHaveBeenCalledWith(expect.any(ArrayBuffer), 'plan.dxf', { source: 'device', handle, path: null });
  });
});

describe('open file shortcut prompt', () => {
  it('opens the picker only from the tap, so Safari accepts it', async () => {
    const a = Object.create(App.prototype);
    a.importFile = vi.fn();
    a.myDrawingsDialog = vi.fn();
    const done = a.openFilePrompt();
    const dlg = document.querySelector('dialog[open]');
    expect(dlg).toBeTruthy();
    const open = [...dlg.querySelectorAll('.dialog-actions button')].find((b) => b.textContent === 'Open file');
    expect(open).toBeTruthy();
    open.click();
    // Called during the click itself, before any await: still inside the user gesture.
    expect(a.importFile).toHaveBeenCalledTimes(1);
    await done;
    expect(document.querySelector('dialog[open]')).toBeNull();
  });

  it('offers My drawings as well', async () => {
    const a = Object.create(App.prototype);
    a.importFile = vi.fn();
    a.myDrawingsDialog = vi.fn();
    const done = a.openFilePrompt();
    const dlg = document.querySelector('dialog[open]');
    const lib = [...dlg.querySelectorAll('.dialog-actions button')].find((b) => b.textContent === 'My drawings');
    lib.click();
    expect(a.myDrawingsDialog).toHaveBeenCalledTimes(1);
    await done;
  });
});
