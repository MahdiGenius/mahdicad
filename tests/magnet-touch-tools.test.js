// @vitest-environment jsdom
/**
 * Alignment magnet and touch-friendly measure tools:
 *  - while a segment is drawn, the point resists at the x/y of an existing
 *    endpoint, so the new line meets the old geometry squarely (mouse and touch);
 *  - SCALE by finger measures from where the finger landed, not in absolute
 *    drawing units from the base point (the aiming crosshair floats above the
 *    finger, so the absolute distance starts far out and explodes the scale);
 *  - ROTATE by finger turns relative to the landing angle for the same reason.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { Editor, TOUCH_AIM } from '../src/editor/editor.js';
import { Camera } from '../src/render/camera.js';
import { Drawing } from '../src/core/drawing.js';
import { SpatialIndex } from '../src/core/spatial.js';
import { buildRegistry } from '../src/editor/commands/index.js';

globalThis.requestAnimationFrame ??= (cb) => setTimeout(cb, 0);
globalThis.cancelAnimationFrame ??= (id) => clearTimeout(id);

const flush = () => new Promise((r) => setTimeout(r, 0));
const stub = () => {};
const base = { layer: '0', color: 256, linetype: 'ByLayer', lineweight: -1, ltscale: 1 };

function setup() {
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
  const ed = new Editor({ el: document.createElement('canvas'), renderer, camera, overlay: { draw: stub }, ui, commands: buildRegistry(), app });
  ed.attach({ drawing, index, selection: new Set(), viewStack: [] });
  const add = (e) => drawing.transaction('Add', () => drawing.add({ ...base, ...e }));
  const type = async (...inputs) => {
    for (const s of inputs) {
      ed.submit(s);
      await flush();
    }
  };
  const fire = (kind, sx, sy, typeName, id) => {
    const e = new MouseEvent(kind, { clientX: sx, clientY: sy, button: 0, bubbles: true });
    Object.defineProperties(e, { pointerId: { value: id }, pointerType: { value: typeName } });
    ed.el.dispatchEvent(e);
  };
  const touch = (kind, sx, sy, id = 1) => fire(kind, sx, sy, 'touch', id);
  const mouse = (kind, sx, sy) => fire(kind, sx, sy, 'mouse', 9);
  const S = (x, y) => ed.camera.toScreen(x, y);
  // Tap so the aiming crosshair (above the fingertip) lands on world (x, y).
  const tapWorld = (x, y) => {
    const s = S(x, y);
    touch('pointerdown', s.x, s.y + TOUCH_AIM.offset);
    touch('pointerup', s.x, s.y + TOUCH_AIM.offset);
  };
  const clickWorld = (x, y) => {
    const s = S(x, y);
    mouse('pointerdown', s.x, s.y);
    mouse('pointerup', s.x, s.y);
  };
  const lines = () => [...drawing.entities.values()].filter((e) => e.type === 'line');
  return { ed, drawing, buzzed, add, type, touch, mouse, S, tapWorld, clickWorld, lines };
}

describe('alignment magnet while drawing', () => {
  let t;
  afterEach(async () => {
    t.ed.cancelAll();
    await flush();
    t.ed.detach();
  });

  it('starts with Polar and Object Snap Tracking off, like AutoCAD', () => {
    t = setup();
    expect(t.ed.settings.osnap).toBe(true);
    expect(t.ed.settings.polar).toBe(false);
    expect(t.ed.settings.otrack).toBe(false);
  });

  it('mouse: the third side of a square resists at the first corner x', async () => {
    t = setup();
    t.ed.settings.polar = true; // polar + magnet land the exact corner
    t.add({ type: 'line', x1: 0, y1: 0, x2: 40, y2: 0 });
    t.add({ type: 'line', x1: 40, y1: 0, x2: 40, y2: 40 });
    await t.type('LINE');
    t.clickWorld(40, 40);
    await flush();
    // Aim a little past the corner in x (2 units = 8 px) and a little off in y.
    const s = t.S(2, 41.5);
    t.mouse('pointermove', s.x, s.y);
    expect(t.ed.cursor.fx).toBeCloseTo(0, 9);
    expect(t.ed.cursor.fy).toBeCloseTo(40, 9);
    t.clickWorld(2, 41.5);
    await flush();
    t.ed.cancelAll();
    await flush();
    const third = t.lines().at(-1);
    expect([third.x1, third.y1, third.x2, third.y2]).toEqual([40, 40, 0, 40]);
  });

  it('touch: the third side resists at the corner and buzzes when it catches', async () => {
    t = setup();
    t.ed.settings.polar = true;
    t.add({ type: 'line', x1: 0, y1: 0, x2: 40, y2: 0 });
    t.add({ type: 'line', x1: 40, y1: 0, x2: 40, y2: 40 });
    await t.type('LINE');
    t.tapWorld(40, 40);
    await flush();
    const s = t.S(2, 41);
    t.touch('pointerdown', s.x, s.y + TOUCH_AIM.offset);
    expect(t.ed.cursor.fx).toBeCloseTo(0, 9);
    expect(t.ed.cursor.fy).toBeCloseTo(40, 9);
    expect(t.buzzed.mock.calls.map((c) => c[0])).toContain('snap');
    t.touch('pointerup', s.x, s.y + TOUCH_AIM.offset);
    await flush();
    t.ed.cancelAll();
    await flush();
    const third = t.lines().at(-1);
    expect([third.x1, third.y1, third.x2, third.y2]).toEqual([40, 40, 0, 40]);
  });

  it('resists where the new line crosses an existing line', async () => {
    t = setup();
    t.ed.settings.polar = true;
    t.add({ type: 'line', x1: 20, y1: 0, x2: 20, y2: 50 });
    await t.type('LINE');
    t.clickWorld(60, 30);
    await flush();
    const s = t.S(22, 31);
    t.mouse('pointermove', s.x, s.y);
    expect(t.ed.cursor.fx).toBeCloseTo(20, 9);
    expect(t.ed.cursor.fy).toBeCloseTo(30, 9);
    t.clickWorld(22, 31);
    await flush();
    t.ed.cancelAll();
    await flush();
    const seg = t.lines().at(-1);
    expect([seg.x1, seg.y1, seg.x2, seg.y2]).toEqual([60, 30, 20, 30]);
  });

  it('does not axis-lock while moving an existing object', async () => {
    t = setup();
    t.add({ type: 'line', x1: 0, y1: 0, x2: 40, y2: 0 });
    t.add({ type: 'line', x1: 40, y1: 0, x2: 40, y2: 40 });
    t.ed.setSelection([2]);
    await t.type('MOVE');
    t.clickWorld(40, 40);
    await flush();
    // Near the corner x=0 where the drawing magnet would lock fx (as in the
    // LINE test above): a move point must follow the cursor freely in x.
    const s = t.S(2, 41.5);
    t.mouse('pointermove', s.x, s.y);
    expect(t.ed.cursor.fx).toBeCloseTo(2, 9);
  });

  it('does not axis-lock the MTEXT opposite corner onto existing geometry', async () => {
    t = setup();
    t.add({ type: 'line', x1: 0, y1: 0, x2: 40, y2: 0 });
    await t.type('MTEXT', '0,20');
    // Near the endpoint x = 0 where the drawing magnet would lock fx.
    const s = t.S(2, 30);
    t.mouse('pointermove', s.x, s.y);
    expect(t.ed.cursor.fx).toBeCloseTo(2, 9);
    expect(t.ed.cursor.fy).toBeCloseTo(30, 9);
  });

  it('leaves a deliberate diagonal alone when nothing is near to align with', async () => {
    t = setup();
    t.add({ type: 'line', x1: 0, y1: 0, x2: 10, y2: 0 });
    await t.type('LINE');
    t.clickWorld(0, 0);
    await flush();
    const s = t.S(30, 25);
    t.mouse('pointermove', s.x, s.y);
    expect(t.ed.cursor.fx).toBeCloseTo(30, 9);
    expect(t.ed.cursor.fy).toBeCloseTo(25, 9);
  });
});

describe('touch scale and rotate measure from the landing point', () => {
  let t;
  afterEach(async () => {
    t.ed.cancelAll();
    await flush();
    t.ed.detach();
  });

  it('SCALE by finger doubles when the drag doubles its distance from the base', async () => {
    t = setup();
    t.add({ type: 'line', x1: 0, y1: 0, x2: 10, y2: 0 });
    t.ed.setSelection([1]);
    await t.type('SCALE');
    t.tapWorld(0, 0);
    await flush();
    // Finger lands aiming at (10,0): that distance becomes factor 1.
    const down = t.S(10, 0);
    t.touch('pointerdown', down.x, down.y + TOUCH_AIM.offset);
    expect(t.ed.factorFromPoint({ x: 0, y: 0 }, { x: 20, y: 0 })).toBeCloseTo(2, 9);
    // Drag to twice the landing distance and lift.
    const up = t.S(20, 0);
    t.touch('pointermove', up.x, up.y + TOUCH_AIM.offset);
    t.touch('pointerup', up.x, up.y + TOUCH_AIM.offset);
    await flush();
    const e = t.drawing.get(1);
    expect(e.x2).toBeCloseTo(20, 6);
    expect(e.y2).toBeCloseTo(0, 6);
  });

  it('ROTATE by finger turns relative to the landing angle', async () => {
    t = setup();
    t.add({ type: 'line', x1: 0, y1: 0, x2: 10, y2: 0 });
    t.ed.setSelection([1]);
    await t.type('ROTATE');
    t.tapWorld(0, 0);
    await flush();
    // Finger lands aiming straight up (90 deg), then drags to aim along +x:
    // a relative rotation is -90 deg, landing the tip at (0,-10).
    const down = t.S(0, 10);
    t.touch('pointerdown', down.x, down.y + TOUCH_AIM.offset);
    const up = t.S(10, 0);
    t.touch('pointermove', up.x, up.y + TOUCH_AIM.offset);
    t.touch('pointerup', up.x, up.y + TOUCH_AIM.offset);
    await flush();
    const e = t.drawing.get(1);
    expect(e.x2).toBeCloseTo(0, 5);
    expect(e.y2).toBeCloseTo(-10, 5);
  });
});
