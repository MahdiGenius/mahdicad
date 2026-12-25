/**
 * Installing MahdiCAD on a phone. Chrome and Edge on Android hand the page an
 * install prompt, which is offered from the application menu; Safari on iPhone
 * and iPad has no prompt, so the menu explains where "Add to Home Screen" is.
 */
import { h } from './dom.js';
import { icon } from './icons.js';
import { openDialog, toast } from './dialog.js';

export function isStandalone() {
  try {
    return !!(window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true);
  } catch {
    return false;
  }
}

function touchDevice() {
  try {
    return !!window.matchMedia?.('(pointer: coarse)').matches;
  } catch {
    return false;
  }
}

/** iPhone, iPad (also in desktop mode, which reports a Mac with a touch screen) and iPod. */
export function isIosDevice(ua = navigator.userAgent || '', maxTouchPoints = navigator.maxTouchPoints || 0) {
  return /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && maxTouchPoints > 1);
}

/**
 * How the app can be installed from this page: 'prompt' (the browser's install
 * prompt is ready), 'ios' (Share > Add to Home Screen), or null.
 */
export function installKind({ prompt = null, standalone = isStandalone(), ua = navigator.userAgent || '', touch = touchDevice() } = {}) {
  if (standalone || !touch) return null;
  if (prompt) return 'prompt';
  if (isIosDevice(ua)) return 'ios';
  return null;
}

/** Listen for the browser's install prompt (touch screens) and for a finished install. */
export function watchInstall(app) {
  window.addEventListener('beforeinstallprompt', (e) => {
    // On a computer the browser's own install button stays as it is.
    if (!touchDevice()) return;
    e.preventDefault();
    app.installPrompt = e;
  });
  window.addEventListener('appinstalled', () => {
    app.installPrompt = null;
    app.cmdline?.log('MahdiCAD installed. Open it from your home screen.', 'muted');
    toast('MahdiCAD installed.', { kind: 'success' });
  });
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
      if (choice?.outcome === 'accepted') app.cmdline?.log('Installing MahdiCAD...', 'muted');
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
