// @vitest-environment jsdom
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import {
  INSTALLED_KEY,
  INSTALL_REMINDER_KEY,
  INSTALL_REMINDER_DELAY_MS,
  INSTALL_REMINDER_EVERY_MS,
  isStandalone,
  isIosDevice,
  installKind,
  watchInstall,
  offerInstall,
  installReminderDue,
  showInstallReminder,
  scheduleInstallReminder,
} from '../src/ui/install.js';

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
  };
});

let coarse = true;
let displayMode = '';
let cleanups = [];
const originalUa = Object.getOwnPropertyDescriptor(Navigator.prototype, 'userAgent');

const setUserAgent = (ua) => Object.defineProperty(Navigator.prototype, 'userAgent', { configurable: true, get: () => ua });

beforeEach(() => {
  coarse = true;
  displayMode = '';
  localStorage.clear();
  window.matchMedia = (q) => {
    const mode = /^\(display-mode: (.+)\)$/.exec(q)?.[1];
    return {
      matches: mode ? mode === displayMode : q === '(pointer: coarse)' ? coarse : false,
      media: q,
      addEventListener() {},
      removeEventListener() {},
    };
  };
});

afterEach(() => {
  for (const off of cleanups.splice(0)) off();
  vi.useRealTimers();
  document
    .querySelectorAll('dialog, .toast, .install-hint, .welcome-notice')
    .forEach((el) => el.remove());
  localStorage.clear();
  if (originalUa) Object.defineProperty(Navigator.prototype, 'userAgent', originalUa);
  try {
    delete navigator.standalone;
  } catch {
    /* ignore */
  }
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

  it('offers installing on phones and computers whenever the browser gives a prompt or iOS steps', () => {
    // A computer with the browser prompt ready.
    expect(installKind({ prompt: { prompt() {} }, standalone: false, ua: WINDOWS })).toBe('prompt');
    // Android with the browser prompt ready.
    expect(installKind({ prompt: { prompt() {} }, standalone: false, ua: ANDROID })).toBe('prompt');
    // Android without a prompt yet: nothing to show.
    expect(installKind({ prompt: null, standalone: false, ua: ANDROID })).toBeNull();
    // iPhone and iPad: the Share menu steps.
    expect(installKind({ prompt: null, standalone: false, ua: IPHONE })).toBe('ios');
    expect(installKind({ prompt: null, standalone: false, ua: IPAD })).toBe('ios');
    // A desktop browser without a prompt has no install action to offer.
    expect(installKind({ prompt: null, standalone: false, ua: WINDOWS })).toBeNull();
    // Already installed: nothing to offer.
    expect(installKind({ prompt: { prompt() {} }, standalone: true, ua: WINDOWS })).toBeNull();
    expect(installKind({ prompt: { prompt() {} }, standalone: true, ua: ANDROID })).toBeNull();
    expect(installKind({ prompt: null, standalone: true, ua: IPHONE })).toBeNull();
  });

  it('reports standalone from any display mode, the iOS flag or the remembered install', () => {
    expect(isStandalone()).toBe(false);
    for (const mode of ['standalone', 'fullscreen', 'minimal-ui', 'window-controls-overlay']) {
      displayMode = mode;
      expect(isStandalone()).toBe(true);
    }
    displayMode = '';
    Object.defineProperty(navigator, 'standalone', { configurable: true, value: true });
    expect(isStandalone()).toBe(true);
    delete navigator.standalone;
    expect(isStandalone()).toBe(false);

    localStorage.setItem(INSTALLED_KEY, '1');
    expect(isStandalone()).toBe(true);
  });
});

describe('install prompt and help', () => {
  it('catches the browser install prompt on computers as well as phones', () => {
    coarse = false;
    const app = { cmdline: { log: vi.fn() } };
    cleanups.push(watchInstall(app));
    const e = new Event('beforeinstallprompt', { cancelable: true });
    window.dispatchEvent(e);
    expect(app.installPrompt).toBe(e);
    expect(e.defaultPrevented).toBe(true);

    // A touch app catches it too.
    coarse = true;
    const touchApp = { cmdline: { log: vi.fn() } };
    cleanups.push(watchInstall(touchApp));
    const e2 = new Event('beforeinstallprompt', { cancelable: true });
    window.dispatchEvent(e2);
    expect(touchApp.installPrompt).toBe(e2);
    expect(e2.defaultPrevented).toBe(true);
  });

  it('remembers a finished install, clears the prompt and stops offering it', () => {
    const app = { installPrompt: {}, cmdline: { log: vi.fn() } };
    app._installReminderTimer = setTimeout(() => {}, 10000);
    cleanups.push(watchInstall(app));
    const e = new Event('beforeinstallprompt', { cancelable: true });
    window.dispatchEvent(e);
    expect(app.installPrompt).toBe(e);

    window.dispatchEvent(new Event('appinstalled'));
    expect(localStorage.getItem(INSTALLED_KEY)).toBe('1');
    expect(isStandalone()).toBe(true);
    expect(app.installPrompt).toBeNull();
    expect(app._installReminderTimer).toBe(0);
    expect(app.cmdline.log).toHaveBeenCalledWith('MahdiCAD installed. Open it from your home screen.', 'muted');
    expect(document.querySelector('.toast.success .toast-msg')?.textContent).toBe('MahdiCAD installed.');

    // Later prompts are ignored once the app is installed.
    const later = new Event('beforeinstallprompt', { cancelable: true });
    window.dispatchEvent(later);
    expect(later.defaultPrevented).toBe(false);
    expect(app.installPrompt).toBeNull();
  });

  it('remembers a window that was already launched as the installed app', () => {
    displayMode = 'standalone';
    const app = { cmdline: { log: vi.fn() } };
    cleanups.push(watchInstall(app));
    expect(localStorage.getItem(INSTALLED_KEY)).toBe('1');
  });

  it('shows the browser prompt once and clears it', async () => {
    const prompt = { prompt: vi.fn(async () => {}), userChoice: Promise.resolve({ outcome: 'accepted' }) };
    const app = { installPrompt: prompt, cmdline: { log: vi.fn() } };
    const r = await offerInstall(app);
    expect(r).toBe('prompt');
    expect(prompt.prompt).toHaveBeenCalledTimes(1);
    expect(app.installPrompt).toBeNull();
    expect(app.cmdline.log).toHaveBeenCalledWith('Installing MahdiCAD...', 'muted');
    expect(localStorage.getItem(INSTALLED_KEY)).toBe('1');
  });

  it('explains the Share > Add to Home Screen steps on iPhone', async () => {
    setUserAgent(IPHONE);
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

describe('install reminder', () => {
  const prompt = () => ({ prompt: vi.fn(async () => {}), userChoice: Promise.resolve({ outcome: 'accepted' }) });

  it('shows a simple card with Install, Not now and close, and remembers when it was shown', () => {
    const now = Date.now();
    const app = { installPrompt: prompt(), cmdline: { log: vi.fn() } };
    const node = showInstallReminder(app, { now });
    expect(node).toBeTruthy();
    expect(node.matches('.install-hint')).toBe(true);
    expect(node.getAttribute('role')).toBe('region');
    expect(node.querySelector('h2').textContent).toBe('Install MahdiCAD');
    expect([...node.querySelectorAll('.install-hint-actions .btn')].map((b) => b.textContent)).toEqual([
      'Install',
      'Not now',
    ]);
    expect(node.querySelector('.install-hint-close').getAttribute('aria-label')).toBe('Dismiss install reminder');
    const state = JSON.parse(localStorage.getItem(INSTALL_REMINDER_KEY));
    expect(state.lastShownAt).toBe(now);
    expect(state.hiddenUntil).toBe(now + INSTALL_REMINDER_EVERY_MS);
    expect(installReminderDue(now + 1000, state)).toBe(false);
    expect(installReminderDue(now + INSTALL_REMINDER_EVERY_MS, state)).toBe(true);
    // Calling it again in the same visit reuses the card instead of stacking another.
    expect(showInstallReminder(app, { now })).toBe(node);
    expect(document.querySelectorAll('.install-hint')).toHaveLength(1);
  });

  it('closes for a while when dismissed, then comes back after the quiet period', () => {
    const now = Date.now();
    const app = { installPrompt: prompt(), cmdline: { log: vi.fn() } };
    showInstallReminder(app, { now });
    document.querySelector('.install-hint-close').click();
    expect(document.querySelector('.install-hint')).toBeNull();
    const state = JSON.parse(localStorage.getItem(INSTALL_REMINDER_KEY));
    expect(state.hiddenUntil).toBeGreaterThan(Date.now() + INSTALL_REMINDER_EVERY_MS - 5000);
    // Not due again before the quiet period ends.
    expect(showInstallReminder(app, { now: now + 1000 })).toBeNull();
    // Due once it passes.
    expect(showInstallReminder(app, { now: now + INSTALL_REMINDER_EVERY_MS + 2000 })).toBeTruthy();
  });

  it('Not now puts it off and removes the card', () => {
    const now = Date.now();
    const app = { installPrompt: prompt(), cmdline: { log: vi.fn() } };
    showInstallReminder(app, { now });
    [...document.querySelectorAll('.install-hint-actions .btn')].find((b) => b.textContent === 'Not now').click();
    expect(document.querySelector('.install-hint')).toBeNull();
    expect(installReminderDue(now + 1000)).toBe(false);
  });

  it('never appears in the installed app or when there is no way to install', () => {
    const app = { installPrompt: prompt(), cmdline: { log: vi.fn() } };
    localStorage.setItem(INSTALLED_KEY, '1');
    expect(showInstallReminder(app)).toBeNull();
    displayMode = 'standalone';
    localStorage.clear();
    expect(showInstallReminder(app)).toBeNull();
    document.querySelectorAll('.install-hint').forEach((el) => el.remove());

    displayMode = '';
    setUserAgent(WINDOWS);
    expect(showInstallReminder({ installPrompt: null })).toBeNull();
  });

  it('offers iOS instructions in the reminder on iPhone', () => {
    setUserAgent(IPHONE);
    const app = { installPrompt: null, cmdline: { log: vi.fn() } };
    const node = showInstallReminder(app);
    expect(node).toBeTruthy();
    expect(node.querySelector('.install-hint-body p').textContent).toContain('Home Screen');
    expect(node.querySelector('.install-hint-actions .btn.primary').textContent).toBe('How to install');
    const text = node.textContent;
    expect(text).toContain('Install MahdiCAD');
  });

  it('uses the browser prompt from its Install button and clears the card', async () => {
    const p = prompt();
    const app = { installPrompt: p, cmdline: { log: vi.fn() } };
    const node = showInstallReminder(app);
    node.querySelector('.install-hint-actions .btn.primary').click();
    await vi.waitFor(() => expect(p.prompt).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(document.querySelector('.install-hint')).toBeNull());
    expect(app.installPrompt).toBeNull();
    expect(localStorage.getItem(INSTALLED_KEY)).toBe('1');
  });

  it('waits a little after opening and lets the first-run welcome note go first', async () => {
    vi.useFakeTimers();
    const welcome = document.createElement('div');
    welcome.className = 'welcome-notice';
    document.body.append(welcome);
    const app = { installPrompt: prompt(), cmdline: { log: vi.fn() } };
    scheduleInstallReminder(app);
    expect(document.querySelector('.install-hint')).toBeNull();
    vi.advanceTimersByTime(INSTALL_REMINDER_DELAY_MS - 1);
    expect(document.querySelector('.install-hint')).toBeNull();
    vi.advanceTimersByTime(1);
    // The welcome note is still open, so the reminder waits for it to close.
    expect(document.querySelector('.install-hint')).toBeNull();
    welcome.remove();
    await Promise.resolve();
    await Promise.resolve();
    expect(document.querySelector('.install-hint')).toBeTruthy();
  });

  it('does not schedule a reminder in the installed app', () => {
    vi.useFakeTimers();
    localStorage.setItem(INSTALLED_KEY, '1');
    const app = { installPrompt: prompt(), cmdline: { log: vi.fn() } };
    scheduleInstallReminder(app, { delay: 10 });
    vi.advanceTimersByTime(20);
    expect(document.querySelector('.install-hint')).toBeNull();
  });
});
