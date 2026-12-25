// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { bindViewportHeight, visibleAppArea } from '../src/ui/viewport.js';
import { buildRefsFromHtml, pageBuildRefs, watchForUpdates } from '../src/ui/update.js';
import { requestPersistence } from '../src/io/storage.js';
import { canvasPixelRatio } from '../src/app.js';

const settle = () => new Promise((r) => setTimeout(r, 0));

const OLD_JS = './assets/index-OLD11111.js';
const OLD_CSS = './assets/index-OLD22222.css';
const NEW_JS = './assets/index-NEW33333.js';
const NEW_CSS = './assets/index-NEW44444.css';
const page = (js, css) =>
  `<!DOCTYPE html><html><head><link rel="manifest" href="./manifest.json" /><script type="module" crossorigin src="${js}"></script><link rel="stylesheet" crossorigin href="${css}"></head><body></body></html>`;
const OLD_HTML = page(OLD_JS, OLD_CSS);
const NEW_HTML = page(NEW_JS, NEW_CSS);

function setPage() {
  document.head.innerHTML = `<script type="module" crossorigin src="${OLD_JS}"></script><link rel="stylesheet" crossorigin href="${OLD_CSS}">`;
}

function setVisible(value) {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value });
}

afterEach(() => {
  delete document.visibilityState;
  document.head.replaceChildren();
  document.body.replaceChildren();
  document.documentElement.classList.remove('keyboard-open');
  document.documentElement.removeAttribute('style');
  delete navigator.storage;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('phone home-screen metadata', () => {
  it('marks the app installable on iOS and Android and keeps the light status bar readable', () => {
    const html = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8');
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const meta = (name) => doc.querySelector(`meta[name="${name}"]`)?.getAttribute('content');
    expect(meta('mobile-web-app-capable')).toBe('yes');
    expect(meta('apple-mobile-web-app-capable')).toBe('yes');
    expect(meta('apple-mobile-web-app-title')).toBe('MahdiCAD');
    expect(meta('apple-mobile-web-app-status-bar-style')).toBe('black-translucent');
    expect(meta('format-detection')).toBe('telephone=no');
    // The pre-paint script switches the status bar to the default style for the light theme.
    expect(html).toMatch(/apple-mobile-web-app-status-bar-style[\s\S]*bar\.content = 'default'/);
    // The app shell leaves room for the status bar instead of squeezing the title bar.
    const chrome = readFileSync(resolve(process.cwd(), 'src/styles/chrome.css'), 'utf8');
    expect(chrome).toMatch(/\.app-root\s*\{[^}]*padding:\s*env\(safe-area-inset-top\)/);
  });
});

describe('phone canvas resolution', () => {
  it('caps a phone at 2x and leaves larger screens at 3x', () => {
    expect(canvasPixelRatio(3, true)).toBe(2);
    expect(canvasPixelRatio(2, true)).toBe(2);
    expect(canvasPixelRatio(1.5, true)).toBe(1.5);
    expect(canvasPixelRatio(0, true)).toBe(1);
    expect(canvasPixelRatio(3, false)).toBe(3);
    expect(canvasPixelRatio(4, false)).toBe(3);
    expect(canvasPixelRatio(1.25, false)).toBe(1.25);
  });
});

describe('visible app area with a phone keyboard', () => {
  it('measures the visible area and the hidden top and bottom strips', () => {
    expect(visibleAppArea({ scale: 1, height: 500, offsetTop: 0 }, 844)).toEqual({ height: 500, top: 0, bottom: 344 });
    // iOS Safari can pan the visual viewport to keep a focused field in sight.
    expect(visibleAppArea({ scale: 1, height: 500, offsetTop: 120 }, 844)).toEqual({ height: 500, top: 120, bottom: 224 });
    expect(visibleAppArea({ scale: 1, height: 844, offsetTop: 0 }, 844)).toBeNull();
    expect(visibleAppArea({ scale: 1, height: 500, offsetTop: 0 }, 500)).toBeNull();
    // Pinch zoom also shrinks the visible area; that is not a keyboard.
    expect(visibleAppArea({ scale: 1.5, height: 500, offsetTop: 0 }, 844)).toBeNull();
    expect(visibleAppArea({ scale: 1, height: 80, offsetTop: 0 }, 844)).toBeNull();
    expect(visibleAppArea(null, 844)).toBeNull();
  });

  it('keeps --app-h/--app-top/--app-bottom and the keyboard-open class in sync', () => {
    const vv = Object.assign(new EventTarget(), { scale: 1, height: 500, offsetTop: 0 });
    const inner = Object.getOwnPropertyDescriptor(window, 'innerHeight');
    const viewport = Object.getOwnPropertyDescriptor(window, 'visualViewport');
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 });
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv });
    try {
      const root = document.documentElement;
      const unbind = bindViewportHeight();
      expect(root.style.getPropertyValue('--app-h')).toBe('500px');
      expect(root.style.getPropertyValue('--app-top')).toBe('0px');
      expect(root.style.getPropertyValue('--app-bottom')).toBe('344px');
      expect(root.classList.contains('keyboard-open')).toBe(true);

      vv.offsetTop = 40;
      vv.dispatchEvent(new Event('scroll'));
      expect(root.style.getPropertyValue('--app-top')).toBe('40px');
      expect(root.style.getPropertyValue('--app-bottom')).toBe('304px');

      vv.offsetTop = 0;
      vv.height = 844;
      vv.dispatchEvent(new Event('resize'));
      expect(root.style.getPropertyValue('--app-h')).toBe('');
      expect(root.style.getPropertyValue('--app-top')).toBe('');
      expect(root.style.getPropertyValue('--app-bottom')).toBe('');
      expect(root.classList.contains('keyboard-open')).toBe(false);

      vv.height = 500;
      vv.dispatchEvent(new Event('resize'));
      expect(root.classList.contains('keyboard-open')).toBe(true);
      unbind();
      expect(root.style.getPropertyValue('--app-h')).toBe('');
      expect(root.style.getPropertyValue('--app-bottom')).toBe('');
      expect(root.classList.contains('keyboard-open')).toBe(false);
    } finally {
      if (inner) Object.defineProperty(window, 'innerHeight', inner);
      else delete window.innerHeight;
      if (viewport) Object.defineProperty(window, 'visualViewport', viewport);
      else delete window.visualViewport;
    }
  });

  it('anchors top-layer dialogs inside the visible area (CSS)', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/styles/dialogs.css'), 'utf8');
    expect(css).not.toMatch(/calc\(100dvh/);
    expect(css).toMatch(/html\.keyboard-open \.dialog\[open\]\s*\{[^}]*top:\s*calc\(var\(--app-top/);
    expect(css).toMatch(/html\.keyboard-open \.dialog\.sheet\[open\]\s*\{[^}]*bottom:\s*var\(--app-bottom/);
  });
});

describe('persistent storage', () => {
  it('asks once and reports whether storage is already persistent', async () => {
    const persist = vi.fn(async () => true);
    Object.defineProperty(navigator, 'storage', { configurable: true, value: { persisted: async () => true, persist } });
    expect(await requestPersistence()).toBe(true);
    expect(persist).not.toHaveBeenCalled();

    persist.mockClear();
    Object.defineProperty(navigator, 'storage', { configurable: true, value: { persisted: async () => false, persist } });
    expect(await requestPersistence()).toBe(true);
    expect(persist).toHaveBeenCalledTimes(1);

    Object.defineProperty(navigator, 'storage', { configurable: true, value: {} });
    expect(await requestPersistence()).toBe(false);

    Object.defineProperty(navigator, 'storage', {
      configurable: true,
      value: {
        persisted: async () => false,
        persist: async () => {
          throw new Error('denied');
        },
      },
    });
    expect(await requestPersistence()).toBe(false);
  });

  it('App.protectStorage asks at most once per visit', async () => {
    const { App } = await import('../src/app.js');
    const persist = vi.fn(async () => true);
    Object.defineProperty(navigator, 'storage', { configurable: true, value: { persisted: async () => false, persist } });
    const app = Object.create(App.prototype);
    app.protectStorage();
    app.protectStorage();
    await settle();
    expect(persist).toHaveBeenCalledTimes(1);
  });
});

describe('build update detection', () => {
  it('reads the module script and style sheet from index.html, ignoring other tags', () => {
    expect(buildRefsFromHtml(NEW_HTML)).toBe([NEW_JS, NEW_CSS].sort().join('|'));
    expect(buildRefsFromHtml(`<script src="./assets/legacy-AAAAAAAA.js"></script>`)).toBe('');
    expect(buildRefsFromHtml(`<script type="module" src="/src/main.js"></script>`)).toBe('/src/main.js');
    // The open page reports the same list in the same order.
    setPage();
    expect(pageBuildRefs(document)).toBe([OLD_JS, OLD_CSS].sort().join('|'));
    expect(pageBuildRefs(document)).toBe(buildRefsFromHtml(OLD_HTML));
  });

  it('offers a reload once when the app comes back to a new build', async () => {
    setPage();
    setVisible('visible');
    const fetcher = vi.fn(async () => ({ ok: true, text: async () => NEW_HTML }));
    const onChange = vi.fn();
    const watch = watchForUpdates({ win: window, fetcher, onChange, minInterval: 0 });

    // Nothing happens while the deployed build is the one already running.
    fetcher.mockImplementationOnce(async () => ({ ok: true, text: async () => OLD_HTML }));
    expect(await watch.check()).toBe(false);
    expect(onChange).not.toHaveBeenCalled();

    // Returning to the app checks the deployed index.html straight from the network.
    document.dispatchEvent(new Event('visibilitychange'));
    await settle();
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[1][0]).toMatch(/^\.\/index\.html\?__mahdicad_check=\d+$/);
    expect(fetcher.mock.calls[1][1]).toEqual({ cache: 'no-store' });
    expect(onChange).toHaveBeenCalledTimes(1);

    // A second wake-up checks again quietly but does not show another prompt.
    document.dispatchEvent(new Event('visibilitychange'));
    await settle();
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(onChange).toHaveBeenCalledTimes(1);

    watch.stop();
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('online'));
    await settle();
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('checks again on reconnect and on back/forward cache restore, never while hidden', async () => {
    setPage();
    setVisible('visible');
    const fetcher = vi.fn(async () => ({ ok: true, text: async () => NEW_HTML }));
    const onChange = vi.fn();
    const watch = watchForUpdates({ win: window, fetcher, onChange, minInterval: 0 });

    window.dispatchEvent(new Event('online'));
    await settle();
    expect(fetcher).toHaveBeenCalledTimes(1);

    const ordinaryShow = new Event('pageshow');
    Object.defineProperty(ordinaryShow, 'persisted', { value: false });
    window.dispatchEvent(ordinaryShow);
    await settle();
    expect(fetcher).toHaveBeenCalledTimes(1);

    const restored = new Event('pageshow');
    Object.defineProperty(restored, 'persisted', { value: true });
    window.dispatchEvent(restored);
    await settle();
    expect(fetcher).toHaveBeenCalledTimes(2);

    setVisible('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('online'));
    await settle();
    expect(fetcher).toHaveBeenCalledTimes(2);
    watch.stop();
  });

  it('throttles checks and stays quiet when the network fails', async () => {
    setPage();
    setVisible('visible');
    let clock = 1000;
    const fetcher = vi.fn(async () => ({ ok: true, text: async () => NEW_HTML }));
    const onChange = vi.fn();
    const watch = watchForUpdates({ win: window, fetcher, onChange, minInterval: 5000, now: () => clock });
    expect(await watch.check()).toBe(true);
    clock = 3000;
    expect(await watch.check()).toBe(false);
    clock = 6001;
    expect(await watch.check()).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenCalledTimes(1);
    watch.stop();

    const failing = vi.fn(async () => {
      throw new Error('offline');
    });
    const quiet = watchForUpdates({ win: window, fetcher: failing, onChange, minInterval: 5000, now: () => clock });
    expect(await quiet.check()).toBe(false);
    expect(onChange).toHaveBeenCalledTimes(1);
    quiet.stop();
  });
});
