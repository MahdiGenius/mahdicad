// @vitest-environment jsdom
/**
 * Zoom feedback: the zoom % readout relative to the fit view, the "Fit drawing"
 * locator for when zooming far out shrinks the drawing below a fingertip, and
 * the editor plumbing (reference scale, caching, tap-to-fit, hover, fade).
 */
import { describe, it, expect, afterEach } from 'vitest';
import {
  EMPTY_EXTENTS,
  LOCATOR_BOX,
  LOCATOR_PILL_W,
  LOCATOR_PILL_H,
  ZOOM_HUD_MS,
  ZOOM_HUD_FADE_MS,
  fitBoxFor,
  fitScaleFor,
  formatZoomPercent,
  inLocator,
  locatorFor,
  zoomPercent,
} from '../src/editor/viewfeedback.js';
import { Editor } from '../src/editor/editor.js';
import { Overlay } from '../src/editor/overlay.js';
import { Camera, clampScale, MIN_SCALE, MAX_SCALE } from '../src/render/camera.js';
import { Drawing } from '../src/core/drawing.js';
import { SpatialIndex } from '../src/core/spatial.js';
import { buildRegistry } from '../src/editor/commands/index.js';

globalThis.requestAnimationFrame ??= (cb) => setTimeout(cb, 0);
globalThis.cancelAnimationFrame ??= (id) => clearTimeout(id);

const flush = () => new Promise((r) => setTimeout(r, 0));

function setup(insets = null, extraUi = {}) {
  const drawing = new Drawing();
  const index = new SpatialIndex(drawing);
  drawing.on((c) => index.applyChange(c));
  const states = [];
  const stub = () => {};
  const renderer = {
    setSelection: stub,
    setPreview: stub,
    setDragMatrix: stub,
    setHidden: stub,
    setHover: stub,
    invalidate: stub,
    rebuildAll: stub,
  };
  const camera = new Camera();
  camera.setSize(1000, 800);
  const ui = {
    prompt: stub,
    log: stub,
    coords: stub,
    input: () => '',
    setInput: stub,
    contextMenu: stub,
    toast: stub,
  };
  if (insets) ui.viewInsets = () => ({ ...insets });
  Object.assign(ui, extraUi);
  const ed = new Editor({
    el: document.createElement('canvas'),
    renderer,
    camera,
    overlay: { draw: (s) => states.push(s) },
    ui,
    commands: buildRegistry(),
    app: { pushView: stub },
  });
  ed.attach({ drawing, index, selection: new Set(), viewStack: [] });
  open.push(ed);
  return { ed, drawing, camera, states };
}

function addLine(drawing, x2 = 100, y2 = 100) {
  drawing.transaction('Box', () => drawing.add({ type: 'line', layer: '0', x1: 0, y1: 0, x2, y2 }));
}

const paint = (ed, states) => {
  ed.drawOverlay(true);
  return states.at(-1);
};

const pointer = (x, y, extra = {}) => ({
  pointerId: 1,
  pointerType: 'mouse',
  button: 0,
  shiftKey: false,
  clientX: x,
  clientY: y,
  preventDefault() {},
  ...extra,
});

const open = [];
afterEach(() => {
  for (const ed of open.splice(0)) ed.detach();
});

describe('fitScaleFor and fitBoxFor', () => {
  it('matches Camera.fit for raw canvases', () => {
    for (const [w, h] of [
      [1000, 800],
      [390, 700],
      [844, 344],
      [640, 480],
    ]) {
      for (const box of [
        [0, 0, 100, 100],
        [-20, -40, 240, 120],
        [0, 0, 500, 10],
        [10, 10, 10.5, 60],
      ]) {
        const cam = new Camera();
        cam.setSize(w, h);
        cam.fit(box[0], box[1], box[2], box[3], 24);
        expect(fitScaleFor(box, w, h)).toBeCloseTo(cam.scale, 12);
      }
    }
  });

  it('keeps the drawing clear of insets the way fitView does', () => {
    const cam = new Camera();
    cam.setSize(1000, 800);
    const ins = { top: 0, right: 50, bottom: 60, left: 0 };
    const box = [-2, -2, 102, 102];
    cam.fit(...box, 24);
    const inner = Math.min((1000 - 50 - 48) / 104, (800 - 60 - 48) / 104);
    cam.zoomAt(500, 400, inner / cam.scale);
    expect(fitScaleFor(box, 1000, 800, ins, 24)).toBeCloseTo(cam.scale, 12);
    // Insets never make the fit larger than the plain canvas fit.
    expect(fitScaleFor(box, 1000, 800, ins, 24)).toBeLessThanOrEqual(fitScaleFor(box, 1000, 800));
  });

  it('gives up its margins on a canvas too short for them, like Camera.fit', () => {
    // A collapsed (hidden) canvas keeps a finite scale instead of zooming out to nothing.
    expect(fitScaleFor([0, 0, 10, 10], 0, 0)).toBe(MAX_SCALE);
    // Narrow strip: margin 24 on 30 px leaves 15 px rather than 0.
    const cam = new Camera();
    cam.setSize(30, 800);
    cam.fit(0, 0, 1, 50, 24);
    expect(fitScaleFor([0, 0, 1, 50], 30, 800)).toBeCloseTo(cam.scale, 12);
  });

  it('pads extents by 2% of the longer side and treats a lone point as unfittable', () => {
    expect(fitBoxFor(null)).toEqual(EMPTY_EXTENTS);
    expect(fitBoxFor([0, 0, 100, 50])).toEqual([-2, -2, 102, 52]);
    expect(fitBoxFor([5, 5, 5, 5])).toBeNull();
    // A side too thin to see still pads by the longer side.
    expect(fitBoxFor([0, 0, 0, 50])).toEqual([-1, -1, 1, 51]);
  });
});

describe('zoom percentage', () => {
  it('is relative to the fit scale', () => {
    expect(zoomPercent(1, 1)).toBe(100);
    expect(zoomPercent(2, 4)).toBe(50);
    expect(zoomPercent(0.02, 4)).toBe(0.5);
    expect(zoomPercent(0, 4)).toBe(0);
    expect(zoomPercent(NaN, 4)).toBe(0);
    expect(zoomPercent(1, 0)).toBe(0);
  });

  it('formats whole percentages above 100 and three significant digits below', () => {
    expect(formatZoomPercent(100)).toBe('100%');
    expect(formatZoomPercent(42.123)).toBe('42.1%');
    expect(formatZoomPercent(0.5)).toBe('0.5%');
    expect(formatZoomPercent(0.01234)).toBe('0.0123%');
    expect(formatZoomPercent(0.00001234)).toBe('0.0000123%');
    expect(formatZoomPercent(101.6)).toBe('102%');
    expect(formatZoomPercent(160)).toBe('160%');
    expect(formatZoomPercent(1.234e9)).toBe('1.2e9%');
    expect(formatZoomPercent(0)).toBe('');
    expect(formatZoomPercent(NaN)).toBe('');
  });
});

describe('drawing locator placement', () => {
  const cameraAt = (scale, w = 1000, h = 800) => {
    const cam = new Camera();
    cam.setSize(w, h);
    cam.cx = 50;
    cam.cy = 50;
    cam.scale = scale;
    return cam;
  };

  it('stays hidden while the drawing is at least a fingertip wide on screen', () => {
    expect(locatorFor([0, 0, 100, 100], cameraAt(10))).toBeNull();
    expect(locatorFor([0, 0, 100, 100], cameraAt(0.28))).toBeNull(); // 28 px
    expect(locatorFor([0, 0, 100, 100], cameraAt(0.279))).not.toBeNull();
    expect(locatorFor(null, cameraAt(0.001))).toBeNull();
  });

  it('frames the spot with a fixed size and places a Fit drawing pill below it', () => {
    const loc = locatorFor([0, 0, 100, 100], cameraAt(0.1), { top: 0, right: 0, bottom: 60, left: 0 });
    expect(loc).toBeTruthy();
    expect(loc.label).toBe('Fit drawing');
    expect(loc.box.w).toBe(LOCATOR_BOX);
    expect(loc.box.h).toBe(LOCATOR_BOX);
    expect(loc.pill.w).toBe(LOCATOR_PILL_W);
    expect(loc.pill.h).toBe(LOCATOR_PILL_H);
    // Extents centred at screen (500, 400): frame is centred there, pill 6 px below it.
    expect(loc.box.x + loc.box.w / 2).toBeCloseTo(500, 6);
    expect(loc.box.y + loc.box.h / 2).toBeCloseTo(400, 6);
    expect(loc.pill.x + loc.pill.w / 2).toBeCloseTo(500, 6);
    expect(loc.pill.y - (loc.box.y + loc.box.h)).toBeCloseTo(6, 6);
    // Everything sits above the docked command line (bottom inset 60).
    expect(loc.pill.y + loc.pill.h).toBeLessThanOrEqual(800 - 60);
    expect(loc.arrow).toBeNull();
    expect(loc.hover).toBe(false);
    for (const [x, y] of [
      [loc.box.x + 2, loc.box.y + 2],
      [loc.box.x + loc.box.w - 2, loc.box.y + loc.box.h - 2],
      [loc.pill.x + 1, loc.pill.y + 1],
      [loc.pill.x + loc.pill.w - 1, loc.pill.y + loc.pill.h - 1],
    ]) {
      expect(inLocator(loc, x, y)).toBe(true);
    }
    expect(inLocator(loc, loc.hit.x - 1, loc.hit.y - 1)).toBe(false);
    expect(inLocator(loc, loc.hit.x + loc.hit.w + 1, loc.hit.y)).toBe(false);
  });

  it('clamps the marker inside the visible strip and points toward an off-screen drawing', () => {
    const ins = { top: 0, right: 90, bottom: 50, left: 0 };
    const cam = cameraAt(0.05, 800, 400);
    cam.cx = 50;
    cam.cy = 50;
    // Move the view so the drawing lies far below-left of the canvas.
    cam.cx = 5000;
    cam.cy = 5000;
    const loc = locatorFor([0, 0, 100, 100], cam, ins);
    expect(loc).toBeTruthy();
    expect(loc.box.x).toBeGreaterThanOrEqual(12);
    expect(loc.box.y).toBeGreaterThanOrEqual(12);
    expect(loc.box.x + loc.box.w).toBeLessThanOrEqual(800 - 90 - 12);
    expect(loc.pill.x).toBeGreaterThanOrEqual(12);
    expect(loc.pill.x + loc.pill.w).toBeLessThanOrEqual(800 - 90 - 12);
    expect(loc.pill.y + loc.pill.h).toBeLessThanOrEqual(400 - 50 - 12);
    // The drawing is down-left (negative screen x, large screen y).
    expect(loc.arrow).toBe('bottom');
  });

  it('names the side the drawing lies on when clamped sideways or above', () => {
    const cam = cameraAt(0.05, 800, 400);
    cam.cx = 9000;
    cam.cy = 50;
    expect(locatorFor([0, 0, 100, 100], cam).arrow).toBe('left');
    cam.cx = -9000;
    cam.cy = 50;
    expect(locatorFor([0, 0, 100, 100], cam).arrow).toBe('right');
    cam.cx = 50;
    cam.cy = -9000;
    expect(locatorFor([0, 0, 100, 100], cam).arrow).toBe('top');
  });

  it('declines to draw when the visible strip has no room for frame and pill', () => {
    const cam = cameraAt(0.05, 300, 120);
    cam.cx = 50;
    cam.cy = 50;
    // 120 px tall, 60 px of it covered: less than frame + gap + pill + pads.
    expect(locatorFor([0, 0, 100, 100], cam, { top: 0, right: 0, bottom: 60, left: 0 })).toBeNull();
    // Same canvas without the inset has room.
    expect(locatorFor([0, 0, 100, 100], cam)).not.toBeNull();
  });

  it('shrinks its margins on a tight visible strip instead of disappearing', () => {
    // Classic phone landscape: 844x148 canvas with a 62.4 px command line and a 192 px side bar.
    const cam = cameraAt(0.001, 844, 148);
    cam.cx = 50;
    cam.cy = 50;
    const ins = { top: 0, right: 192, bottom: 62.4, left: 0 };
    const loc = locatorFor([0, 0, 100, 100], cam, ins);
    expect(loc).toBeTruthy();
    const stripTop = 0;
    const stripBottom = 148 - 62.4;
    const stripRight = 844 - 192;
    expect(loc.box.y).toBeGreaterThanOrEqual(stripTop + 3.9);
    expect(loc.pill.y + loc.pill.h).toBeLessThanOrEqual(stripBottom - 3.9);
    expect(loc.pill.x).toBeGreaterThanOrEqual(3.9);
    expect(loc.pill.x + loc.pill.w).toBeLessThanOrEqual(stripRight - 3.9);
    expect(loc.pill.w).toBe(LOCATOR_PILL_W);
    // A strip too thin even for 4 px margins still declines.
    const tiny = locatorFor([0, 0, 100, 100], cameraAt(0.001, 844, 148), { top: 0, right: 0, bottom: 80, left: 0 });
    expect(tiny).toBeNull();
  });
});

describe('editor zoom readout', () => {
  it('agrees with the fit zoomExtents lands on (drawing, insets, empty drawing, lone point)', () => {
    const ins = { top: 0, right: 50, bottom: 60, left: 0 };
    const a = setup(ins);
    addLine(a.drawing);
    a.ed.zoomExtents();
    expect(a.ed._referenceScale()).toBeCloseTo(a.camera.scale, 12);
    expect(a.ed._zoomHud.text).toBe('100%');
    // The drawing sits clear of the insets.
    expect(a.camera.toScreen(100, 100).x).toBeLessThanOrEqual(1000 - 50);
    expect(a.camera.toScreen(0, 0).y).toBeLessThanOrEqual(800 - 60);

    const b = setup(null);
    b.ed.zoomExtents(); // empty drawing
    expect(b.ed._referenceScale()).toBeCloseTo(b.camera.scale, 12);
    expect(b.ed._zoomHud.text).toBe('100%');

    const c = setup(null);
    c.drawing.transaction('Point', () => c.drawing.add({ type: 'point', layer: '0', x: 10, y: 20 }));
    c.camera.scale = 3;
    c.ed._lastScale = 3;
    c.ed.zoomExtents();
    expect(c.camera.scale).toBe(3);
    expect(c.ed._referenceScale()).toBe(3);
    expect(c.ed._zoomHud.text).toBe('100%');
  });

  it('shows the percentage while zooming and in the overlay state', () => {
    const ins = { top: 0, right: 50, bottom: 60, left: 0 };
    const { ed, drawing, camera, states } = setup(ins);
    addLine(drawing);
    ed.zoomExtents();
    const fit = camera.scale;
    expect(ed._zoomHud.text).toBe('100%');

    ed.zoomBy(0.5);
    expect(ed._zoomHud.text).toBe('50%');
    let st = paint(ed, states);
    expect(st.zoomHud.text).toBe('Zoom 50%');
    expect(st.zoomHud.alpha).toBe(1);
    expect(st.zoomHud.sx).toBeCloseTo((0 + 1000 - 50) / 2, 6);
    expect(st.zoomHud.sy).toBe(26);

    ed.zoomBy(2);
    expect(camera.scale).toBeCloseTo(fit, 9);
    expect(ed._zoomHud.text).toBe('100%');

    ed.zoomBy(1 / 1.6);
    expect(ed._zoomHud.text).toBe('62.5%');
  });

  it('re-announces 100% when Zoom extents is pressed even if the view is already there', () => {
    const { ed, drawing } = setup();
    addLine(drawing);
    ed.zoomExtents();
    ed._clearZoomHud();
    ed.viewChanged();
    expect(ed._zoomHud).toBeNull();
    ed.zoomExtents();
    expect(ed._zoomHud.text).toBe('100%');
  });

  it('does not blink on pans and does not restart its timer for them', () => {
    const { ed, drawing, camera } = setup();
    addLine(drawing);
    camera.panBy(30, 20);
    ed.viewChanged();
    expect(ed._zoomHud).toBeNull();

    ed.zoomBy(0.5);
    const { until, text } = ed._zoomHud;
    camera.panBy(-15, 8);
    ed.viewChanged();
    expect(ed._zoomHud.until).toBe(until);
    expect(ed._zoomHud.text).toBe(text);
  });

  it('fades out after the timeout and then leaves the overlay state', () => {
    const { ed, drawing, states } = setup();
    addLine(drawing);
    ed.zoomBy(0.5);
    const hud = ed._zoomHud;
    expect(hud.until).toBeGreaterThan(performance.now() + ZOOM_HUD_MS - 100);
    // Halfway through the fade the overlay shows a half-transparent pill.
    hud.until = performance.now() + ZOOM_HUD_FADE_MS / 2;
    let st = paint(ed, states);
    expect(st.zoomHud.alpha).toBeGreaterThan(0.3);
    expect(st.zoomHud.alpha).toBeLessThan(0.7);

    // Once the deadline passed, the next tick drops the readout.
    hud.until = performance.now() - 1;
    clearTimeout(ed._zoomHudTimer);
    ed._zoomHudTimer = 0;
    ed._scheduleZoomHudTick();
    expect(ed._zoomHud).toBeNull();
    st = paint(ed, states);
    expect(st.zoomHud).toBeUndefined();
  });

  it('keeps zooming out past the fit view with a readable percentage and clamps at the camera floor', () => {
    const { ed, drawing, camera, states } = setup();
    addLine(drawing);
    ed.zoomExtents();
    for (let i = 0; i < 40; i++) ed.zoomBy(0.25);
    expect(camera.scale).toBe(MIN_SCALE);
    expect(clampScale(1e-30)).toBe(MIN_SCALE);
    expect(ed._zoomHud.text).toMatch(/^1\.\d+e-8%$/);
    const st = paint(ed, states);
    expect(st.zoomHud.text).toMatch(/^Zoom 1\.\d+e-8%$/);
    // The locator still frames the tiny drawing instead of leaving a blank grid.
    expect(st.locator).toBeTruthy();
    expect(st.locator.label).toBe('Fit drawing');
    for (const v of [st.locator.box.x, st.locator.box.y, st.locator.pill.x, st.locator.pill.y]) {
      expect(Number.isFinite(v)).toBe(true);
    }
  });
});

describe('editor drawing locator', () => {
  it('appears once the drawing is smaller than a fingertip and marks its spot', () => {
    const { ed, drawing, camera, states } = setup();
    addLine(drawing);
    ed.zoomExtents();
    let st = paint(ed, states);
    expect(ed._locator()).toBeNull();
    expect(st.locator).toBeUndefined();

    const fit = camera.scale;
    camera.scale = fit * 0.035; // 100 world units -> 25.3 px
    st = paint(ed, states);
    expect(st.locator).toBeTruthy();
    // The line runs from (0,0) to (100,100) around the view centre.
    expect(st.locator.box.x + st.locator.box.w / 2).toBeCloseTo(500, 4);
    expect(st.locator.box.y + st.locator.box.h / 2).toBeCloseTo(400, 4);
  });

  it('is invisible to a mouse until hovered, then takes the pointer cursor and hides the crosshair', () => {
    const { ed, drawing, camera, states } = setup();
    addLine(drawing);
    ed.zoomExtents();
    camera.scale *= 0.035;
    const loc = ed._locator();
    const cx = loc.pill.x + loc.pill.w / 2;
    const cy = loc.pill.y + loc.pill.h / 2;
    ed.cursor.inside = true;
    ed.cursor.sx = cx;
    ed.cursor.sy = cy;
    let st = paint(ed, states);
    expect(st.locator.hover).toBe(true);
    expect(st.cursor).toBeNull();
    expect(ed.el.style.cursor).toBe('pointer');

    ed.cursor.sx = 20;
    ed.cursor.sy = 20;
    st = paint(ed, states);
    expect(st.locator.hover).toBe(false);
    expect(st.cursor).toEqual({ sx: 20, sy: 20 });
    expect(ed.el.style.cursor).toBe('');
  });

  it('fits the drawing on a mouse click or a finger tap on the marker', () => {
    const { ed, drawing, camera } = setup();
    addLine(drawing);
    ed.zoomExtents();
    const fit = camera.scale;

    for (const pointerType of ['mouse', 'touch']) {
      camera.scale = fit * 0.035;
      const loc = ed._locator();
      const x = loc.pill.x + loc.pill.w / 2;
      const y = loc.pill.y + loc.pill.h / 2;
      // Press: nothing zooms yet.
      ed._down(pointer(x, y, { pointerType, pointerId: 7 }));
      expect(camera.scale).toBe(fit * 0.035);
      // Release on the marker: back to zoom extents.
      ed._up(pointer(x, y, { pointerType, pointerId: 7 }));
      expect(camera.scale).toBeCloseTo(fit, 9);
      expect(ed._locator()).toBeNull();
      expect(ed._zoomHud.text).toBe('100%');
      ed._clearZoomHud();
    }
  });

  it('cancels the tap when the pointer drags off the marker', () => {
    const { ed, drawing, camera } = setup();
    addLine(drawing);
    ed.zoomExtents();
    camera.scale *= 0.035;
    const tiny = camera.scale;
    const loc = ed._locator();
    const x = loc.pill.x + loc.pill.w / 2;
    const y = loc.pill.y + loc.pill.h / 2;
    ed._down(pointer(x, y, { pointerId: 3 }));
    expect(ed.pointers.get(3).locatorPress).toBe(true);
    ed._move(pointer(x + 9, y, { pointerId: 3 })); // > DRAG_PX
    expect(ed.pointers.get(3).locatorPress).toBeUndefined();
    expect(ed.pointers.get(3).panned).toBe(true);
    ed._up(pointer(x + 9, y, { pointerId: 3 }));
    expect(camera.scale).toBe(tiny);
  });

  it('turns a finger sliding off the marker into a pan, not a fit', () => {
    const { ed, drawing, camera } = setup();
    addLine(drawing);
    ed.zoomExtents();
    camera.scale *= 0.035;
    const tiny = camera.scale;
    const loc = ed._locator();
    const x = loc.pill.x + loc.pill.w / 2;
    const y = loc.pill.y + loc.pill.h / 2;
    const before = camera.cx;
    ed._down(pointer(x, y, { pointerType: 'touch', pointerId: 4 }));
    ed._move(pointer(x + 30, y, { pointerType: 'touch', pointerId: 4 }));
    expect(camera.cx).toBeLessThan(before);
    expect(camera.scale).toBe(tiny);
    ed._up(pointer(x + 30, y, { pointerType: 'touch', pointerId: 4 }));
    expect(camera.scale).toBe(tiny);
    expect(ed._locator()).toBeTruthy();
  });

  it('leaves the marker to the Pan tool, which pans from anywhere', () => {
    const { ed, drawing, camera } = setup();
    addLine(drawing);
    ed.zoomExtents();
    camera.scale *= 0.035;
    const tiny = camera.scale;
    const loc = ed._locator();
    const x = loc.pill.x + loc.pill.w / 2;
    const y = loc.pill.y + loc.pill.h / 2;
    const before = camera.cx;
    ed.panTool = true;
    ed._down(pointer(x, y, { pointerId: 5 }));
    expect(ed.pointers.get(5).locatorPress).toBeUndefined();
    expect(ed.panning).toBeTruthy();
    ed._move(pointer(x + 25, y, { pointerId: 5 }));
    ed._up(pointer(x + 25, y, { pointerId: 5 }));
    expect(ed.panning).toBeNull();
    expect(camera.cx).toBeLessThan(before);
    expect(camera.scale).toBe(tiny);
  });

  it('lets a second finger start a pinch on the marker instead of fitting', () => {
    const { ed, drawing, camera, states } = setup();
    addLine(drawing);
    ed.zoomExtents();
    camera.scale *= 0.035;
    const tiny = camera.scale;
    const loc = ed._locator();
    const x = loc.pill.x + loc.pill.w / 2;
    const y = loc.pill.y + loc.pill.h / 2;
    const touch = (px, py, pointerId) => pointer(px, py, { pointerType: 'touch', pointerId });
    ed._down(touch(x, y, 1));
    expect(ed.pointers.get(1).locatorPress).toBe(true);
    ed._down(touch(x + 160, y, 2));
    expect(ed.pointers.get(1).locatorPress).toBeUndefined();
    expect(ed.pointers.get(2).locatorPress).toBeUndefined();
    expect(ed.gesture).toBeTruthy();
    // Pinching apart zooms in (never jumps to fit); releasing never taps the marker.
    ed._move(touch(x - 4, y, 1));
    ed._move(touch(x + 164, y, 2));
    expect(ed.gesture).toBeTruthy();
    expect(camera.scale).toBeCloseTo(tiny * (168 / 160), 6);
    ed._up(touch(x - 4, y, 1));
    ed._up(touch(x + 164, y, 2));
    expect(ed.pointers.size).toBe(0);
    expect(camera.scale).toBeCloseTo(tiny * (168 / 160), 6);
    const st = paint(ed, states);
    expect(st.locator).toBeTruthy();
  });

  it('keeps clear of the keypad and history panel when the UI reports their inset', () => {
    const { ed, drawing, camera } = setup(null, {
      locatorInsets: () => ({ top: 0, right: 0, bottom: 320, left: 0 }),
    });
    addLine(drawing);
    camera.scale = 0.1;
    camera.cx = 50;
    camera.cy = -1950; // extents centre 600 px down the 800 px canvas
    const loc = ed._locator();
    expect(loc).toBeTruthy();
    // Without the panel inset the pill would sit at y 600..630, over the keypad area.
    expect(loc.box.y + loc.box.h / 2).toBeLessThan(600);
    expect(loc.pill.y + loc.pill.h).toBeLessThanOrEqual(800 - 320);
    // Hover/tap hit areas follow the clamped placement.
    expect(inLocator(loc, loc.pill.x + 20, loc.pill.y + 10)).toBe(true);
  });

  it('does not intercept presses away from the marker', () => {
    const { ed, drawing, camera, states } = setup();
    addLine(drawing);
    ed.zoomExtents();
    camera.scale *= 0.035;
    const loc = ed._locator();
    const inside = { x: loc.pill.x + 10, y: loc.pill.y + 10 };
    expect(inLocator(loc, inside.x, inside.y)).toBe(true);
    // A press well away from the marker still starts a selection window on the next tap path.
    const far = { x: 40, y: 700 };
    expect(inLocator(loc, far.x, far.y)).toBe(false);
    ed._down(pointer(far.x, far.y, { pointerId: 9 }));
    expect(ed.pointers.get(9).locatorPress).toBeUndefined();
    ed._up(pointer(far.x, far.y, { pointerId: 9 }));
    expect(camera.scale).toBeCloseTo(ed._referenceScale() * 0.035, 9);
    expect(paint(ed, states).locator).toBeTruthy();
  });
});

describe('extents cache', () => {
  it('reuses extents between edits and refreshes after a drawing change', async () => {
    const { ed, drawing } = setup();
    addLine(drawing);
    const first = ed._extents();
    expect(first).toEqual([0, 0, 100, 100]);
    expect(ed._extents()).toBe(first);

    drawing.transaction('More', () => drawing.add({ type: 'line', layer: '0', x1: -50, y1: 10, x2: 0, y2: 20 }));
    const second = ed._extents();
    expect(second).not.toBe(first);
    expect(second).toEqual([-50, 0, 100, 100]);

    // Hiding the layer takes it out of the extents (and bumps the revision).
    drawing.transaction('Layer off', () => drawing.setTable('layers', '0', { ...drawing.layer('0'), on: false }));
    expect(ed._extents()).toBeNull();
    // Showing it again brings the extents back.
    drawing.transaction('Layer on', () => drawing.setTable('layers', '0', { ...drawing.layer('0'), on: true }));
    expect(ed._extents()).toEqual([-50, 0, 100, 100]);
    await flush();
  });

  it('drops greedy state when another drawing is attached', () => {
    const { ed, drawing } = setup();
    addLine(drawing);
    expect(ed._extents()).toEqual([0, 0, 100, 100]);
    const other = new Drawing();
    const otherIndex = new SpatialIndex(other);
    other.on((c) => otherIndex.applyChange(c));
    other.transaction('Dot', () => other.add({ type: 'point', layer: '0', x: 7, y: 9 }));
    ed.attach({ drawing: other, index: otherIndex, selection: new Set(), viewStack: [] });
    expect(ed._extents()).toEqual([7, 9, 7, 9]);
  });
});

describe('overlay drawing for the feedback widgets', () => {
  function fakeOverlay() {
    const calls = [];
    const texts = [];
    const dashes = [];
    const ctx = new Proxy(
      {
        measureText: (t) => ({ width: String(t).length * 7 }),
        fillText: (t, x, y) => texts.push({ t, x, y, alpha: ctx.globalAlpha }),
        setLineDash: (d) => dashes.push(d),
        beginPath: () => {},
        save: () => {},
        restore: () => {},
        moveTo: () => {},
        lineTo: () => {},
        closePath: () => {},
        rect: () => {},
        roundRect: () => {},
        fill: () => {},
        stroke: () => {},
      },
      {
        get(target, prop) {
          if (prop in target) return target[prop];
          return undefined;
        },
        set(target, prop, value) {
          calls.push([prop, value]);
          target[prop] = value;
          return true;
        },
      },
    );
    const ov = Object.create(Overlay.prototype);
    ov.ctx = ctx;
    ov.w = 1000;
    ov.h = 800;
    ov.colors = {
      locatorBg: '#fff',
      locatorFg: '#111',
      locatorAccent: '#3f9ee0',
      locatorHotBg: '#2b7fc4',
      locatorHotFg: '#fff',
      tipBg: 'rgba(0,0,0,.8)',
      tipFg: '#fff',
      tipBorder: '#555',
    };
    return { ov, texts, calls, dashes };
  }

  it('draws the dashed frame, the pill label and a chevron when the spot is off-screen', () => {
    const { ov, texts, calls, dashes } = fakeOverlay();
    const loc = locatorFor([0, 0, 100, 100], Object.assign(new Camera(), { width: 1000, height: 800, cx: 50000, cy: 50000, scale: 0.02 }));
    expect(loc.arrow).toBeTruthy();
    ov._locator(loc);
    expect(texts.map((t) => t.t)).toContain('Fit drawing');
    expect(dashes).toContainEqual([4, 3]);
    expect(calls.some(([k, v]) => k === 'fillStyle' && v === '#3f9ee0')).toBe(true);

    // Hovered: solid frame, accent-filled pill, inverted text colour.
    texts.length = 0;
    dashes.length = 0;
    ov._locator({ ...loc, hover: true });
    expect(texts).toHaveLength(1);
    expect(texts[0].t).toBe('Fit drawing');
    expect(dashes).toContainEqual([]);
    expect(calls.some(([k, v]) => k === 'fillStyle' && v === '#2b7fc4')).toBe(true);
    expect(calls.some(([k, v]) => k === 'fillStyle' && v === '#fff')).toBe(true);
  });

  it('draws the zoom readout as a centred pill at the given alpha', () => {
    const { ov, texts } = fakeOverlay();
    ov._zoomHud({ text: 'Zoom 42.1%', sx: 500, sy: 26, alpha: 0.5 });
    expect(texts).toHaveLength(1);
    expect(texts[0].t).toBe('Zoom 42.1%');
    expect(texts[0].alpha).toBe(0.5);
    // Clamped inside the canvas even near an edge.
    texts.length = 0;
    ov._zoomHud({ text: 'Zoom 100%', sx: 2, sy: 0, alpha: 1 });
    expect(texts[0].x).toBeGreaterThan(20);
    // No text, no pill.
    texts.length = 0;
    ov._zoomHud({ text: '', sx: 500, sy: 26, alpha: 1 });
    expect(texts).toHaveLength(0);
  });
});
