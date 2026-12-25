// @vitest-environment jsdom
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { isStandalone, isIosDevice, installKind, watchInstall, offerInstall } from '../src/ui/install.js';

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
  };
});

let coarse = true;
let standalone = false;
const originalUa = Object.getOwnPropertyDescriptor(Navigator.prototype, 'userAgent');

beforeEach(() => {
  coarse = true;
  standalone = false;
  window.matchMedia = (q) => ({
    matches: q === '(pointer: coarse)' ? coarse : q === '(display-mode: standalone)' ? standalone : false,
    media: q,
    addEventListener() {},
    removeEventListener() {},
  });
});

afterEach(() => {
  document.querySelectorAll('dialog, .toast').forEach((el) => el.remove());
  if (originalUa) Object.defineProperty(Navigator.prototype, 'userAgent', originalUa);
});

const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const IPAD = 'Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const ANDROID = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15';
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

describe('install options', () => {
  it('recognises iPhone and iPad, including an iPad asking for desktop sites', () => {
    expect(isIosDevice(IPHONE, 5)).toBe(true);
    expect(isIosDevice(IPAD, 5)).toBe(true);
    expect(isIosDevice('Mozilla/5.0 (iPod touch; CPU iPhone OS 15_0 like Mac OS X)', 5)).toBe(true);
    expect(isIosDevice(MAC, 5)).toBe(true);
    expect(isIosDevice(MAC, 0)).toBe(false);
    expect(isIosDevice(ANDROID, 5)).toBe(false);
    expect(isIosDevice(WINDOWS, 0)).toBe(false);
  });

  it('offers installing only on a touch screen that is not already the installed app', () => {
    // A computer keeps the browser's own install control.
    expect(installKind({ prompt: { prompt() {} }, standalone: false, ua: WINDOWS, touch: false })).toBeNull();
    // Android with the browser prompt ready.
    expect(installKind({ prompt: { prompt() {} }, standalone: false, ua: ANDROID, touch: true })).toBe('prompt');
    // Android without a prompt yet: nothing to show.
    expect(installKind({ prompt: null, standalone: false, ua: ANDROID, touch: true })).toBeNull();
    // iPhone and iPad: the Share menu steps.
    expect(installKind({ prompt: null, standalone: false, ua: IPHONE, touch: true })).toBe('ios');
    expect(installKind({ prompt: null, standalone: false, ua: IPAD, touch: true })).toBe('ios');
    // Already installed: nothing to offer.
    expect(installKind({ prompt: { prompt() {} }, standalone: true, ua: ANDROID, touch: true })).toBeNull();
    expect(installKind({ prompt: null, standalone: true, ua: IPHONE, touch: true })).toBeNull();
  });

  it('reports standalone from the display mode or the iOS flag', () => {
    expect(isStandalone()).toBe(false);
    standalone = true;
    expect(isStandalone()).toBe(true);
  });
});

describe('install prompt and help', () => {
  it('catches the browser install prompt on touch screens only', () => {
    const touchApp = { cmdline: { log: vi.fn() } };
    coarse = true;
    watchInstall(touchApp);
    const e1 = new Event('beforeinstallprompt', { cancelable: true });
    window.dispatchEvent(e1);
    expect(touchApp.installPrompt).toBe(e1);
    expect(e1.defaultPrevented).toBe(true);

    const desktopApp = { cmdline: { log: vi.fn() } };
    coarse = false;
    watchInstall(desktopApp);
    const e2 = new Event('beforeinstallprompt', { cancelable: true });
    window.dispatchEvent(e2);
    expect(desktopApp.installPrompt).toBeUndefined();
    expect(e2.defaultPrevented).toBe(false);
    // The first listener leaves the computer alone too.
    expect(touchApp.installPrompt).toBe(e1);

    window.dispatchEvent(new Event('appinstalled'));
    expect(touchApp.installPrompt).toBeNull();
    expect(touchApp.cmdline.log).toHaveBeenCalledWith('MahdiCAD installed. Open it from your home screen.', 'muted');
    expect(document.querySelector('.toast.success .toast-msg')?.textContent).toBe('MahdiCAD installed.');
  });

  it('shows the browser prompt once and clears it', async () => {
    const prompt = { prompt: vi.fn(async () => {}), userChoice: Promise.resolve({ outcome: 'accepted' }) };
    const app = { installPrompt: prompt, cmdline: { log: vi.fn() } };
    const r = await offerInstall(app);
    expect(r).toBe('prompt');
    expect(prompt.prompt).toHaveBeenCalledTimes(1);
    expect(app.installPrompt).toBeNull();
    expect(app.cmdline.log).toHaveBeenCalledWith('Installing MahdiCAD...', 'muted');
  });

  it('explains the Share > Add to Home Screen steps on iPhone', async () => {
    Object.defineProperty(Navigator.prototype, 'userAgent', { configurable: true, get: () => IPHONE });
    coarse = true;
    const p = offerInstall({ installPrompt: null, cmdline: { log: vi.fn() } });
    const dlg = document.querySelector('dialog.dialog[open]');
    expect(dlg).toBeTruthy();
    expect(dlg.querySelector('.dialog-title').textContent).toBe('Install MahdiCAD');
    const steps = [...dlg.querySelectorAll('.install-steps li')].map((li) => li.textContent);
    expect(steps.length).toBe(3);
    expect(steps[0]).toContain('Share');
    expect(steps[1]).toContain('Add to Home Screen');
    dlg.querySelector('.dialog-actions .btn.primary').click();
    expect(await p).toBe('ios');
    expect(document.querySelector('dialog.dialog')).toBeNull();
  });

  it('does nothing when the app cannot be installed from this page', async () => {
    coarse = false;
    expect(await offerInstall({ installPrompt: null })).toBeNull();
    expect(document.querySelector('dialog.dialog')).toBeNull();
  });
});
