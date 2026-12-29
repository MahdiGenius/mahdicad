// @vitest-environment jsdom
/**
 * Phone drawing feel: short vibration pulses on snaps, picks and selection
 * windows (with a Settings switch), and grips that are drawn larger and caught
 * with a fingertip on touch screens.
 */
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { Editor, TOUCH_AIM, TOUCH_GRIP, gripSizePx, DEFAULT_SETTINGS } from '../src/editor/editor.js';
import { Camera } from '../src/render/camera.js';
import { Drawing } from '../src/core/drawing.js';
import { SpatialIndex } from '../src/core/spatial.js';
import { buildRegistry } from '../src/editor/commands/index.js';
import { HAPTIC_PATTERNS, supportsHaptics, haptic } from '../src/ui/haptics.js';
import { settingsDialog } from '../src/ui/dialogs.js';

globalThis.requestAnimationFrame ??= (cb) => setTimeout(cb, 0);
globalThis.cancelAnimationFrame ??= (id) => clearTimeout(id);

const flush = () => new Promise((r) => setTimeout(r, 0));
const stub = () => {};
const base = { layer: '0', color: 256, linetype: 'ByLayer', lineweight: -1, ltscale: 1 };

function setup(settings) {
  const drawing = new Drawing();
  const index = new SpatialIndex(drawing);
  drawing.on((c) => index.applyChange(c));
  const renderer = { setSelection: stub, setPreview: stub, setDragMatrix: stub, setHidden: stub, setHover: stub, invalidate: stub, rebuildAll: stub };
  const camera = new Camera();
  camera.setSize(1000, 800);
  camera.state = { cx: 0, cy: 0, scale: 4 };
  const buzzed = vi.fn();
  const ui = { prompt: stub, log: stub, coords: stub, input: () => '', setInput: stub, contextMenu: stub, toast: stub, haptic: buzzed };
  const app = { clipboard: null, undo: () => drawing.undo(), redo: () => drawing.redo(), pushView: stub, zoomPrevious: stub };
  const ed = new Editor({ el: document.createElement('canvas'), renderer, camera, overlay: { draw: stub }, ui, commands: buildRegistry(), app, settings });
  ed.attach({ drawing, index, selection: new Set(), viewStack: [] });
  const add = (e) => drawing.transaction('Add', () => drawing.add({ ...base, ...e }));
  const type = async (...inputs) => {
    for (const s of inputs) {
      ed.submit(s);
      await flush();
    }
  };
  const touch = (kind, sx, sy, id = 1) => {
    const e = new MouseEvent(kind, { clientX: sx, clientY: sy, button: 0, bubbles: true });
    Object.defineProperties(e, { pointerId: { value: id }, pointerType: { value: 'touch' } });
    ed.el.dispatchEvent(e);
  };
  const tap = (sx, sy, id = 1) => {
    touch('pointerdown', sx, sy, id);
    touch('pointerup', sx, sy, id);
  };
  const mouse = (kind, sx, sy) => {
    const e = new MouseEvent(kind, { clientX: sx, clientY: sy, button: 0, bubbles: true });
    Object.defineProperties(e, { pointerId: { value: 9 }, pointerType: { value: 'mouse' } });
    ed.el.dispatchEvent(e);
  };
  return { ed, drawing, buzzed, add, type, touch, tap, mouse };
}

const kinds = (buzzed) => buzzed.mock.calls.map((c) => c[0]);

describe('haptic helper', () => {
  it('plays a short pattern for a snap, a pick and a window, each different', () => {
    const vibrate = vi.fn(() => true);
    expect(haptic('snap', { nav: { vibrate } })).toBe(true);
    expect(haptic('pick', { nav: { vibrate } })).toBe(true);
    expect(haptic('window', { nav: { vibrate } })).toBe(true);
    expect(vibrate.mock.calls.map((c) => c[0])).toEqual([HAPTIC_PATTERNS.snap, HAPTIC_PATTERNS.pick, HAPTIC_PATTERNS.window]);
    expect(HAPTIC_PATTERNS.snap).toBeGreaterThan(0);
    expect(HAPTIC_PATTERNS.pick).toBeGreaterThan(0);
    expect(Array.isArray(HAPTIC_PATTERNS.window) && HAPTIC_PATTERNS.window.length > 1).toBe(true);
  });

  it('does nothing without vibration, when switched off, or when the browser blocks it', () => {
    expect(haptic('snap', { nav: {} })).toBe(false);
    expect(haptic('snap', { nav: null })).toBe(false);
    const vibrate = vi.fn(() => true);
    expect(haptic('snap', { nav: { vibrate }, enabled: false })).toBe(false);
    expect(haptic('unknown-kind', { nav: { vibrate } })).toBe(false);
    expect(vibrate).not.toHaveBeenCalled();
    expect(haptic('pick', { nav: { vibrate: () => false } })).toBe(false);
    expect(
      haptic('pick', {
        nav: {
          vibrate: () => {
            throw new Error('blocked');
          },
        },
      }),
    ).toBe(false);
    expect(supportsHaptics({ vibrate: () => true })).toBe(true);
    expect(supportsHaptics({})).toBe(false);
    expect(supportsHaptics(null)).toBe(false);
  });
});

describe('haptics while drawing with a finger', () => {
  let t;
  afterEach(async () => {
    t.ed.cancelAll();
    await flush();
    t.ed.detach();
  });

  it('feels a snap point when the aiming crosshair catches it, once per catch', async () => {
    t = setup();
    t.add({ type: 'line', x1: 0, y1: 0, x2: 50, y2: 0 });
    await t.type('LINE');
    const end = t.ed.camera.toScreen(0, 0);

    // The same snap under a mouse pointer stays quiet: no vibration on a computer.
    t.ed.lastPointerType = 'mouse';
    t.mouse('pointermove', end.x + 12, end.y);
    expect(t.buzzed).not.toHaveBeenCalled();

    // A finger aiming 12 px off the endpoint (inside the 24 px touch aperture) feels it.
    t.touch('pointerdown', end.x + 12, end.y + TOUCH_AIM.offset);
    expect(kinds(t.buzzed)).toEqual(['snap']);
    // Sliding a little while still on the same endpoint does not buzz again.
    t.touch('pointermove', end.x + 10, end.y + TOUCH_AIM.offset);
    expect(kinds(t.buzzed)).toEqual(['snap']);
    // Sliding off the snap and back to it feels it a second time.
    t.touch('pointermove', 300, 500);
    expect(kinds(t.buzzed)).toEqual(['snap']);
    t.touch('pointermove', end.x + 8, end.y + TOUCH_AIM.offset);
    expect(kinds(t.buzzed)).toEqual(['snap', 'snap']);
    // Lifting places the point on the endpoint without another buzz.
    t.touch('pointerup', end.x + 8, end.y + TOUCH_AIM.offset);
    await flush();
    expect(t.ed.lastPoint).toEqual({ x: 0, y: 0 });
    expect(kinds(t.buzzed)).toEqual(['snap', 'snap']);
  });

  it('can be switched off in the settings', async () => {
    t = setup({ haptics: false });
    t.add({ type: 'line', x1: 0, y1: 0, x2: 50, y2: 0 });
    await t.type('LINE');
    const end = t.ed.camera.toScreen(0, 0);
    t.touch('pointerdown', end.x + 12, end.y + TOUCH_AIM.offset);
    t.touch('pointerup', end.x + 12, end.y + TOUCH_AIM.offset);
    await flush();
    expect(t.ed.lastPoint).toEqual({ x: 0, y: 0 });
    expect(t.buzzed).not.toHaveBeenCalled();
  });

  it('buzzes for a tapped object and with a double pulse for a window, but not for an empty window', async () => {
    t = setup();
    const a = t.add({ type: 'line', x1: 0, y1: 0, x2: 10, y2: 0 });
    const b = t.add({ type: 'line', x1: 0, y1: 30, x2: 10, y2: 30 });

    // Tap on object A: it is picked.
    t.tap(520, 400);
    expect([...t.ed.selection]).toEqual([a.id]);
    expect(kinds(t.buzzed)).toEqual(['pick']);

    // A tap on empty space drops the selection without a buzz.
    t.buzzed.mockClear();
    t.tap(440, 340);
    expect(t.ed.selection.size).toBe(0);
    expect(t.buzzed).not.toHaveBeenCalled();

    // First tap starts a window; the second (aimed with the crosshair) catches object B.
    t.tap(440, 340, 2);
    expect(t.ed.window).toBeTruthy();
    expect(t.buzzed).not.toHaveBeenCalled();
    t.touch('pointerdown', 580, 200 + TOUCH_AIM.offset, 3);
    t.touch('pointerup', 580, 200 + TOUCH_AIM.offset, 3);
    expect(t.ed.window).toBeNull();
    expect([...t.ed.selection]).toEqual([b.id]);
    expect(kinds(t.buzzed)).toEqual(['window']);

    // Drop the selection, then two taps around an empty corner: nothing to buzz about.
    t.buzzed.mockClear();
    t.tap(440, 340, 4);
    expect(t.ed.selection.size).toBe(0);
    t.tap(440, 340, 5);
    t.touch('pointerdown', 480, 160 + TOUCH_AIM.offset, 6);
    t.touch('pointerup', 480, 160 + TOUCH_AIM.offset, 6);
    expect(t.ed.window).toBeNull();
    expect(t.ed.selection.size).toBe(0);
    expect(t.buzzed).not.toHaveBeenCalled();
  });

  it('buzzes when a command picks an object, and when a grip is taken', async () => {
    t = setup();
    t.add({ type: 'line', x1: 0, y1: 0, x2: 30, y2: 0 });
    await t.type('FILLET');
    expect(t.ed.request.kind).toBe('entity');
    // Finger below the line so the offset crosshair sits on it.
    t.touch('pointerdown', 560, 400 + TOUCH_AIM.offset);
    t.touch('pointerup', 560, 400 + TOUCH_AIM.offset);
    await flush();
    expect(t.ed.request?.prompt).toContain('second object');
    expect(kinds(t.buzzed)).toEqual(['pick']);
    t.ed.cancelAll();
    await flush();

    // Select the line with a tap, then take its start grip with a fingertip.
    t.buzzed.mockClear();
    t.tap(560, 400);
    expect(t.ed.selection.size).toBe(1);
    expect(kinds(t.buzzed)).toEqual(['pick']);
    t.tap(500, 400 + 21, 2);
    await flush();
    expect(t.ed.active?.def.name).toBe('GRIPEDIT');
    expect(kinds(t.buzzed)).toEqual(['pick', 'pick']);
  });
});

describe('touch polar tracking precision', () => {
  let t;
  afterEach(async () => {
    if (!t) return;
    t.ed.cancelAll();
    await flush();
    t.ed.detach();
    t = undefined;
  });

  const tapTarget = async (targetX, targetY, wobbleX = 0, wobbleY = 0, id = 1) => {
    // A finger below the target so the offset crosshair lands on the target plus the wobble.
    t.tap(targetX + wobbleX, targetY + wobbleY + TOUCH_AIM.offset, id);
    await flush();
  };
  const allLines = () => [...t.drawing.entities.values()].filter((e) => e.type === 'line');

  it('snaps 20 px fingertip wobble into exact orthogonal square sides', async () => {
    t = setup({ osnap: false, otrack: false, polar: true, polarInc: 90, grid: false });
    await t.type('LINE');
    // Camera: centre (500, 400), scale 4 px per unit. Target world corners (0,0), (50,0), (50,50), (0,50).
    await tapTarget(500, 400);
    await tapTarget(700, 400, 0, 20, 2); // 20 px below a horizontal target
    await tapTarget(700, 200, -20, 0, 3); // 20 px left of a vertical target
    await tapTarget(500, 200, 0, 20, 4); // 20 px below a horizontal target
    await t.type('');
    const lines = allLines();
    expect(lines).toHaveLength(3);
    const [a, b, c] = lines;
    expect(a).toMatchObject({ x1: 0, y1: 0, x2: 50, y2: 0 });
    expect(b).toMatchObject({ x1: 50, y1: 0, x2: 50, y2: 50 });
    expect(c).toMatchObject({ x1: 50, y1: 50, x2: 0, y2: 50 });
    // Exact axes, no floating-point residue from cos(pi/2) or sin(pi).
    expect(a.y1).toBe(0);
    expect(a.y2).toBe(0);
    expect(b.x1).toBe(50);
    expect(b.x2).toBe(50);
    expect(c.y1).toBe(50);
    expect(c.y2).toBe(50);
  });

  it('keeps a short deliberate diagonal diagonal', async () => {
    t = setup({ osnap: false, otrack: false, polar: true, polarInc: 90, grid: false });
    await t.type('LINE');
    await tapTarget(500, 400);
    await tapTarget(524, 376, 0, 0, 2); // world (6,6), 45 degrees, 34 px long
    await t.type('');
    const [line] = allLines();
    expect(line.x2).toBeCloseTo(6);
    expect(line.y2).toBeCloseTo(6);
  });
});

describe('larger touch grips', () => {
  let t;
  afterEach(async () => {
    if (!t) return;
    t.ed.cancelAll();
    await flush();
    t.ed.detach();
    t = undefined;
  });

  it('scales the grip square on touch screens only', () => {
    expect(gripSizePx(5, false)).toBe(5);
    expect(gripSizePx(5, true)).toBe(TOUCH_GRIP.min);
    expect(gripSizePx(5, true)).toBe(9);
    expect(gripSizePx(3, true)).toBe(9);
    expect(gripSizePx(12, true)).toBe(22);
    expect(gripSizePx(undefined, true)).toBe(9);
    expect(gripSizePx(0, false)).toBe(DEFAULT_SETTINGS.gripSize);
  });

  it('draws touch grips bigger and returns to the normal size with a mouse', () => {
    t = setup();
    const line = t.add({ type: 'line', x1: 0, y1: 0, x2: 30, y2: 0 });
    let state = null;
    t.ed.overlay.draw = (s) => (state = s);
    t.tap(560, 400);
    expect([...t.ed.selection]).toEqual([line.id]);
    t.ed.drawOverlay(true);
    expect(state.gripSize).toBe(gripSizePx(5, true));
    expect(state.grips.length).toBeGreaterThan(0);

    // A mouse click on the line keeps it selected and brings back the normal grip size.
    t.mouse('pointerdown', 580, 400);
    t.mouse('pointerup', 580, 400);
    t.ed.drawOverlay(true);
    expect(state.gripSize).toBe(5);
  });

  it('catches a grip from 21 px away with a fingertip, but not from 30 px', async () => {
    t = setup();
    t.add({ type: 'line', x1: 0, y1: 0, x2: 30, y2: 0 });
    t.tap(560, 400);
    expect(t.ed.selection.size).toBe(1);
    // Start grip is at (500, 400); 21 px below it is outside the old 18 px touch
    // radius and inside the fingertip-sized one, and 60 px from the next grip.
    t.tap(500, 400 + 21, 2);
    await flush();
    expect(t.ed.active?.def.name).toBe('GRIPEDIT');
    t.ed.cancelAll();
    await flush();

    // 30 px away is too far for the grip; the tap lands on empty space and clears the selection.
    t.ed.setSelection([1]);
    t.tap(500, 400 + 30, 3);
    await flush();
    expect(t.ed.active).toBeNull();
    expect(t.ed.selection.size).toBe(0);
  });

  it('keeps the mouse grip hit area as it was', async () => {
    t = setup();
    t.add({ type: 'line', x1: 0, y1: 0, x2: 30, y2: 0 });
    t.ed.setSelection([1]);
    // 10 px below the start grip: farther than gripSize + 2 px, so a mouse does not grab it.
    t.mouse('pointerdown', 500, 410);
    t.mouse('pointerup', 500, 410);
    await flush();
    expect(t.ed.active).toBeNull();
    // Clicking empty canvas began a selection window; drop it before the next click.
    t.ed.cancelAll();
    expect(t.ed.window).toBeNull();
    // 5 px below it: inside the mouse grip box.
    t.ed.setSelection([1]);
    t.mouse('pointerdown', 500, 405);
    t.mouse('pointerup', 500, 405);
    await flush();
    expect(t.ed.active?.def.name).toBe('GRIPEDIT');
  });
});

describe('Settings vibration switch', () => {
  let originalMatchMedia;
  beforeAll(() => {
    HTMLDialogElement.prototype.showModal = function () {
      this.setAttribute('open', '');
    };
    HTMLDialogElement.prototype.close = function () {
      this.removeAttribute('open');
    };
    originalMatchMedia = window.matchMedia;
  });

  afterEach(() => {
    document.querySelectorAll('dialog').forEach((d) => d.remove());
    if (originalMatchMedia === undefined) delete window.matchMedia;
    else window.matchMedia = originalMatchMedia;
    try {
      delete navigator.vibrate;
    } catch {
      /* ignore */
    }
  });

  // jsdom has no media queries: answer which kinds of device the window stands for.
  const stubMatchMedia = (coarse) => {
    window.matchMedia = (q) => ({
      matches: q === '(any-pointer: coarse)' && coarse,
      media: q,
      onchange: null,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
      dispatchEvent: () => false,
    });
  };
  const makeApp = () => ({
    settings: { ...DEFAULT_SETTINGS, showUcs: true, showCmdLine: true, trackpadPan: true },
    themePref: 'dark',
    setSetting: vi.fn(),
    setTheme: vi.fn(),
    setCadUi: vi.fn(),
  });
  const row = (dlg) => [...dlg.querySelectorAll('label.check')].find((l) => l.textContent.includes('Vibrate on snaps and picks'));

  it('appears on touch devices that can vibrate and saves when switched off', async () => {
    Object.defineProperty(navigator, 'vibrate', { configurable: true, writable: true, value: vi.fn(() => true) });
    stubMatchMedia(true);
    const app = makeApp();
    const p = settingsDialog(app);
    const dlg = document.querySelector('dialog[open]');
    const label = row(dlg);
    expect(label).toBeTruthy();
    const box = label.querySelector('input');
    expect(box.checked).toBe(true);
    box.checked = false;
    [...dlg.querySelectorAll('.dialog-actions button')].find((b) => b.textContent === 'OK').click();
    await p;
    expect(app.setSetting).toHaveBeenCalledWith('haptics', false);
  });

  it('is hidden where the browser cannot vibrate', async () => {
    stubMatchMedia(true);
    const app = makeApp();
    const p = settingsDialog(app);
    const dlg = document.querySelector('dialog[open]');
    expect(row(dlg)).toBeUndefined();
    [...dlg.querySelectorAll('.dialog-actions button')].find((b) => b.textContent === 'OK').click();
    await p;
    expect(app.setSetting).not.toHaveBeenCalledWith('haptics', expect.anything());
  });

  it('is hidden on a computer, even one whose browser exposes vibration', async () => {
    Object.defineProperty(navigator, 'vibrate', { configurable: true, writable: true, value: vi.fn(() => true) });
    stubMatchMedia(false);
    const app = makeApp();
    const p = settingsDialog(app);
    const dlg = document.querySelector('dialog[open]');
    expect(row(dlg)).toBeUndefined();
    [...dlg.querySelectorAll('.dialog-actions button')].find((b) => b.textContent === 'OK').click();
    await p;
    expect(app.setSetting).not.toHaveBeenCalledWith('haptics', expect.anything());
  });
});
