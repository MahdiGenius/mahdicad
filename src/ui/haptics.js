/**
 * Small vibration pulses for touch screens. Android phones play them through
 * navigator.vibrate; iPhone Safari has no vibration API, so every call is a
 * quiet no-op there. Each moment has its own short pattern: a finger aiming
 * the crosshair feels a point snap, a tap on an object, and a selection window
 * that picked objects.
 */

export const HAPTIC_PATTERNS = Object.freeze({
  snap: 8,
  pick: 12,
  window: [10, 30, 10],
});

/** True when this browser can vibrate (Android Chrome, Edge, Firefox on Android). */
export function supportsHaptics(nav = typeof navigator !== 'undefined' ? navigator : null) {
  return typeof nav?.vibrate === 'function';
}

/**
 * Play the pattern for `kind` ("snap", "pick" or "window"). Returns true when
 * the browser accepted the vibration. Never throws: a phone without vibration
 * (or one that blocks it) simply carries on.
 */
export function haptic(kind, { nav = typeof navigator !== 'undefined' ? navigator : null, enabled = true } = {}) {
  if (!enabled) return false;
  const pattern = HAPTIC_PATTERNS[kind];
  if (pattern === undefined || typeof nav?.vibrate !== 'function') return false;
  try {
    return nav.vibrate(pattern) !== false;
  } catch {
    return false;
  }
}
