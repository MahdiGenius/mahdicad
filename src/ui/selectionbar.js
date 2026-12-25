/**
 * Selection action bar for the phone touch shell: while objects are selected,
 * a strip above the command line tells how many and offers the actions a
 * right-click menu gives on a computer (Move, Copy, Rotate, Scale, Delete,
 * Properties, Deselect) as finger-sized buttons. A tap on empty drawing space
 * deselects too (see Editor._press).
 *
 * The strip lives inside the command line flow so the view insets and the
 * coordinate icon rise with it. On a computer, and on the classic AutoCAD
 * interface on a phone, the styles keep it hidden.
 */
import { h } from './dom.js';
import { icon } from './icons.js';

const ACTIONS = [
  { cmd: 'MOVE', label: 'Move', icon: 'move' },
  { cmd: 'COPY', label: 'Copy', icon: 'copy' },
  { cmd: 'ROTATE', label: 'Rotate', icon: 'rotate' },
  { cmd: 'SCALE', label: 'Scale', icon: 'scale' },
  { cmd: 'ERASE', label: 'Delete', icon: 'erase', className: 'danger' },
  { action: 'properties', label: 'Properties', icon: 'sliders' },
];

export class SelectionBar {
  constructor(app) {
    this.app = app;
    this.countEl = h('span.selbar-count', { 'aria-live': 'polite' });
    this.buttons = new Map();

    const deselect = h(
      'button.selbar-deselect',
      { type: 'button', 'data-action': 'deselect', 'aria-label': 'Deselect', onClick: () => this._deselect() },
      icon('x', 15),
      h('span', 'Deselect'),
    );
    this.buttons.set('deselect', deselect);

    const actions = h('div.selbar-actions');
    for (const a of ACTIONS) {
      const btn = h(
        `button.selbar-btn${a.className ? '.' + a.className : ''}`,
        {
          type: 'button',
          'data-action': a.cmd || a.action,
          'aria-label': a.label,
          onClick: () => this._run(a),
        },
        icon(a.icon, 18),
        h('span', a.label),
      );
      this.buttons.set(a.cmd || a.action, btn);
      actions.append(btn);
    }

    this.el = h(
      'div.selbar',
      { role: 'toolbar', 'aria-label': 'Selected objects', hidden: true },
      h('div.selbar-head', this.countEl, deselect),
      actions,
    );
  }

  _run(a) {
    if (a.cmd) return this.app.run?.(a.cmd);
    if (a.action === 'properties') return this.app.showDock?.('properties');
  }

  _deselect() {
    this.app.editor?.clearSelection?.();
  }

  /** Show how many objects are selected and the actions for them, or hide the bar. */
  refresh() {
    const n = this.app.doc?.selection?.size || 0;
    const busy = !!this.app.editor?.busy;
    this.el.hidden = !(n > 0 && !busy);
    this.countEl.textContent = `${n} selected`;
  }
}
