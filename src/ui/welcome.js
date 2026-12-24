/**
 * First-run welcome note. Shown once per browser, dismissible, and never
 * blocks the interface.
 */
import { h } from './dom.js';
import { icon } from './icons.js';

const KEY = 'cad.welcomeSeen';

export function showWelcomeNotice() {
  try {
    if (localStorage.getItem(KEY)) return;
  } catch {
    return;
  }
  const dismiss = () => {
    try {
      localStorage.setItem(KEY, new Date().toISOString());
    } catch {
      /* ignore */
    }
    node.remove();
  };
  const node = h(
    'aside.welcome-notice',
    { role: 'region', 'aria-label': 'Welcome to MahdiCAD' },
    h('span.welcome-icon', icon('info', 18)),
    h(
      'div.welcome-body',
      h('h2', 'Welcome to MahdiCAD'),
      h(
        'p',
        'Free 2D drafting in your browser. Your drawings stay on this device; for important work, keep a saved copy of your file.',
      ),
      h('div.welcome-actions', h('button.btn.sm.primary', { type: 'button', onClick: dismiss }, 'Start drawing')),
    ),
  );
  // Pinned to the canvas so it stays in its corner when the ribbon is minimised or hidden.
  const host = document.querySelector('.canvas-wrap');
  (host || document.body).append(node);
}
