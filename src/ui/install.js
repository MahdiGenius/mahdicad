/**
 * Installing MahdiCAD on a phone, tablet or computer. Chrome and Edge hand the
 * page an install prompt, which is offered from the application menu and app
 * menu; iPhone and iPad have no prompt, so the menu explains where "Add to Home
 * Screen" is. A quiet reminder offers installation now and then, but never in
 * the installed app.
 */
import { h } from './dom.js';
import { icon } from './icons.js';
import { openDialog, toast } from './dialog.js';

export const INSTALLED_KEY = 'cad.installed';
export const INSTALL_REMINDER_KEY = 'cad.installReminder';
/** Wait a little after opening before the install reminder appears. */
export const INSTALL_REMINDER_DELAY_MS = 20000;
/** How long the reminder stays away after it was shown or put off. */
export const INSTALL_REMINDER_EVERY_MS = 14 * 24 * 60 * 60 * 1000;

const DISPLAY_MODES = ['standalone', 'fullscreen', 'minimal-ui', 'window-controls-overlay'];

function displayStandalone() {
  try {
    if (navigator.standalone === true) return true;
    return DISPLAY_MODES.some((mode) => !!window.matchMedia?.(`(display-mode: ${mode})`).matches);
  } catch {
    return false;
  }
}

function installedFlag() {
  try {
    return localStorage.getItem(INSTALLED_KEY) === '1';
  } catch {
    return false;
  }
}

/** True when the page runs as the installed app, or was installed from this browser before. */
export function isStandalone() {
  return displayStandalone() || installedFlag();
}

/** Remember that the app was installed, so the browser tab stops offering it. */
function rememberInstalled() {
  try {
    localStorage.setItem(INSTALLED_KEY, '1');
  } catch {
    /* ignore */
  }
}

/** iPhone, iPad (also in desktop mode, which reports a Mac with a touch screen) and iPod. */
export function isIosDevice(ua = navigator.userAgent || '', maxTouchPoints = navigator.maxTouchPoints || 0) {
  return /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && maxTouchPoints > 1);
}

/**
 * How the app can be installed from this page: 'prompt' (the browser's install
 * prompt is ready, on a phone or a computer), 'ios' (Share > Add to Home
 * Screen), or null.
 */
export function installKind({ prompt = null, standalone = isStandalone(), ua = navigator.userAgent || '' } = {}) {
  if (standalone) return null;
  if (prompt) return 'prompt';
  if (isIosDevice(ua)) return 'ios';
  return null;
}

/**
 * Listen for the browser's install prompt and for a finished install. Returns a
 * function that removes both listeners.
 */
export function watchInstall(app) {
  // A window already running as the installed app needs no reminder on later visits.
  if (displayStandalone()) rememberInstalled();
  const onPrompt = (e) => {
    if (isStandalone()) return;
    e.preventDefault();
    app.installPrompt = e;
    // The prompt can arrive after the startup delay passed: offer it on this visit too.
    if (app.shell && !isStandalone()) scheduleInstallReminder(app);
  };
  const onInstalled = () => {
    rememberInstalled();
    app.installPrompt = null;
    clearTimeout(app._installReminderTimer);
    app._installReminderTimer = 0;
    removeInstallReminder();
    app.cmdline?.log('MahdiCAD installed. Open it from your home screen.', 'muted');
    toast('MahdiCAD installed.', { kind: 'success' });
  };
  window.addEventListener('beforeinstallprompt', onPrompt);
  window.addEventListener('appinstalled', onInstalled);
  return () => {
    window.removeEventListener('beforeinstallprompt', onPrompt);
    window.removeEventListener('appinstalled', onInstalled);
  };
}

/** Ask the browser to install, or explain the iPhone and iPad steps. */
export async function offerInstall(app) {
  const kind = installKind({ prompt: app.installPrompt });
  if (kind === 'prompt') {
    const prompt = app.installPrompt;
    // A prompt can only be shown once.
    app.installPrompt = null;
    try {
      await prompt.prompt();
      const choice = await prompt.userChoice;
      if (choice?.outcome === 'accepted') {
        // The appinstalled event clears everything too; this covers browsers that stay quiet.
        rememberInstalled();
        removeInstallReminder();
        app.cmdline?.log('Installing MahdiCAD...', 'muted');
      }
    } catch (err) {
      console.warn('Install prompt failed', err);
      toast('This browser could not install the app. Try its menu: Install app or Add to Home Screen.', { kind: 'error', timeout: 6000 });
    }
    return 'prompt';
  }
  if (kind === 'ios') {
    await openDialog({
      title: 'Install MahdiCAD',
      size: 'sm',
      body: h(
        'div.install-help',
        h('p.dialog-text', 'Add MahdiCAD to your Home Screen to open it like an app, full screen and offline.'),
        h(
          'ol.install-steps',
          h('li', h('span.install-step-icon', icon('share', 15)), 'Tap the Share button in Safari.'),
          h('li', h('span.install-step-icon', icon('plus', 15)), 'Scroll down and choose Add to Home Screen.'),
          h('li', h('span.install-step-icon', icon('check', 15)), 'Tap Add.'),
        ),
      ),
      actions: [{ label: 'Done', primary: true, value: true }],
    });
    return 'ios';
  }
  return null;
}

// Install reminder -----------------------------------------------------------------------

function loadReminder() {
  try {
    const v = JSON.parse(localStorage.getItem(INSTALL_REMINDER_KEY) || 'null');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

function saveReminder(state) {
  try {
    localStorage.setItem(INSTALL_REMINDER_KEY, JSON.stringify(state));
  } catch {
    /* ignore */
  }
}

/** True when the periodic install reminder is allowed to appear at `now`. */
export function installReminderDue(now = Date.now(), state = loadReminder()) {
  const until = Number(state?.hiddenUntil);
  return !(Number.isFinite(until) && until > now);
}

/** Remove a visible install reminder. */
export function removeInstallReminder() {
  document.querySelectorAll('.install-hint').forEach((el) => el.remove());
}

/** Close the reminder and keep it away for a while. */
export function snoozeInstallReminder(now = Date.now()) {
  const state = loadReminder();
  state.hiddenUntil = now + INSTALL_REMINDER_EVERY_MS;
  saveReminder(state);
  removeInstallReminder();
}

/** Show the install reminder now if it is due and the app is not installed. */
export function showInstallReminder(app, { now = Date.now() } = {}) {
  if (isStandalone()) return null;
  const existing = document.querySelector('.install-hint');
  if (existing) return existing;
  const kind = installKind({ prompt: app.installPrompt });
  if (!kind || !installReminderDue(now)) return null;
  // The first-run welcome note goes first; the reminder waits until it is dismissed.
  if (document.querySelector('.welcome-notice')) return null;

  const state = loadReminder();
  state.lastShownAt = now;
  state.hiddenUntil = now + INSTALL_REMINDER_EVERY_MS;
  saveReminder(state);

  const ios = kind === 'ios';
  const node = h(
    'aside.install-hint',
    { role: 'region', 'aria-label': 'Install MahdiCAD' },
    h('span.install-hint-icon', icon(ios ? 'share' : 'download', 18)),
    h(
      'div.install-hint-body',
      h('h2', 'Install MahdiCAD'),
      h(
        'p',
        ios
          ? 'Add it to your Home Screen to open it like an app, full screen and offline.'
          : 'Install it on this device to open it like an app, full screen and offline.',
      ),
      h(
        'div.install-hint-actions',
        h(
          'button.btn.sm.primary',
          {
            type: 'button',
            onClick: async () => {
              await offerInstall(app);
              removeInstallReminder();
            },
          },
          ios ? 'How to install' : 'Install',
        ),
        h('button.btn.sm.ghost', { type: 'button', onClick: () => snoozeInstallReminder() }, 'Not now'),
      ),
    ),
    h(
      'button.icon-btn.sm.install-hint-close',
      { type: 'button', 'aria-label': 'Dismiss install reminder', onClick: () => snoozeInstallReminder() },
      icon('x', 14),
    ),
  );
  const host = document.querySelector('.canvas-wrap');
  (host || document.body).append(node);
  return node;
}

/**
 * Show the install reminder after `delay`, once the welcome note is out of the
 * way. Returns a cancel function; the timer is also kept on `app` so installing
 * stops it.
 */
export function scheduleInstallReminder(app, { delay = INSTALL_REMINDER_DELAY_MS, now = () => Date.now() } = {}) {
  clearTimeout(app._installReminderTimer);
  const tryShow = () => {
    app._installReminderTimer = 0;
    if (isStandalone()) return null;
    const welcome = document.querySelector('.welcome-notice');
    if (welcome) {
      const mo = new MutationObserver(() => {
        if (welcome.isConnected) return;
        mo.disconnect();
        if (!isStandalone()) showInstallReminder(app, { now: now() });
      });
      mo.observe(welcome.parentNode || document.body, { childList: true, subtree: true });
      return null;
    }
    return showInstallReminder(app, { now: now() });
  };
  app._installReminderTimer = setTimeout(tryShow, delay);
  return () => {
    clearTimeout(app._installReminderTimer);
    app._installReminderTimer = 0;
  };
}
