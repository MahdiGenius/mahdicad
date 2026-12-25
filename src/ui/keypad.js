/**
 * Numeric quick-entry keypad for the touch shell.
 *
 * Phones and tablets have no hardware number row: while a drawing command asks for a
 * point, distance, angle or number, this tray sits above the command line with digits
 * and the coordinate symbols students need (comma, decimal point, minus, @ for relative
 * coordinates and < for polar angles). Keys write straight into the command input
 * without taking focus, so the on-screen letter keyboard stays out of the way; Enter
 * submits as the keyboard's Enter does. Computers and the classic AutoCAD interface
 * never show it.
 */
import { h } from './dom.js';
import { icon } from './icons.js';

/** Editor request kinds that take a typed coordinate, length, angle or number. */
export const KEYPAD_KINDS = new Set(['point', 'distance', 'angle', 'number']);

/**
 * Keys in reading order for the six-column tray (phones upright and tablets):
 *   1 2 3  @  <  ⌫
 *   4 5 6  -  ,  .
 *   7 8 9  0  [ Enter ]
 * `ln` is the order in the flat single-row sideways tray of phones held landscape,
 * where the left rail already shows a large Enter key and Enter steps out:
 *   1 2 3 4 5 6 7 8 9 0 , . - @ < ⌫
 */
const KEYS = [
  { id: '1', label: '1', text: '1', ln: 0 },
  { id: '2', label: '2', text: '2', ln: 1 },
  { id: '3', label: '3', text: '3', ln: 2 },
  { id: '@', label: 'Relative @', text: '@', ln: 13, sym: true },
  { id: '<', label: 'Angle <', text: '<', ln: 14, sym: true },
  { id: 'backspace', label: 'Backspace', action: 'backspace', ln: 15, sym: true, icon: 'backspace' },
  { id: '4', label: '4', text: '4', ln: 3 },
  { id: '5', label: '5', text: '5', ln: 4 },
  { id: '6', label: '6', text: '6', ln: 5 },
  { id: '-', label: 'Minus', text: '-', ln: 12, sym: true },
  { id: ',', label: 'Comma', text: ',', ln: 10, sym: true },
  { id: '.', label: 'Decimal point', text: '.', ln: 11, sym: true },
  { id: '7', label: '7', text: '7', ln: 6 },
  { id: '8', label: '8', text: '8', ln: 7 },
  { id: '9', label: '9', text: '9', ln: 8 },
  { id: '0', label: '0', text: '0', ln: 9 },
  { id: 'enter', label: 'Enter', action: 'enter', ln: 16, enter: true },
];

export class Keypad {
  constructor(app, cmdline) {
    this.app = app;
    this.cmdline = cmdline;
    this.el = h('div.keypad', { role: 'group', 'aria-label': 'Numeric keypad', hidden: true });
    // The pressed look is a class rather than :active: cancelling pointerdown keeps focus
    // where it was, but leaves the browser's :active state stuck on a touch screen.
    this._release = () => this._clearPressed();
    window.addEventListener('pointerup', this._release);
    window.addEventListener('pointercancel', this._release);
    window.addEventListener('blur', this._release);
    const keys = h('div.keypad-keys');
    for (const k of KEYS) {
      const btn = h(
        `button.key${k.sym ? '.key-sym' : ''}${k.enter ? '.key-enter' : ''}`,
        {
          type: 'button',
          // The button's text names it for digits and Enter; symbols get spoken names.
          'aria-label': k.sym ? k.label : null,
          'data-key': k.id,
          style: `--ln:${k.ln}`,
        },
        k.icon ? icon(k.icon, 20) : k.enter ? [icon('check', 17), h('span', 'Enter')] : k.text,
      );
      // A press must not take focus from the drawing or from the command input:
      // the on-screen letter keyboard stays closed while the numeric tray is in use.
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        this._clearPressed();
        btn.classList.add('is-down');
        this._press(k);
      });
      // Keyboard activation (Tab, then Enter or Space) sends a click with detail 0.
      btn.addEventListener('click', (e) => {
        if (e.detail === 0) this._press(k);
      });
      keys.append(btn);
    }
    this.el.append(keys);
  }

  _clearPressed() {
    for (const btn of this.el.querySelectorAll('.key.is-down')) btn.classList.remove('is-down');
  }

  _press(k) {
    if (this.el.hidden) return;
    if (k.action === 'enter') this.cmdline.submit();
    else if (k.action === 'backspace') this.cmdline.backspace();
    else this.cmdline.insertText(k.text);
  }

  /** Show or fold the tray (the command line decides when a numeric prompt needs it). */
  setVisible(show) {
    this.el.hidden = !show;
  }
}
