// @vitest-environment jsdom
/**
 * Zoom feedback: the zoom % readout relative to the fit view, the 100% fit
 * floor that stops zooming out (wheel, pinch and buttons), and the editor
 * plumbing (reference scale, extents caching, readout fade).
 */
import { describe, it, expect, afterEach } from 'vitest';
import {
  EMPTY_EXTENTS,
  ZOOM_HUD_MS,
  ZOOM_HUD_FADE_MS,
  clampedZoomScale,
  fitBoxFor,
  fitScaleFor,
  formatZoomPercent,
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

describe('clampedZoomScale (100% fit floor)', () => {
  it('stops zooming out at the fit scale', () => {
    expect(clampedZoomScale(10, 0.2, 4)).toBe(4);
    expect(clampedZoomScale(10, 0.4, 4)).toBe(4);
    expect(clampedZoomScale(10, 0.5, 4)).toBe(5);
    // Still zooms out freely while above the fit.
    expect(clampedZoomScale(10, 0.8, 4)).toBeCloseTo(8, 12);
    expect(clampedZoomScale(4, 0.5, 4)).toBe(4);
  });

  it('never limits zooming in, and leaves a factor of 1 alone', () => {
    expect(clampedZoomScale(4, 2, 4)).toBe(8);
    expect(clampedZoomScale(10, 1.5, 4)).toBe(15);
    expect(clampedZoomScale(3, 1, 4)).toBe(3);
    expect(clampedZoomScale(1e8, 1e3, 4)).toBe(clampScale(1e11));
  });

  it('leaves a view already below the fit where it is on zoom-out, without jumping up', () => {
    expect(clampedZoomScale(3, 0.5, 4)).toBe(3);
    // Zooming in still works from there.
    expect(clampedZoomScale(3, 1.5, 4)).toBeCloseTo(4.5, 12);
  });

  it('falls back to the camera limits without a usable fit scale', () => {
    expect(clampedZoomScale(10, 0.5, null)).toBe(5);
    expect(clampedZoomScale(10, 0.5, 0)).toBe(5);
    expect(clampedZoomScale(10, 0.5, NaN)).toBe(5);
    expect(clampedZoomScale(1e-12, 1e-12, null)).toBe(MIN_SCALE);
    expect(clampedZoomScale(1e12, 1e12, null)).toBe(MAX_SCALE);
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

    ed.zoomBy(2);
    expect(ed._zoomHud.text).toBe('200%');
    let st = paint(ed, states);
    expect(st.zoomHud.text).toBe('Zoom 200%');
    expect(st.zoomHud.alpha).toBe(1);
    expect(st.zoomHud.sx).toBeCloseTo((0 + 1000 - 50) / 2, 6);
    expect(st.zoomHud.sy).toBe(26);
    expect(st.locator).toBeUndefined();

    ed.zoomBy(0.5);
    expect(camera.scale).toBeCloseTo(fit, 9);
    expect(ed._zoomHud.text).toBe('100%');

    ed.zoomBy(1.6);
    expect(ed._zoomHud.text).toBe('160%');
    ed.zoomBy(1 / 1.6);
    expect(camera.scale).toBeCloseTo(fit, 9);
    expect(ed._zoomHud.text).toBe('100%');
  });

  it('stops zooming out at the fit view and confirms it with a "Zoom 100%" readout', () => {
    const { ed, drawing, camera, states } = setup();
    addLine(drawing);
    ed.zoomExtents();
    const fit = camera.scale;

    ed._clearZoomHud();
    ed.zoomBy(0.25);
    expect(camera.scale).toBe(fit);
    expect(ed._zoomHud.text).toBe('100%');
    let st = paint(ed, states);
    expect(st.zoomHud.text).toBe('Zoom 100%');
    expect(st.locator).toBeUndefined();

    // Pressing zoom-out again at the floor re-announces 100% without moving.
    ed._zoomHud.until = 0;
    ed.zoomBy(0.25);
    expect(camera.scale).toBe(fit);
    expect(ed._zoomHud.until).toBeGreaterThan(performance.now() + ZOOM_HUD_MS - 100);
    st = paint(ed, states);
    expect(st.zoomHud.text).toBe('Zoom 100%');
  });

  it('keeps repeated zoom-outs at the fit view instead of shrinking to the camera floor', () => {
    const { ed, drawing, camera, states } = setup();
    addLine(drawing);
    ed.zoomExtents();
    const fit = camera.scale;
    for (let i = 0; i < 40; i++) ed.zoomBy(0.25);
    expect(camera.scale).toBe(fit);
    expect(ed._zoomHud.text).toBe('100%');
    const st = paint(ed, states);
    expect(st.zoomHud.text).toBe('Zoom 100%');
    expect(st.locator).toBeUndefined();
    for (const v of [st.zoomHud.sx, st.zoomHud.sy, st.zoomHud.alpha]) expect(Number.isFinite(v)).toBe(true);
  });

  it('does not jump up a view that is already below the fit, but does not let it shrink further', () => {
    const { ed, drawing, camera } = setup();
    addLine(drawing);
    ed.zoomExtents();
    const fit = camera.scale;
    camera.scale = fit * 0.8;
    ed._clearZoomHud();
    ed.zoomBy(0.5);
    expect(camera.scale).toBe(fit * 0.8);
    expect(ed._zoomHud.text).toBe('80%');
    // Zooming in still works from there.
    ed.zoomBy(1.5);
    expect(camera.scale).toBeCloseTo(fit * 1.2, 9);
    expect(ed._zoomHud.text).toBe('120%');
    // And zooming back out stops at the fit view (100%), not at the old 80%.
    ed.zoomBy(0.25);
    expect(camera.scale).toBeCloseTo(fit, 9);
    expect(ed._zoomHud.text).toBe('100%');
  });

  it('stops mouse-wheel zoom-out at the fit view while wheel zoom-in still works', () => {
    const { ed, drawing, camera } = setup();
    addLine(drawing);
    ed.zoomExtents();
    const fit = camera.scale;
    const wheel = (deltaY) =>
      ed._wheel({ preventDefault() {}, clientX: 500, clientY: 400, deltaX: 0, deltaMode: 0, ctrlKey: false, deltaY });

    wheel(400);
    expect(camera.scale).toBe(fit);
    expect(ed._zoomHud.text).toBe('100%');

    wheel(-100);
    const zoomed = camera.scale;
    expect(zoomed).toBeGreaterThan(fit);
    expect(ed._zoomHud.text).toBe(formatZoomPercent(zoomPercent(zoomed, ed._referenceScale())));

    // Rolling far out clamps back at the fit view and confirms 100%.
    wheel(2000);
    expect(camera.scale).toBeCloseTo(fit, 12);
    expect(ed._zoomHud.text).toBe('100%');
  });

  it('stops pinching out at the fit view while pinching in still zooms', () => {
    const { ed, drawing, camera, states } = setup();
    addLine(drawing);
    ed.zoomExtents();
    const fit = camera.scale;
    const touch = (x, y, pointerId) => pointer(x, y, { pointerType: 'touch', pointerId });

    // Two fingers 100 px apart pinch apart to 200 px: 200% zoom.
    ed._down(touch(450, 400, 1));
    ed._down(touch(550, 400, 2));
    ed._move(touch(400, 400, 1)); // 150 / 100
    ed._move(touch(600, 400, 2)); // 200 / 150
    expect(camera.scale).toBeCloseTo(fit * 2, 9);
    expect(ed._zoomHud.text).toBe('200%');

    // Pinching closed from 200 px to 50 px would be 50%: held at 100%.
    ed._move(touch(550, 400, 1)); // 50 / 200
    expect(camera.scale).toBe(fit);
    expect(ed._zoomHud.text).toBe('100%');

    // Further pinching closed at the floor keeps the scale and re-announces 100%.
    ed._zoomHud.until = 0;
    ed._move(touch(570, 400, 1)); // 30 / 50
    expect(camera.scale).toBe(fit);
    expect(ed._zoomHud.until).toBeGreaterThan(performance.now() + ZOOM_HUD_MS - 100);
    expect(ed._zoomHud.text).toBe('100%');

    ed._up(touch(570, 400, 1));
    ed._up(touch(600, 400, 2));
    expect(ed.gesture).toBeNull();
    const st = paint(ed, states);
    expect(st.zoomHud.text).toBe('Zoom 100%');
    expect(st.locator).toBeUndefined();
  });

  it('stops a ZOOM Window larger than the drawing at the fit view', () => {
    const { ed, drawing, camera } = setup();
    addLine(drawing);
    ed.zoomExtents();
    const fit = camera.scale;
    ed.zoomWindow(-10000, -10000, 10000, 10000);
    expect(camera.scale).toBeCloseTo(fit, 9);
    expect(ed._zoomHud.text).toBe('100%');
    // A window smaller than the drawing still zooms in normally.
    ed.zoomWindow(40, 40, 60, 60);
    expect(camera.scale).toBeGreaterThan(fit);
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

  it('paints a new readout on the next frame without waiting for the fade, even when the pointer never moved', async () => {
    const { ed, drawing, states } = setup();
    addLine(drawing);
    ed.zoomExtents();
    ed.drawOverlay(true); // run the opening repaint now, not on a frame
    ed._clearZoomHud();
    ed.drawOverlay(true);
    expect(states.at(-1).zoomHud).toBeUndefined();
    states.length = 0;
    // Rail Zoom out / ViewCube / typed ZOOM: the cursor is not on the canvas, so
    // _updateCursor returns early; the readout still has to be painted now.
    ed.zoomBy(0.25);
    expect(ed._zoomHud.text).toBe('100%');
    expect(states.length).toBe(0);
    // The repaint is queued for the next animation frame (jsdom ticks it ~16 ms).
    for (let i = 0; i < 40 && !states.length; i++) await new Promise((r) => setTimeout(r, 5));
    expect(states.at(-1)?.zoomHud?.text).toBe('Zoom 100%');
  });

  it('does not blink on pans and does not restart its timer for them', () => {
    const { ed, drawing, camera } = setup();
    addLine(drawing);
    camera.panBy(30, 20);
    ed.viewChanged();
    expect(ed._zoomHud).toBeNull();

    ed.zoomBy(2);
    const { until, text } = ed._zoomHud;
    camera.panBy(-15, 8);
    ed.viewChanged();
    expect(ed._zoomHud.until).toBe(until);
    expect(ed._zoomHud.text).toBe(text);
  });

  it('fades out after the timeout and then leaves the overlay state', () => {
    const { ed, drawing, states } = setup();
    addLine(drawing);
    ed.zoomBy(2);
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
      tipBg: 'rgba(0,0,0,.8)',
      tipFg: '#fff',
      tipBorder: '#555',
    };
    return { ov, texts, calls, dashes };
  }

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

  it('has no drawing-locator overlay left', () => {
    const { ov } = fakeOverlay();
    expect(ov._locator).toBeUndefined();
  });
});
