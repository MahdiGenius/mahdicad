/**
 * Back gesture on touch devices: closes the top open menu, dialog or palette
 * instead of leaving the app. Only active on touch screens, so the browser's
 * back button behaves as before on a computer.
 */

const TOUCH_MEDIA = '(pointer: coarse)';
const STATE_KEY = '__mahdicadBack';

const stack = [];
/** History entries pushed for back presses that are being removed after a programmatic close. */
const pendingBacks = [];
let sentinel = false;
let installed = false;

/** True on a touch screen, where an open overlay claims the back gesture. */
export function touchBack() {
  return typeof window !== 'undefined' && !!window.matchMedia?.(TOUCH_MEDIA).matches;
}

function sentinelActive() {
  try {
    return !!(history.state && history.state[STATE_KEY]);
  } catch {
    return sentinel;
  }
}

function pushSentinel() {
  try {
    const prev = history.state && typeof history.state === 'object' ? history.state : {};
    history.pushState({ ...prev, [STATE_KEY]: true }, '');
    sentinel = true;
  } catch {
    /* history unavailable: overlays still close with their own buttons */
  }
}

/**
 * Claim the back gesture for `close`: the back press calls it once. Returns a
 * release function to call when the overlay is closed by its own controls.
 */
export function pushBack(close) {
  if (typeof close !== 'function' || !touchBack()) return () => {};
  const entry = () => close();
  stack.push(entry);
  if (!sentinel) pushSentinel();
  return () => releaseBack(entry);
}

/** Let go of a claimed back press. The last one removes the extra history entry. */
export function releaseBack(entry) {
  const i = stack.lastIndexOf(entry);
  if (i < 0) return;
  stack.splice(i, 1);
  if (stack.length || !sentinel) return;
  sentinel = false;
  const token = {};
  pendingBacks.push(token);
  try {
    history.back();
  } catch {
    const j = pendingBacks.indexOf(token);
    if (j >= 0) pendingBacks.splice(j, 1);
  }
  setTimeout(() => {
    const j = pendingBacks.indexOf(token);
    if (j >= 0) pendingBacks.splice(j, 1);
  }, 600);
}

/** The browser went back: close the top overlay, or stay put when nothing is open. */
export function handlePopState() {
  if (pendingBacks.length) {
    // This was our own history.back() after closing an overlay by its controls.
    // If another overlay opened meanwhile and its entry was the one left behind, claim it again.
    pendingBacks.shift();
    if (stack.length && !sentinelActive()) {
      sentinel = false;
      pushSentinel();
    }
    return;
  }
  if (!stack.length) {
    sentinel = false;
    return;
  }
  const close = stack.pop();
  sentinel = false;
  try {
    close();
  } catch (err) {
    console.error(err);
  }
  // More overlays stayed open (the top one closed only itself): claim the next back press too.
  if (stack.length && !sentinelActive()) pushSentinel();
}

export function installBack() {
  if (installed) return;
  installed = true;
  window.addEventListener('popstate', handlePopState);
}

/** Forget open overlays (tests). */
export function resetBack() {
  stack.length = 0;
  pendingBacks.length = 0;
  sentinel = false;
}
