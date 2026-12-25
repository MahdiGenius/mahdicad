/**
 * Drafting aids panel for the phone touch shell: Grid, Snap, Ortho, Polar,
 * OSnap, Otrack, Dyn and Lwt in one popover off the command line, so the
 * drawing keeps its whole area. On the classic AutoCAD interface the status
 * bar already carries these switches and the button stays hidden.
 */
import { h, clear } from './dom.js';
import { icon } from './icons.js';
import { pushBack } from './back.js';
import { closeMenus } from './menu.js';
import { PHONE_AIDS } from './statusbar.js';

/** A button's on-screen box: a settings menu opened from the panel keeps its place after the panel closes. */
function boxOf(el) {
  const r = el.getBoundingClientRect();
  return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
}

export class DraftingAids {
  constructor(app) {
    this.app = app;
    this.buttons = new Map();
    this.panel = h('div.aids-panel', { role: 'dialog', 'aria-label': 'Drafting aids', hidden: true });
    this.button = h(
      'button.icon-btn.cmd-btn.aids-btn',
      {
        type: 'button',
        'aria-label': 'Drafting aids',
        'aria-haspopup': 'dialog',
        'aria-expanded': 'false',
        onClick: () => this.toggle(),
      },
      icon('sliders', 16),
    );
    this._release = null;
    this._onBlur = null;
    this._onDown = (e) => {
      if (!this.panel.contains(e.target) && !this.button.contains(e.target)) this.close();
    };
    // Focus stays inside the panel while it is open; Escape closes it without cancelling a running command.
    this.panel.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      this.close(true);
    });
    this.render();
  }

  render() {
    clear(this.panel);
    this.buttons = new Map();
    const grid = h('div.aids-panel-grid');
    for (const t of PHONE_AIDS) {
      const chip = h(
        'button.aid-chip',
        {
          type: 'button',
          'aria-pressed': 'false',
          'aria-label': t.label,
          'data-key': t.key,
          onClick: () => this.app.toggleSetting?.(t.key),
        },
        icon(t.icon, 15),
        h('span.aid-label', t.short || t.label),
      );
      this.buttons.set(t.key, chip);
      // Snap spacing, polar increments and object snap modes open from the arrow beside the switch.
      const more = t.menu
        ? h(
            'button.aid-more',
            {
              type: 'button',
              'aria-label': `${t.label} settings`,
              'aria-haspopup': 'menu',
              onClick: (e) => {
                const rect = boxOf(e.currentTarget);
                // The settings menu takes over from the panel: opening it closes the panel first.
                this.close();
                this.app.status?.menu(t.menu, { rect });
              },
            },
            icon('chevron-down', 12),
          )
        : null;
      grid.append(h('span.aid-group', chip, more));
    }
    this.panel.append(h('div.aids-panel-head', h('span', 'Drafting aids')), grid);
    this.refresh();
  }

  /** Show or hide the panel. */
  toggle(force) {
    if (force ?? this.panel.hidden) this.open();
    else this.close();
  }

  open() {
    if (!this.panel.hidden) return;
    closeMenus();
    this.panel.hidden = false;
    this.button.setAttribute('aria-expanded', 'true');
    this._release = pushBack(() => this.close());
    this.panel.querySelector('.aid-chip')?.focus({ preventScroll: true });
    // Later, so the tap that opened the panel does not count as a tap outside it.
    setTimeout(() => {
      if (this.panel.hidden) return;
      document.addEventListener('pointerdown', this._onDown, true);
      this._onBlur = () => this.close();
      window.addEventListener('blur', this._onBlur);
      window.addEventListener('resize', this._onBlur);
    }, 0);
  }

  close(restoreFocus = false) {
    if (this.panel.hidden) return;
    this.panel.hidden = true;
    this.button.setAttribute('aria-expanded', 'false');
    this._release?.();
    this._release = null;
    document.removeEventListener('pointerdown', this._onDown, true);
    if (this._onBlur) {
      window.removeEventListener('blur', this._onBlur);
      window.removeEventListener('resize', this._onBlur);
      this._onBlur = null;
    }
    if (restoreFocus) this.button.focus({ preventScroll: true });
  }

  /** Keep the switches and the button's active dot in step with the settings. */
  refresh() {
    const s = this.app.settings || {};
    for (const [k, b] of this.buttons) b.setAttribute('aria-pressed', String(!!s[k]));
    this.button.classList.toggle('has-active', PHONE_AIDS.some((t) => !!s[t.key]));
  }
}
