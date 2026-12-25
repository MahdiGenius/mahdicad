// @vitest-environment jsdom
/**
 * Package 6.5 — numeric quick-entry keypad on the touch shell: while a drawing
 * command asks for a point, distance, angle or number, a tray of digits and
 * coordinate symbols (comma, decimal point, minus, @ and <) sits above the
 * command line. Keys write into the command input without stealing focus, Enter
 * submits, and command suggestions on touch screens are 44 px rows.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { CommandLine } from '../src/ui/commandline.js';
import { Keypad, KEYPAD_KINDS } from '../src/ui/keypad.js';
import { App } from '../src/app.js';
import { icon, hasIcon } from '../src/ui/icons.js';
import { buildRegistry } from '../src/editor/commands/index.js';

const css = (name) => readFileSync(resolve(process.cwd(), 'src/styles', name), 'utf8');
const compact = (text) => text.replace(/\s+/g, ' ');

beforeEach(() => {
  document.body.replaceChildren();
  document.documentElement.classList.remove('cad-ui');
});

afterEach(() => {
  document.body.replaceChildren();
  document.documentElement.classList.remove('cad-ui');
  vi.restoreAllMocks();
});

function setup({ phone = true, cadUi = false } = {}) {
  const submitted = [];
  const ran = [];
  let overlays = 0;
  const editor = {
    spaceSubmits: true,
    request: null,
    submit: (t) => submitted.push(t),
    drawOverlay: () => overlays++,
    cancel: () => {},
  };
  const state = { phone, cadUi };
  const app = {
    editor,
    commands: buildRegistry(),
    focusCanvas() {},
    run: (name) => ran.push(name),
    isPhoneShell: () => state.phone,
    get cadUi() {
      return state.cadUi;
    },
  };
  const cl = new CommandLine(app);
  document.body.append(cl.el);
  return { cl, editor, app, state, submitted, ran, overlays: () => overlays };
}

const key = (cl, id) => cl.keypad.el.querySelector(`[data-key="${id}"]`);

function tap(cl, id) {
  const ev = new Event('pointerdown', { bubbles: true, cancelable: true });
  key(cl, id).dispatchEvent(ev);
  return ev;
}

function ask(cl, editor, kind, prompt = 'Specify point') {
  editor.request = { kind, prompt, opts: {}, options: [], resolve() {}, reject() {} };
  cl.prompt(prompt, []);
}

describe('numeric quick-entry keypad', () => {
  it('sits closed above the command line with 17 named keys', () => {
    const { cl } = setup();
    const pad = cl.keypad.el;
    expect(pad.classList.contains('keypad')).toBe(true);
    expect(pad.hidden).toBe(true);
    expect(pad.getAttribute('role')).toBe('group');
    expect(pad.getAttribute('aria-label')).toBe('Numeric keypad');
    // Above the input line, after the history and before the selection bar.
    expect(pad.previousElementSibling).toBe(cl.history);
    expect(pad.nextElementSibling).toBe(cl.selbar.el);
    expect(cl.selbar.el.nextElementSibling).toBe(cl.line);

    const keys = [...pad.querySelectorAll('button.key')];
    expect(keys.map((b) => b.dataset.key)).toEqual([
      '1', '2', '3', '@', '<', 'backspace',
      '4', '5', '6', '-', ',', '.',
      '7', '8', '9', '0', 'enter',
    ]);
    for (const b of keys) expect(b.type).toBe('button');
    // Digits and Enter are named by their text; symbols get spoken names.
    for (const d of ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9']) expect(key(cl, d).getAttribute('aria-label')).toBeNull();
    expect(key(cl, ',').getAttribute('aria-label')).toBe('Comma');
    expect(key(cl, '.').getAttribute('aria-label')).toBe('Decimal point');
    expect(key(cl, '-').getAttribute('aria-label')).toBe('Minus');
    expect(key(cl, '@').getAttribute('aria-label')).toBe('Relative @');
    expect(key(cl, '<').getAttribute('aria-label')).toBe('Angle <');
    expect(key(cl, 'backspace').getAttribute('aria-label')).toBe('Backspace');
    expect(key(cl, 'backspace').querySelector('.icon')).toBeTruthy();
    expect(key(cl, 'backspace').textContent).toBe('');
    expect(key(cl, 'enter').getAttribute('aria-label')).toBeNull();
    expect(key(cl, 'enter').textContent).toBe('Enter');
    expect(key(cl, 'enter').querySelector('.icon')).toBeTruthy();
    expect(key(cl, 'enter').classList.contains('key-enter')).toBe(true);
    expect(key(cl, ',').classList.contains('key-sym')).toBe(true);
    expect(key(cl, '1').classList.contains('key-sym')).toBe(false);
  });

  it('uses the backspace icon from the shared icon set', () => {
    expect(hasIcon('backspace')).toBe(true);
    const el = icon('backspace', 20);
    expect(el.tagName.toLowerCase()).toBe('svg');
    expect(el.getAttribute('class')).toBe('icon');
    expect(el.childNodes.length).toBeGreaterThan(0);
  });

  it('orders its keys for the flat single-row sideways tray', () => {
    const { cl } = setup();
    const keys = [...cl.keypad.el.querySelectorAll('button.key')].map((b) => ({
      id: b.dataset.key,
      ln: Number(b.style.getPropertyValue('--ln')),
    }));
    // Every key has its own slot in the sideways row.
    expect(new Set(keys.map((k) => k.ln)).size).toBe(keys.length);
    const order = [...keys].sort((a, b) => a.ln - b.ln).map((k) => k.id);
    expect(order).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', ',', '.', '-', '@', '<', 'backspace', 'enter']);
    // Enter is last in the ordering and hidden sideways (the rail holds a large Enter key).
    expect(order.slice(0, 16)).not.toContain('enter');
  });

  it('appears for point, distance, angle and number prompts, and stays shut for other prompts', () => {
    const { cl, editor } = setup();
    for (const kind of ['point', 'distance', 'angle', 'number']) {
      expect(KEYPAD_KINDS.has(kind)).toBe(true);
      ask(cl, editor, kind);
      expect(cl.keypad.el.hidden).toBe(false);
      expect(cl.el.classList.contains('keypad-open')).toBe(true);
      cl.prompt(null);
      expect(cl.keypad.el.hidden).toBe(true);
      expect(cl.el.classList.contains('keypad-open')).toBe(false);
    }
    for (const kind of ['keyword', 'string', 'select', 'entity', 'text', '']) {
      ask(cl, editor, kind);
      expect(cl.keypad.el.hidden).toBe(true);
      expect(cl.el.classList.contains('keypad-open')).toBe(false);
      cl.prompt(null);
    }
    // Idle again.
    editor.request = null;
    cl.prompt(null);
    expect(cl.keypad.el.hidden).toBe(true);
    expect(cl.el.classList.contains('keypad-open')).toBe(false);
  });

  it('shows only on the touch shell and never over the classic AutoCAD interface', () => {
    const { cl, editor, state } = setup({ phone: false });
    ask(cl, editor, 'point');
    expect(cl.keypad.el.hidden).toBe(true);

    state.phone = true;
    cl.refreshKeypad();
    expect(cl.keypad.el.hidden).toBe(false);

    // Turning the classic interface on folds the keypad away mid-command...
    state.cadUi = true;
    cl.refreshKeypad();
    expect(cl.keypad.el.hidden).toBe(true);

    // ...and leaving it brings the tray back for the running prompt.
    state.cadUi = false;
    cl.refreshKeypad();
    expect(cl.keypad.el.hidden).toBe(false);

    // A computer layout (narrow window or resized screen) folds it too.
    state.phone = false;
    cl.refreshKeypad();
    expect(cl.keypad.el.hidden).toBe(true);
  });

  it('is refreshed when the classic interface is switched on or off', () => {
    const refreshKeypad = vi.fn();
    const app = Object.assign(Object.create(App.prototype), {
      cadUi: false,
      shell: {},
      cmdline: { refreshKeypad, log() {} },
      ribbon: { fit() {} },
      editor: { drawOverlay() {} },
    });
    App.prototype.setCadUi.call(app, true);
    expect(refreshKeypad).toHaveBeenCalledTimes(1);
    expect(app.cadUi).toBe(true);
    App.prototype.setCadUi.call(app, false);
    expect(refreshKeypad).toHaveBeenCalledTimes(2);
  });

  it('marks the command line while the text field itself is focused', () => {
    const { cl } = setup();
    expect(cl.el.classList.contains('typing')).toBe(false);
    cl.input.focus();
    expect(cl.el.classList.contains('typing')).toBe(true);
    cl.input.blur();
    expect(cl.el.classList.contains('typing')).toBe(false);
  });

  it('releases the text field when a numeric prompt starts so the letter keyboard closes and the tray shows', () => {
    const { cl, editor } = setup();
    cl.input.focus();
    expect(cl.el.classList.contains('typing')).toBe(true);
    // A keyword prompt keeps the letter keyboard for typing the answer.
    ask(cl, editor, 'keyword', 'Enter option');
    expect(document.activeElement).toBe(cl.input);
    expect(cl.keypad.el.hidden).toBe(true);
    // A numeric prompt lets the input go.
    ask(cl, editor, 'distance', 'Specify distance');
    expect(document.activeElement).not.toBe(cl.input);
    expect(cl.el.classList.contains('typing')).toBe(false);
    expect(cl.keypad.el.hidden).toBe(false);
    // Tapping back into the input raises the letter keyboard and folds the tray again.
    cl.input.focus();
    expect(cl.el.classList.contains('typing')).toBe(true);
    expect(cl.keypad.el.hidden).toBe(false);
  });

  it('leaves the text field alone on a computer and the classic interface', () => {
    const { cl, editor, state } = setup({ phone: false });
    cl.input.focus();
    ask(cl, editor, 'point');
    expect(document.activeElement).toBe(cl.input);
    expect(cl.keypad.el.hidden).toBe(true);

    state.phone = true;
    state.cadUi = true;
    cl.refreshKeypad();
    expect(document.activeElement).toBe(cl.input);
    expect(cl.keypad.el.hidden).toBe(true);
  });
});

describe('entering values with the keypad', () => {
  it('writes digits and coordinate symbols into the input without taking focus', () => {
    const { cl, editor, overlays } = setup();
    ask(cl, editor, 'point', 'Specify first point');
    const before = overlays();
    // A press on a key cancels the default so the drawing or text field keeps focus.
    const ev = tap(cl, '1');
    expect(ev.defaultPrevented).toBe(true);
    for (const k of ['2', ',', '0']) tap(cl, k);
    expect(cl.input.value).toBe('12,0');
    expect(document.activeElement).not.toBe(cl.input);
    expect(cl.el.classList.contains('typing')).toBe(false);
    expect(cl.input.selectionStart).toBe(4);
    expect(cl.input.selectionEnd).toBe(4);
    expect(overlays()).toBeGreaterThan(before);

    // Relative and polar symbols: @10<-5.5,2
    cl.input.value = '';
    for (const k of ['@', '1', '0', '<', '-', '5', '.', '5', ',', '2']) tap(cl, k);
    expect(cl.input.value).toBe('@10<-5.5,2');
  });

  it('submits with its Enter key like the keyboard Enter', () => {
    const { cl, editor, submitted } = setup();
    ask(cl, editor, 'point', 'Specify first point');
    for (const k of ['0', ',', '0']) tap(cl, k);
    tap(cl, 'enter');
    expect(submitted).toEqual(['0,0']);
    expect(cl.input.value).toBe('');
    expect(cl.input.selectionStart).toBe(0);

    // A second value for the next segment works straight away.
    for (const k of ['1', '2', ',', '0']) tap(cl, k);
    tap(cl, 'enter');
    expect(submitted).toEqual(['0,0', '12,0']);
  });

  it('deletes with backspace, at the caret and over a selection', () => {
    const { cl, editor } = setup();
    ask(cl, editor, 'distance', 'Specify distance');
    // Nothing to delete at the start of an empty input.
    tap(cl, 'backspace');
    expect(cl.input.value).toBe('');

    for (const k of ['1', '2', '.', '5']) tap(cl, k);
    tap(cl, 'backspace');
    expect(cl.input.value).toBe('12.');
    expect(cl.input.selectionStart).toBe(3);
    tap(cl, 'backspace');
    expect(cl.input.value).toBe('12');

    // Insert in the middle of what is already typed.
    cl.input.setSelectionRange(1, 1);
    tap(cl, '0');
    expect(cl.input.value).toBe('102');
    expect(cl.input.selectionStart).toBe(2);

    // Backspace removes the selected characters at once.
    cl.input.setSelectionRange(0, 2);
    tap(cl, 'backspace');
    expect(cl.input.value).toBe('2');
    expect(cl.input.selectionStart).toBe(0);
  });

  it('also answers keyboard activation (click with detail 0) without double-firing taps', () => {
    const { cl, editor } = setup();
    ask(cl, editor, 'number', 'Enter value');
    // A keyboard-activated button click carries detail 0.
    key(cl, '7').click();
    expect(cl.input.value).toBe('7');

    // A real pointer tap sends pointerdown and then a click with detail 1: one key only.
    key(cl, '8').dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true }));
    key(cl, '8').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    expect(cl.input.value).toBe('78');
  });

  it('ignores keys while it is folded away', () => {
    const { cl, editor, submitted } = setup();
    ask(cl, editor, 'point');
    cl.keypad.setVisible(false);
    tap(cl, '5');
    key(cl, 'enter').click();
    expect(cl.input.value).toBe('');
    expect(submitted).toEqual([]);
    expect(document.querySelector('.cmd-log')).toBeNull();
  });

  it('keeps the keypad instance exported as Keypad', () => {
    const { cl } = setup();
    expect(cl.keypad).toBeInstanceOf(Keypad);
  });

  it('highlights only the key under the finger and releases it with the press', () => {
    const { cl, editor } = setup();
    ask(cl, editor, 'point', 'Specify first point');
    tap(cl, '1');
    expect(key(cl, '1').classList.contains('is-down')).toBe(true);
    // The next press moves the highlight instead of leaving keys stuck.
    tap(cl, '2');
    expect(key(cl, '1').classList.contains('is-down')).toBe(false);
    expect(key(cl, '2').classList.contains('is-down')).toBe(true);
    window.dispatchEvent(new Event('pointerup'));
    expect(key(cl, '2').classList.contains('is-down')).toBe(false);
    // A cancelled touch and a window blur release it too.
    tap(cl, '3');
    window.dispatchEvent(new Event('pointercancel'));
    expect(key(cl, '3').classList.contains('is-down')).toBe(false);
    tap(cl, '4');
    window.dispatchEvent(new Event('blur'));
    expect(key(cl, '4').classList.contains('is-down')).toBe(false);
    // Enter pressed with the keyboard (click without a pointer) does not stick either.
    key(cl, 'enter').click();
    expect(cl.keypad.el.querySelector('.is-down')).toBeNull();
  });
});

describe('command line area follows the keypad', () => {
  const rect = (o) => ({ left: 0, right: 390, width: 390, top: 0, bottom: 0, height: 0, ...o });
  const makeApp = (keypadRect, barRect = rect()) => {
    const app = Object.create(App.prototype);
    app.shell = {
      canvasWrap: {
        getBoundingClientRect: () => rect({ top: 48, bottom: 787, height: 739 }),
        querySelector: () => null,
      },
      nav: { getBoundingClientRect: () => rect() },
    };
    app.cmdline = {
      line: { getBoundingClientRect: () => rect({ top: 743, bottom: 787, height: 44 }) },
      keypad: { el: { getBoundingClientRect: () => keypadRect } },
      selbar: { el: { getBoundingClientRect: () => barRect } },
    };
    return app;
  };

  it('rises the view insets and the UCS icon by the keypad tray height', () => {
    const shown = makeApp(rect({ top: 590, bottom: 743, height: 153 }));
    expect(shown.viewInsets().bottom).toBe(787 - 590);
    expect(shown.ucsLift()).toBe(787 - 590 + 8);
    expect(shown.cmdlineTop(shown.cmdline.line.getBoundingClientRect())).toBe(590);

    // Folded away it has no box and changes nothing.
    const hidden = makeApp(rect());
    expect(hidden.viewInsets().bottom).toBe(787 - 743);
    expect(hidden.ucsLift()).toBe(787 - 743 + 8);
    expect(hidden.cmdlineTop(hidden.cmdline.line.getBoundingClientRect())).toBe(743);
  });

  it('uses the taller of the keypad and the selection bar when both have a box', () => {
    const both = makeApp(rect({ top: 600, bottom: 743, height: 143 }), rect({ top: 650, bottom: 743, height: 93 }));
    expect(both.cmdlineTop(both.cmdline.line.getBoundingClientRect())).toBe(600);
  });
});

describe('numeric keypad styles', () => {
  const chrome = compact(css('chrome.css'));
  const touchAt = chrome.indexOf('/* Touch shell ---');
  const cadAt = chrome.indexOf('/* AutoCAD interface on a phone or tablet ---');
  const landscapeAt = chrome.indexOf('@media (orientation: landscape) and (max-height: 560px) and (pointer: coarse)');
  const touch = chrome.slice(touchAt, chrome.indexOf('/* Portrait phones:'));
  const landscape = chrome.slice(landscapeAt, cadAt);

  it('hides the tray by default and lays the keys out as 44 px touch targets', () => {
    expect(chrome).toMatch(/\.keypad \{ display: none; border-top: 1px solid var\(--border-strong\); background: var\(--cmd-bg\);/);
    expect(chrome).toMatch(/\.keypad-keys \{ display: grid; grid-template-columns: repeat\(6, minmax\(0, 1fr\)\); gap: 4px; max-width: 520px; margin: 0 auto; padding: 6px; \}/);
    expect(chrome).toMatch(/\.key \{ display: inline-flex; align-items: center; justify-content: center; min-width: 44px; height: 44px;/);
    // Pressed feedback is driven by a class; browser :active gets stuck when pointerdown cancels focus.
    expect(chrome).toMatch(/\.key\.is-down \{ border-color: var\(--accent\); background: var\(--bg-pressed\); \}/);
    expect(chrome).toMatch(/\.key-enter\.is-down \{ background: var\(--accent-strong\); filter: brightness\(1\.12\); \}/);
    expect(chrome).not.toMatch(/\.key:active/);
    expect(chrome).toMatch(/\.key-enter \{ grid-column: span 2; gap: 6px; border-color: var\(--accent-strong\); background: var\(--accent-strong\); color: var\(--accent-fg\);/);
    expect(chrome).toMatch(/\.key-sym \.icon \{ width: 20px; height: 20px; \}/);
  });

  it('shows the tray on the touch shell only while the input is not focused and the keyboard is not open', () => {
    expect(touch).toMatch(/\.keypad:not\(\[hidden\]\) \{ display: block; \}/);
    expect(touch).toMatch(/\.cmdline\.typing \.keypad, html\.keyboard-open \.keypad \{ display: none; \}/);
    // The classic interface hides it with the other phone-only chrome.
    expect(chrome).toMatch(/html\.cad-ui \.only-phone, html\.cad-ui \.aids-btn, html\.cad-ui \.keypad, html\.cad-ui \.selbar \{ display: none !important; \}/);
  });

  it('turns the command input into a readable field while the tray is open', () => {
    const at = touch.indexOf('.cmdline.keypad-open .cmd-main');
    expect(at).toBeGreaterThan(0);
    const rules = touch.slice(at, touch.indexOf('/* Command suggestions are finger-sized rows'));
    expect(rules).toMatch(/^\.cmdline\.keypad-open \.cmd-main \{ flex-wrap: wrap; row-gap: 4px; \}/);
    expect(rules).toMatch(/\.cmdline\.keypad-open \.cmd-input \{ flex: 1 1 140px; height: 34px; padding: 0 8px; border: 1px solid var\(--border-strong\); border-radius: var\(--r-md\); background: var\(--bg-input\); color: var\(--fg\); \}/);
    expect(rules).toMatch(/\.cmdline\.keypad-open \.cmd-input:focus \{ border-color: var\(--accent\); \}/);
  });

  it('lays the sideways keypad flat in one row of sixteen keys, using the rail Enter', () => {
    expect(landscape).toMatch(/\.keypad-keys \{ grid-template-columns: repeat\(16, minmax\(0, 1fr\)\); gap: 2px; max-width: 860px; padding: 3px 4px; \}/);
    // Keys may be a little narrower than 44 px on the smallest phones instead of overflowing the row.
    expect(landscape).toMatch(/\.keypad \.key \{ min-width: 0; order: var\(--ln\); \}/);
    expect(landscape).toMatch(/\.keypad \.key-enter \{ display: none; \}/);
    // The tray itself stays a single row of 44 px keys (no taller than needed).
    expect(landscape).not.toMatch(/\.keypad-keys \{[^}]*repeat\(10/);
  });

  it('stays out of the way when the visible page is too short for it', () => {
    expect(chrome).toMatch(/@media \(max-height: 180px\) and \(orientation: landscape\) \{ \.viewcube, \.viewnav, \.vp-controls, \.keypad, \.selbar \{ display: none !important; \}/);
    expect(chrome).toMatch(/@media \(max-height: 480px\) and \(orientation: portrait\) and \(pointer: coarse\) \{ \.keypad \{ display: none !important; \} \}/);
  });
});

describe('44 px command suggestions on touch screens', () => {
  const chrome = compact(css('chrome.css'));
  const touchAt = chrome.indexOf('/* Touch shell ---');
  const touch = chrome.slice(touchAt, chrome.indexOf('/* Portrait phones:'));

  it('gives every suggestion row a finger-sized height and bounds the list to the visible page', () => {
    expect(touch).toMatch(/\.cmd-suggest \{ max-height: calc\(var\(--app-h, 100dvh\) \* 0\.55\); overflow-y: auto; overscroll-behavior: contain; touch-action: pan-y; \}/);
    expect(touch).toMatch(/\.cmd-sug \{ min-height: 44px; padding: 8px 10px; \}/);
  });

  it('keeps the desktop suggestion rows as they were and the sideways list scrollable', () => {
    // Base rows stay compact for a mouse; only the touch shell overrides them.
    expect(chrome).toMatch(/\.cmd-sug \{ display: flex; align-items: center; gap: 8px; padding: 5px 8px; border-radius: var\(--r-sm\); cursor: pointer; \}/);
    const landscape = chrome.slice(chrome.indexOf('@media (orientation: landscape) and (max-height: 560px) and (pointer: coarse)'));
    expect(landscape).toMatch(/\.cmd-suggest \{ max-height: 46vh; overflow-y: auto; \}/);
  });
});
