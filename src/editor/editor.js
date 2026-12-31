/**
 * Interactive editor: turns pointer, touch and keyboard input into precise
 * points, selections and command prompts.
 *
 * Commands are async functions that ask for input:
 *
 *   const p = await ed.getPoint('Start point');
 *   const q = await ed.getPoint('End point', { base: p, preview: (c) => [line(p, c)] });
 *
 * A request resolves with the value, null when the user presses Enter with
 * nothing typed, or { option } when a keyword is chosen. Escape rejects with
 * CancelError, which the command runner swallows.
 */
import { findSnap, DEFAULT_SNAPS } from './snap.js';
import { pickEntity, entityCrossesRect } from './pick.js';
import { gripsOf, applyGrip } from './grips.js';
import { parsePointInput, matchOption, parseNumber } from './input.js';
import { baseProps } from '../core/schema.js';
import { formatLinear, formatAngle, formatDirection, parseAngle } from '../core/units.js';
import { transformEntity, endpoints, centers } from '../core/geom/index.js';
import { textBounds } from '../core/text/layout.js';
import {
  ZOOM_HUD_MS,
  ZOOM_HUD_FADE_MS,
  fitBoxFor,
  fitScaleFor,
  formatZoomPercent,
  inLocator,
  locatorFor,
  zoomPercent,
} from './viewfeedback.js';

export class CancelError extends Error {
  constructor() {
    super('Cancelled');
  }
}

const DRAG_PX = 5;
// Two presses this close in time (and within DRAG_PX) are a double click.
const DOUBLE_CLICK_MS = 500;
const TOUCH_HIT_PX = 18;
// Object snap and tracking get a fingertip-sized window on touch screens.
const TOUCH_SNAP_PX = 28;
const TOUCH_TRACK_PX = 24;
// Alignment magnet: while a segment is being drawn, the point resists at the
// x of an existing endpoint (or centre) and at its y, so a corner lands exactly
// where two lines meet instead of drifting past it. Wider than the snap
// aperture on a mouse too, because aligning is easier than hitting a point.
const MAGNET_TOUCH_PX = 28;
const MAGNET_MOUSE_PX = 14;

/** cos/sin of an angle with exact axes: cos(pi/2) and sin(pi) are zero, not 6e-17. */
function unitAt(angle) {
  const c = Math.cos(angle),
    s = Math.sin(angle);
  return { ux: Math.abs(c) < 1e-12 ? 0 : c, uy: Math.abs(s) < 1e-12 ? 0 : s };
}
/**
 * Touch precision crosshair: the crosshair sits this far above the finger and
 * a magnifier (loupe) of this radius and zoom shows the drawing under it. It
 * always aims on the same side of the finger, clamping at the top edge instead
 * of flipping below, so a shape drawn across that edge never gets skewed.
 */
export const TOUCH_AIM = Object.freeze({ offset: 68, radius: 36, zoom: 2 });
/**
 * Grips on touch screens: drawn larger (a square of this side shows under a
 * fingertip, not just under a pointer) and caught within a fingertip-sized
 * box, so stretching a grip does not need pixel-perfect aim.
 */
export const TOUCH_GRIP = Object.freeze({ scale: 1.8, min: 9, hit: 24 });

/** Half-side in screen pixels of a grip square; larger on touch screens. */
export function gripSizePx(gripSize, touch) {
  const px = Number.isFinite(gripSize) && gripSize > 0 ? gripSize : DEFAULT_SETTINGS.gripSize;
  return touch ? Math.max(TOUCH_GRIP.min, Math.round(px * TOUCH_GRIP.scale)) : px;
}

const ACQUIRE_MS = 450;

export const DEFAULT_SETTINGS = {
  osnap: true,
  osnapModes: DEFAULT_SNAPS,
  ortho: false,
  // AutoCAD leaves Polar Tracking (F10) and Object Snap Tracking (F11) off
  // until the user turns them on; points then follow the cursor freely.
  polar: false,
  polarInc: 90,
  otrack: false,
  grid: true,
  snap: false,
  snapSpacing: 10,
  gridSpacing: 10,
  dyn: true,
  lwDisplay: false,
  pickbox: 5,
  aperture: 10,
  gripSize: 5,
  crossSize: 5,
  selPreview: true,
  haptics: true,
};

export class Editor {
  /**
   * @param {object} o
   *   el        element receiving pointer events (the overlay canvas)
   *   renderer  Renderer
   *   camera    Camera
   *   overlay   Overlay
   *   ui        { prompt(text, options), log(text, kind), coords(x, y), input(): string,
   *               setInput(text), status(), contextMenu(x, y, items), toast(msg), openText(...) }
   *   commands  Map name -> command definition
   */
  constructor(o) {
    Object.assign(this, o);
    this.settings = { ...DEFAULT_SETTINGS, ...(o.settings || {}) };
    this.doc = null;
    this.request = null;
    this.active = null;
    this.lastCommand = null;
    this.lastPoint = null;
    this.cursor = { sx: -1, sy: -1, x: 0, y: 0, fx: 0, fy: 0, inside: false };
    this.snap = null;
    this.tracks = [];
    this.acquired = [];
    this._acqKey = null;
    this.angleLock = null;
    this.window = null;
    this.hoverId = null;
    this.hoverGrip = -1;
    this.pointers = new Map();
    this.gesture = null;
    this.panning = null;
    this.aim = null;
    this._overlayRaf = 0;
    this._hoverTimer = 0;
    // Zoom readout and drawing locator (see viewfeedback.js).
    this._extCache = null;
    this._zoomHud = null;
    this._zoomHudTimer = 0;
    this._lastScale = undefined;
    this._pointRef = null;
    // Prompts set aside while a transparent command (pan, zoom) runs.
    this._parked = [];
    this._bind();
  }

  // Document ------------------------------------------------------------

  attach(doc) {
    if (this.active) this.cancelAll();
    this._stashLastPoints();
    // The last point (for @ input and continuing a line) belongs to its drawing.
    this.lastPoint = doc.lastPoint ?? null;
    this.lastLineEnd = doc.lastLineEnd ?? null;
    this.doc = doc;
    this.acquired = [];
    this._acqKey = null;
    this.aim = null;
    this._extCache = null;
    this._clearZoomHud();
    this._lastScale = this.camera.scale;
    // A lone point keeps the scale it had when zoomed to; that scale is its 100%.
    this._pointRef = this.camera.scale;
    this.renderer.setSelection(doc.selection);
    this.refreshGrips();
    this.drawOverlay();
  }

  _stashLastPoints() {
    if (!this.doc) return;
    this.doc.lastPoint = this.lastPoint;
    this.doc.lastLineEnd = this.lastLineEnd;
  }

  get drawing() {
    return this.doc.drawing;
  }

  get header() {
    return this.doc.drawing.header;
  }

  get selection() {
    return this.doc.selection;
  }

  /** The last selection made in a command ("Previous"); ids belong to its drawing. */
  get previousSelection() {
    return this.doc?.previousSelection ?? new Set();
  }

  set previousSelection(ids) {
    if (this.doc) this.doc.previousSelection = ids;
  }

  /** The last linear or aligned dimension drawn (DIMCONTINUE, DIMBASELINE) in this drawing. */
  get lastDim() {
    return this.doc?.lastDim ?? null;
  }

  set lastDim(ent) {
    if (this.doc) this.doc.lastDim = ent;
  }

  /** New entity object with the current layer/color/linetype/lineweight. */
  make(type, fields) {
    return { type, ...baseProps(this.header), ...fields };
  }

  /** Run fn as one undoable step (tagged with the running command for grouping). */
  commit(label, fn) {
    const d = this.drawing;
    if (d._tx) return d.transaction(label, fn);
    const prev = d.stepTag;
    d.stepTag = this.active?.token ?? null;
    try {
      return d.transaction(label, fn);
    } finally {
      d.stepTag = prev;
    }
  }

  // Commands ------------------------------------------------------------

  /** Look a command up by name or alias. */
  find(name) {
    const key = String(name).trim().toUpperCase().replace(/^[_.'-]+/, '');
    return this.commands.get(key) ?? null;
  }

  /** Start a command by name (cancels any running command). */
  async run(name, args) {
    const def = typeof name === 'object' ? name : this.find(name);
    if (!def) {
      this.ui.log(`Unknown command "${name}". Type a command name or press F1 for help.`, 'error');
      return;
    }
    if (def.needsDoc !== false && !this.doc) {
      this.ui.log(`${def.label || def.name}: open or create a drawing first.`, 'muted');
      return;
    }
    // File and panel commands never hold the command slot (a file picker
    // may never settle) or group undo steps, and they leave a running
    // command alone (switching drawings cancels it separately).
    if (def.immediate) {
      try {
        await def.run(this, args);
      } catch (err) {
        if (!(err instanceof CancelError)) {
          console.error(err);
          this.ui.log(`${def.label || def.name}: ${err.message || err}`, 'error');
        }
      }
      return;
    }
    if (def.transparent && this.active) return this._transparent(def, args);
    if (this.active) await this._stopActive();
    // A selection window begun while idle is not part of the command.
    this.window = null;
    const token = {};
    const active = { def, token, done: null };
    this.active = active;
    // TEXT's Enter-at-start-point repeat (continue under the last line) is
    // only offered straight after TEXT itself, like AutoCAD.
    if (def.name !== 'TEXT') this._textRepeat = null;
    if (!def.noRepeat) this.lastCommand = def.name;
    const drawing = this.drawing;
    const mark = drawing.undoStack.length;
    const shifted = drawing.shifted;
    this.ui.log(def.label || def.name, 'command');
    this.ui.commandChanged?.(def);
    let finish;
    active.done = new Promise((r) => (finish = r));
    try {
      await def.run(this, args);
    } catch (err) {
      if (!(err instanceof CancelError)) {
        console.error(err);
        this.ui.log(`${def.label || def.name}: ${err.message || err}`, 'error');
      } else this.ui.log('Cancelled', 'muted');
    } finally {
      if (this.active === active) {
        const from = Math.max(0, mark - (drawing.shifted - shifted));
        drawing.groupSince(from, token, def.label || def.name);
        this.active = null;
        this._resetCommandState();
        this.ui.prompt(null);
        this.ui.commandChanged?.(null);
        this.refreshGrips();
        this.drawOverlay();
      }
      finish();
    }
  }

  /** Cancel the running command and wait (briefly) for it to unwind. */
  async _stopActive() {
    const prev = this.active;
    this.cancelAll();
    if (prev?.done) await Promise.race([prev.done, new Promise((r) => setTimeout(r, 100))]);
    // A command that did not unwind in time is abandoned; clean up after it.
    if (this.active === prev) {
      this.active = null;
      this._resetCommandState();
    }
  }

  /** Clear everything a command may have left on screen. */
  _resetCommandState() {
    this._endRequest();
    this.window = null;
    this.aim = null;
    this.hotGrip = null;
    this.renderer.setPreview([]);
    this.renderer.setDragMatrix(null);
    this.renderer.setHidden(new Set());
    this.angleLock = null;
    this.selMode = 'add';
    clearTimeout(this._acqTimer);
    this.acquired = [];
    this._acqKey = null;
  }

  /**
   * Run a view command (zoom, pan) in the middle of another command: the
   * outer prompt is parked and restored afterwards instead of cancelled.
   */
  async _transparent(def, args) {
    // A typed snap override or <angle lock waits for the outer prompt's point.
    const slot = { request: this.request, snapOverride: this.snapOverride, angleLock: this.angleLock };
    this._parked.push(slot);
    this.request = null;
    this.snapOverride = null;
    this.angleLock = null;
    try {
      await def.run(this, args);
    } catch (err) {
      if (!(err instanceof CancelError)) console.error(err);
    } finally {
      this.window = null;
      const i = this._parked.indexOf(slot);
      // Still parked: the outer command resumes. Otherwise cancelAll() has
      // already rejected it and the inner prompt.
      if (i >= 0) {
        this._parked.splice(i, 1);
        if (this.request && this.request !== slot.request) {
          const r = this.request;
          this.request = null;
          r.reject(new CancelError());
        }
        const outer = slot.request;
        this.request = outer;
        if (outer) {
          this.snapOverride = slot.snapOverride;
          this.angleLock = slot.angleLock;
          this.ui.prompt(outer.prompt, outer.options, outer.opts.defaultLabel);
        }
      }
      this._updateCursor(this.cursor.sx, this.cursor.sy);
    }
  }

  /** Cancel the current prompt and any prompts parked by transparent commands. */
  cancelAll() {
    const parked = this._parked.splice(0);
    const r = this.cancel();
    for (const p of parked) p.request?.reject(new CancelError());
    return r || parked.length > 0;
  }

  /** Stop using the current document (for example when every drawing is closed). */
  detach() {
    if (this.request || this._parked.length) this.cancelAll();
    // Pending hover/overlay frames and the snap-acquire timer have nothing left to draw.
    clearTimeout(this._acqTimer);
    cancelAnimationFrame(this._hoverRaf);
    cancelAnimationFrame(this._overlayRaf);
    this._hoverRaf = this._overlayRaf = 0;
    this._clearZoomHud();
    this._extCache = null;
    if (this.el?.style) this.el.style.cursor = '';
    const wasActive = !!this.active;
    this.active = null;
    this._resetCommandState();
    this.ui.prompt(null);
    if (wasActive) this.ui.commandChanged?.(null);
    this._stashLastPoints();
    this.lastPoint = this.lastLineEnd = null;
    this.doc = null;
    this.grips = [];
    this.acquired = [];
  }

  /** Cancel the running command (or clear the selection when idle). */
  cancel() {
    if (this.request) {
      const r = this.request;
      this.request = null;
      this.window = null;
      r.reject(new CancelError());
      return true;
    }
    if (this.active) {
      // The command is busy with something other than a prompt (a dialog,
      // the clipboard); it finishes on its own.
      return true;
    }
    if (this.window) {
      this.window = null;
      this.drawOverlay();
      return true;
    }
    if (this.doc && this.selection.size) {
      this.clearSelection();
      return true;
    }
    return false;
  }

  get busy() {
    return !!this.active;
  }

  // Requests --------------------------------------------------------------

  _ask(kind, prompt, opts = {}) {
    if (this.request) this.request.reject(new CancelError());
    return new Promise((resolve, reject) => {
      this.request = { kind, prompt, opts, resolve, reject, options: opts.options || [] };
      this.angleLock = null;
      this.ui.prompt(prompt, this.request.options, opts.defaultLabel);
      this._updateCursor(this.cursor.sx, this.cursor.sy, true);
    });
  }

  _endRequest() {
    this.request = null;
    this.snapOverride = null;
    this.snap = null;
    this.tracks = [];
    this.renderer.setPreview([]);
  }

  _resolve(value) {
    const r = this.request;
    if (!r) return;
    this._endRequest();
    r.resolve(value);
  }

  /** Ask for a point. Returns {x, y} | {option} | null (Enter). */
  getPoint(prompt, opts = {}) {
    return this._ask('point', prompt, opts);
  }

  /**
   * Ask for a distance: typed value, or a pick from base (or two picks).
   * opts.factor shows the default as a plain number (a scale factor, not a length).
   */
  async getDistance(prompt, opts = {}) {
    const def = opts.default;
    const plain = opts.factor && Number.isFinite(def);
    const shown = plain ? String(+def.toPrecision(10)) : formatLinear(def, this.header);
    const label = def !== undefined ? `${prompt} <${shown}>` : prompt;
    const pending = this._ask('distance', label, opts);
    const req = this.request;
    const r = await pending;
    if (r === null) return def ?? null;
    if (typeof r === 'number' || r?.option) return r;
    if (opts.base) {
      return opts.factor ? this._factorWithAnchor(opts.base, r, req?._touchAnchor) : Math.hypot(r.x - opts.base.x, r.y - opts.base.y);
    }
    const pending2 = this._ask('distance', 'Second point', { ...opts, base: r });
    const req2 = this.request;
    const q = await pending2;
    if (q === null) return def ?? null;
    if (typeof q === 'number' || q?.option) return q;
    return opts.factor ? this._factorWithAnchor(r, q, req2?._touchAnchor) : Math.hypot(q.x - r.x, q.y - r.y);
  }

  /** Ask for an angle in radians: typed (degrees by default) or picked from base. */
  async getAngle(prompt, opts = {}) {
    const def = opts.default;
    const label = def !== undefined ? `${prompt} <${formatAngle(def, this.header)}>` : prompt;
    const pending = this._ask('angle', label, opts);
    const req = this.request;
    const r = await pending;
    if (r === null) return def ?? null;
    if (typeof r === 'number' || r?.option) return r;
    if (opts.base) {
      const a = Math.atan2(r.y - opts.base.y, r.x - opts.base.x);
      // A touch drag rotates relative to where the finger landed: the aiming
      // crosshair sits above the finger, so its absolute angle from the base
      // would jump toward straight-up the moment the drag starts.
      if (opts.touchRelativeAngle && req && req._touchAngleAnchor !== undefined) {
        const d = a - req._touchAngleAnchor;
        return Math.atan2(Math.sin(d), Math.cos(d));
      }
      return a;
    }
    const pending2 = this._ask('angle', 'Second point', { ...opts, base: r });
    const req2 = this.request;
    const q = await pending2;
    if (q === null) return def ?? null;
    if (typeof q === 'number' || q?.option) return q;
    const a2 = Math.atan2(q.y - r.y, q.x - r.x);
    if (opts.touchRelativeAngle && req2 && req2._touchAngleAnchor !== undefined) {
      const d = a2 - req2._touchAngleAnchor;
      return Math.atan2(Math.sin(d), Math.cos(d));
    }
    return a2;
  }

  /**
   * Scale factor for a point picked from `base`. With a mouse this is the
   * distance itself (AutoCAD's rule: a point 2 units away scales by 2). A
   * touch drag instead measures against the distance where the finger landed:
   * the aiming crosshair floats above the fingertip, so the absolute distance
   * starts tens of drawing units out and the object explodes in size.
   */
  _factorWithAnchor(base, p, anchor) {
    const d = Math.hypot(p.x - base.x, p.y - base.y);
    if (anchor === undefined) return d;
    // A landing essentially on the base point leaves no usable distance to
    // measure against; fall back to half the aiming offset in world units.
    const aimDist = TOUCH_AIM.offset / this.camera.scale;
    const denom = anchor >= aimDist * 0.05 ? anchor : aimDist * 0.5;
    return d / denom;
  }

  factorFromPoint(base, p) {
    return this._factorWithAnchor(base, p, this.request?._touchAnchor);
  }

  /** Angle from `base` to `p`, relative to a touch drag's landing angle when one was recorded. */
  angleFromPoint(base, p) {
    const a = Math.atan2(p.y - base.y, p.x - base.x);
    const anchor = this.request?._touchAngleAnchor;
    if (anchor === undefined) return a;
    const d = a - anchor;
    return Math.atan2(Math.sin(d), Math.cos(d));
  }

  /** Ask for a keyword; returns its value or the default on Enter. */
  async getKeyword(prompt, options, def) {
    const r = await this._ask('keyword', prompt, { options, defaultLabel: def });
    if (r === null) return def ?? null;
    return r.option ?? r;
  }

  /** Ask for a number. */
  async getNumber(prompt, opts = {}) {
    const def = opts.default;
    const label = def !== undefined ? `${prompt} <${def}>` : prompt;
    for (;;) {
      const r = await this._ask('number', label, opts);
      if (r === null) return def ?? null;
      if (r?.option) return r;
      if (Number.isFinite(r) && (opts.min === undefined || r >= opts.min) && (opts.max === undefined || r <= opts.max)) return r;
      const { min, max } = opts;
      let range = '';
      if (min !== undefined && max !== undefined) range = ` from ${min} to ${max}`;
      else if (min !== undefined) range = ` of at least ${min}`;
      else if (max !== undefined) range = ` of at most ${max}`;
      this.ui.log(`Enter a number${range}.`, 'error');
    }
  }

  /** Ask for a line of text. */
  async getString(prompt, opts = {}) {
    const r = await this._ask('string', prompt, opts);
    if (r === null) return opts.default ?? '';
    return r;
  }

  /** Pick one object. Returns { id, ent, x, y } | {option} | null. */
  getEntity(prompt, opts = {}) {
    return this._ask('entity', prompt, opts);
  }

  /**
   * Select objects. Uses the current selection when there is one (unless
   * opts.fresh), otherwise lets the user build a selection and press Enter.
   * Returns an array of ids (possibly empty).
   */
  async getSelection(prompt = 'Select objects', opts = {}) {
    if (!opts.fresh && this.selection.size) {
      const ids = [...this.selection].filter((id) => this._editable(id) && (!opts.filter || opts.filter(this.drawing.get(id))));
      if (ids.length) {
        this.previousSelection = new Set(ids);
        return ids;
      }
      // Nothing usable was preselected (for example a locked layer): ask.
    }
    this.clearSelection();
    this.selMode = 'add';
    const options = [
      { key: 'ALL', label: 'All', value: 'all' },
      { key: 'L', label: 'Last', value: 'last' },
      { key: 'P', label: 'Previous', value: 'previous' },
      { key: 'R', label: 'Remove', value: 'remove' },
      { key: 'A', label: 'Add', value: 'add' },
    ];
    for (;;) {
      const r = await this._ask('select', `${prompt}${this.selection.size ? ` (${this.selection.size} found)` : ''}`, { ...opts, options });
      if (r === null) break;
      if (r.option === 'all') this.addToSelection(this._allEditable(opts.filter));
      else if (r.option === 'last') {
        // The newest object (ids only increase), not the topmost in draw order.
        let last = 0;
        for (const id of this.drawing.entities.keys()) if (id > last && this._editable(id)) last = id;
        if (last) this.addToSelection([last]);
      } else if (r.option === 'previous') this.addToSelection([...this.previousSelection].filter((id) => this.drawing.entities.has(id)));
      else if (r.option === 'remove') this.selMode = 'remove';
      else if (r.option === 'add') this.selMode = 'add';
      if (opts.single && this.selection.size) break;
    }
    this.selMode = 'add';
    let ids = [...this.selection];
    if (opts.filter) ids = ids.filter((id) => opts.filter(this.drawing.get(id)));
    this.previousSelection = new Set(ids);
    return ids;
  }

  /** Clear the visible selection without touching previousSelection. */
  clearSelection() {
    if (!this.doc) return;
    this.doc.selection = new Set();
    this.renderer.setSelection(this.doc.selection);
    this.refreshGrips();
    this.ui.selectionChanged?.();
    this.drawOverlay();
  }

  setSelection(ids) {
    this.doc.selection = new Set(ids);
    this.renderer.setSelection(this.doc.selection);
    this.refreshGrips();
    this.ui.selectionChanged?.();
    this.drawOverlay();
  }

  addToSelection(ids) {
    const s = new Set(this.selection);
    for (const id of ids) {
      if (this.selMode === 'remove') s.delete(id);
      else if (this._editable(id)) s.add(id);
    }
    this.setSelection(s);
  }

  /**
   * The ids in draw order (bottom first) instead of the order they were
   * picked or found in, so that copies stack like their originals.
   */
  inDrawOrder(ids) {
    if (ids.length < 2) return ids;
    const set = new Set(ids);
    const out = [];
    for (const id of this.drawing.entities.keys()) if (set.has(id)) out.push(id);
    return out;
  }

  _editable(id) {
    const e = this.drawing.get(id);
    return !!e && this.drawing.layerEditable(e.layer);
  }

  _allEditable(filter) {
    const out = [];
    for (const [id, e] of this.drawing.entities) if (this.drawing.layerEditable(e.layer) && (!filter || filter(e))) out.push(id);
    return out;
  }

  // Typed input -------------------------------------------------------------

  /** Handle text submitted from the command line (Enter or Space). */
  submit(text) {
    const t = text.trim();
    const r = this.request;
    // In-place text editing (app.editText) finishes in its own box: Enter
    // from the command line would end the command and drop the text typed.
    if (r?.kind === 'text') return;
    if (!r) {
      if (!t) {
        if (this.lastCommand) this.run(this.lastCommand);
        return;
      }
      this.run(t);
      return;
    }
    if (!t) {
      // Enter with nothing typed.
      // With a typed <angle lock, Enter releases the lock first.
      if (r.kind === 'point' && this.angleLock !== null) {
        this.angleLock = null;
        this.ui.log('Angle lock released', 'muted');
        this._updateCursor(this.cursor.sx, this.cursor.sy, true);
        return;
      }
      this._resolve(null);
      return;
    }
    // 'ZOOM, 'PAN, ...: a view command in the middle of this one.
    if (t[0] === "'" && r.kind !== 'string') {
      const def = this.find(t);
      if (def?.transparent) this.run(def);
      else this.ui.log(`${t.slice(1)} cannot be used inside another command.`, 'error');
      return;
    }
    // Snap overrides typed at a point prompt (END, MID, CEN, ...).
    const ov = SNAP_KEYWORDS[t.toUpperCase()];
    if (ov && (r.kind === 'point' || r.kind === 'distance' || r.kind === 'angle') && !matchOption(t, r.options)) {
      this.setSnapOverride(ov);
      return;
    }
    const opt = matchOption(t, r.options);
    if (opt) {
      this.ui.log(`${r.prompt}: ${t}`, 'input');
      this._resolve({ option: opt });
      return;
    }
    const header = this.header;
    switch (r.kind) {
      case 'point':
      case 'distance':
      case 'angle': {
        if (r.kind === 'angle') {
          const a = parseAngle(t, header);
          if (Number.isFinite(a)) {
            this.ui.log(`${r.prompt}: ${t}`, 'input');
            return this._resolve(a);
          }
        }
        const p = parsePointInput(t, { last: r.opts.base || this.lastPoint, header });
        if (p.kind === 'point') {
          this.ui.log(`${r.prompt}: ${t}`, 'input');
          this.lastPoint = { x: p.x, y: p.y };
          return this._resolve({ x: p.x, y: p.y });
        }
        if (p.kind === 'distance') {
          if (r.kind === 'distance') {
            this.ui.log(`${r.prompt}: ${t}`, 'input');
            return this._resolve(p.d);
          }
          const base = r.opts.base;
          if (r.kind === 'point' && base) {
            // Direct distance entry along the current (tracked) direction.
            const dir = this._direction(base);
            if (dir) {
              const q = { x: base.x + dir.x * p.d, y: base.y + dir.y * p.d };
              this.ui.log(`${r.prompt}: ${t}`, 'input');
              this.lastPoint = q;
              return this._resolve(q);
            }
          }
        }
        if (p.kind === 'angle' && r.kind === 'point' && r.opts.base) {
          this.angleLock = p.a;
          this.ui.log(`Angle locked at ${formatAngle(p.a, header)}`, 'muted');
          this._updateCursor(this.cursor.sx, this.cursor.sy, true);
          return;
        }
        this.ui.log('Invalid point. Use x,y or @dx,dy or @distance<angle.', 'error');
        return;
      }
      case 'number': {
        const v = parseNumber(t, header);
        this.ui.log(`${r.prompt}: ${t}`, 'input');
        return this._resolve(Number.isFinite(v) ? v : NaN);
      }
      case 'string':
        this.ui.log(`${r.prompt}: ${t}`, 'input');
        return this._resolve(text);
      case 'keyword':
        this.ui.log(`Choose one of: ${r.options.map((o) => o.label).join(', ')}`, 'error');
        return;
      case 'select':
      case 'entity':
        this.ui.log('Select objects in the drawing, or press Enter to finish.', 'error');
        return;
    }
  }

  /** Whether Space should act like Enter right now (not while typing text). */
  get spaceSubmits() {
    return !(this.request && this.request.kind === 'string' && this.request.opts.spaces !== false);
  }

  /** Unit vector from base toward the cursor (respecting locks), or null. */
  _direction(base) {
    if (this.angleLock !== null) {
      const { ux, uy } = unitAt(this.angleLock);
      return { x: ux, y: uy };
    }
    const dx = this.cursor.fx - base.x,
      dy = this.cursor.fy - base.y;
    const l = Math.hypot(dx, dy);
    return l > 1e-12 ? { x: dx / l, y: dy / l } : null;
  }

  // Pointer handling ----------------------------------------------------------

  _bind() {
    const el = this.el;
    el.addEventListener('pointerdown', (e) => this._down(e));
    el.addEventListener('pointermove', (e) => this._move(e));
    el.addEventListener('pointerup', (e) => this._up(e));
    el.addEventListener('pointercancel', (e) => this._cancelPointer(e));
    el.addEventListener('pointerleave', (e) => {
      if (e.pointerType === 'mouse') {
        this.cursor.inside = false;
        this.drawOverlay();
      }
    });
    el.addEventListener('wheel', (e) => this._wheel(e), { passive: false });
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      // A touch long-press is part of placing a point, not a menu request.
      if (e.pointerType === 'touch' || e.pointerType === 'pen' || e.sourceCapabilities?.firesTouchEvents) return;
      // Shift+F10 or the Menu key: open the menu at the cursor (or the canvas centre).
      if (performance.now() - (this._rightDownAt || 0) > 400) {
        const r = this.el.getBoundingClientRect();
        const inside = this.cursor.inside && this.cursor.sx >= 0;
        this._contextMenu(r.left + (inside ? this.cursor.sx : r.width / 2), r.top + (inside ? this.cursor.sy : r.height / 2));
      }
    });
    el.addEventListener('dblclick', (e) => this._dblclick(e));
    el.addEventListener('auxclick', (e) => {
      if (e.button === 1) e.preventDefault();
    });
  }

  _pos(e) {
    const r = this.el.getBoundingClientRect();
    return { sx: e.clientX - r.left, sy: e.clientY - r.top };
  }

  _down(e) {
    this.lastPointerType = e.pointerType;
    this.shiftDown = e.shiftKey;
    this.el.focus({ preventScroll: true });
    const { sx, sy } = this._pos(e);
    const p = { sx, sy, type: e.pointerType, sx0: sx, sy0: sy, t: performance.now(), button: e.button };
    // Pressing the "Fit drawing" marker is a tap to fit, not a pick; a drag or a
    // second finger (pinch) cancels it, so the marker never blocks zooming out.
    // The Pan tool ignores the marker and pans from anywhere.
    if (e.button === 0 && !this.gesture && !this.panTool && inLocator(this._locator(), sx, sy)) p.locatorPress = true;
    this.pointers.set(e.pointerId, p);
    try {
      this.el.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    if (e.pointerType === 'touch' && this.pointers.size === 2) {
      this._startGesture();
      return;
    }
    if (this.gesture) return;
    if (p.locatorPress) {
      e.preventDefault();
      return;
    }
    if (e.button === 1 || (e.button === 0 && this.panTool)) {
      e.preventDefault();
      this.panning = { sx, sy, moved: false, id: e.pointerId, mid: e.button === 1 };
      this.el.classList.add('is-panning');
      return;
    }
    if (e.button === 2) {
      this._rightDownAt = performance.now();
      this.pointers.delete(e.pointerId);
      this._contextMenu(e.clientX, e.clientY);
      return;
    }
    if (e.button !== 0) return;
    p.downCursor = { ...this.cursor };
    if (e.pointerType === 'touch') {
      // While a prompt (or a pending selection window) needs aiming, the finger
      // drives the offset crosshair and places its point on lift. Otherwise touch
      // acts on lift and a drag pans the view.
      if (this._canAim()) {
        this._startAim(e.pointerId, sx, sy);
        return;
      }
      this._updateCursor(sx, sy);
      p.maybePan = true;
      return;
    }
    this._updateCursor(sx, sy);
    this._press(e, p);
  }

  /** Whether a touch should drive the precision crosshair instead of panning the view. */
  _canAim() {
    const r = this.request;
    if (r) return r.kind === 'point' || r.kind === 'distance' || r.kind === 'angle' || r.kind === 'entity' || r.kind === 'select';
    return !!this.window;
  }

  _startAim(id, sx, sy) {
    // The crosshair always sits the same distance above the finger, so every tap
    // maps to a point the same way (a tap near the top edge clamps to the top
    // instead of flipping to the other side, which would skew a shape drawn
    // across that line). The loupe slides inward at the edges to stay visible.
    this.aim = { id, finger: { sx, sy }, offset: -TOUCH_AIM.offset, sx, sy };
    // Each new touch feels the first snap point it catches, even one the last touch used.
    this._snapBuzzed = null;
    this._moveAim(sx, sy);
  }

  /** Short vibration on a touch screen for a snap, a pick or a selection window. */
  _haptic(kind) {
    if (this.lastPointerType !== 'touch' || this.settings.haptics === false) return;
    this.ui.haptic?.(kind);
  }

  _moveAim(sx, sy) {
    const aim = this.aim;
    if (!aim) return;
    const cam = this.camera;
    aim.finger.sx = sx;
    aim.finger.sy = sy;
    aim.sx = Math.max(0, Math.min(cam.width, sx));
    aim.sy = Math.max(0, Math.min(cam.height, sy + aim.offset));
    // A selection window begun by a previous tap follows the crosshair live.
    if (this.window) {
      this.window.x2 = aim.sx;
      this.window.y2 = aim.sy;
    }
    this.cursor.inside = true;
    this._updateCursor(aim.sx, aim.sy, true);
  }

  /** Primary press at the current cursor (mouse down or touch lift). */
  _press(e, p) {
    const r = this.request;
    const shift = e.shiftKey;
    if (r) {
      if (r.kind === 'point' || r.kind === 'distance' || r.kind === 'angle') {
        if (r.opts.drag && p) {
          p.dragResolve = true;
          return;
        }
        // The second press of a double click on a grip does not place it (see _dblclick).
        // A finger double tap is measured where the finger lands, not at the offset crosshair.
        const gx = p?.type === 'touch' ? p.sx0 : this.cursor.sx;
        const gy = p?.type === 'touch' ? p.sy0 : this.cursor.sy;
        if (this._gripDoubleClick(gx, gy)) return;
        const pt = { x: this.cursor.fx, y: this.cursor.fy };
        this.lastPoint = pt;
        this._resolve(pt);
        return;
      }
      if (r.kind === 'entity') {
        const hit = this._pick(this.cursor.x, this.cursor.y, r.opts.filter);
        if (hit) {
          this._haptic('pick');
          this._resolve({ id: hit.id, ent: this.drawing.get(hit.id), x: this.cursor.x, y: this.cursor.y });
        }
        return;
      }
      if (r.kind === 'select') {
        this._selectPress(this.cursor.sx, this.cursor.sy, shift, p);
        return;
      }
      return;
    }
    // Idle: grips first, then objects, then a selection window. Shift
    // removes from the selection, also when the click lands on a grip.
    if (this.hoverGrip >= 0 && !shift) {
      this._startGripEdit(this.hoverGrip, p);
      return;
    }
    // A finger tapping empty space drops the selection; a mouse starts a window there.
    if (!this.window && p?.type === 'touch' && this.selection.size && !shift && this.selMode !== 'remove' && !this._pick(this.cursor.x, this.cursor.y)) {
      this.clearSelection();
      return;
    }
    this._selectPress(this.cursor.sx, this.cursor.sy, shift, p);
  }

  _selectPress(sx, sy, shift, p) {
    if (this.window) {
      this._finishWindow(sx, sy, shift);
      return;
    }
    const hit = this._pick(this.cursor.x, this.cursor.y);
    if (hit) {
      this._haptic('pick');
      if (shift || this.selMode === 'remove') {
        const s = new Set(this.selection);
        s.delete(hit.id);
        this.setSelection(s);
      } else this.addToSelection([hit.id]);
      return;
    }
    this.window = { x1: sx, y1: sy, x2: sx, y2: sy, shift, pointer: p };
    if (p) p.windowStart = true;
    this.drawOverlay();
  }

  _finishWindow(sx, sy, shift) {
    const w = this.window;
    this.window = null;
    const a = this.camera.toWorld(Math.min(w.x1, sx), Math.max(w.y1, sy));
    const b = this.camera.toWorld(Math.max(w.x1, sx), Math.min(w.y1, sy));
    const crossing = sx < w.x1;
    const ids = this.windowSelect(a.x, a.y, b.x, b.y, crossing);
    // A window that caught objects answers with its own double pulse.
    if (ids.length) this._haptic('window');
    if (shift || w.shift || this.selMode === 'remove') {
      const s = new Set(this.selection);
      for (const id of ids) s.delete(id);
      this.setSelection(s);
    } else this.addToSelection(ids);
    this.drawOverlay();
  }

  /** Ids inside (window) or touching (crossing) the world rectangle. */
  windowSelect(x0, y0, x1, y1, crossing) {
    const idx = this.doc.index;
    const d = this.drawing;
    if (!crossing) {
      const ids = idx.searchInside(x0, y0, x1, y1).filter((id) => this._editable(id));
      return ids;
    }
    const tol = 0.5 / this.camera.scale;
    const out = [];
    for (const id of idx.search(x0, y0, x1, y1, true)) {
      if (!this._editable(id)) continue;
      const ent = d.get(id);
      const b = idx.bounds(id);
      if (b && b[0] >= x0 && b[2] <= x1 && b[1] >= y0 && b[3] <= y1) out.push(id);
      else if (entityCrossesRect(d, ent, [x0, y0, x1, y1], tol)) out.push(id);
    }
    return out;
  }

  /** Hit radius in screen pixels: a fingertip needs more room than a mouse pointer. */
  _hitPx(px) {
    return this.lastPointerType === 'touch' ? Math.max(px, TOUCH_HIT_PX) : px;
  }

  /** Object snap aperture in screen pixels, widened for touch. */
  _aperturePx() {
    const px = this.settings.aperture;
    return this.lastPointerType === 'touch' ? Math.max(px, TOUCH_SNAP_PX) : px;
  }

  _pick(x, y, filter) {
    const r = this._hitPx(this.settings.pickbox) / this.camera.scale;
    const ids = this.doc.index.search(x - r, y - r, x + r, y + r, true).filter((id) => this._editable(id));
    const hit = pickEntity(this.drawing, ids, x, y, r, filter);
    if (hit) return hit;
    // Text glyphs are thin strokes with nothing to land on: clicking anywhere
    // inside a text entity's box picks it, like the frame AutoCAD shows.
    let best = null;
    for (const id of ids) {
      const ent = this.drawing.get(id);
      if (!ent || (ent.type !== 'text' && ent.type !== 'mtext') || (filter && !filter(ent))) continue;
      const b = textBounds(ent, this.drawing.textStyles.get(ent.style));
      if (x < b[0] - r || x > b[2] + r || y < b[1] - r || y > b[3] + r) continue;
      const d = Math.hypot(x - (b[0] + b[2]) / 2, y - (b[1] + b[3]) / 2);
      if (!best || d < best.d) best = { id, d };
    }
    return best;
  }

  _move(e) {
    const { sx, sy } = this._pos(e);
    const p = this.pointers.get(e.pointerId);
    if (p) {
      p.sx = sx;
      p.sy = sy;
    }
    // Sliding off the fit marker turns the press into a cancelled tap; pinching
    // (a second finger) has already cleared the flag in _startGesture. A finger
    // that slides off with nothing to aim at carries on as a pan from the press.
    if (p?.locatorPress) {
      if (Math.hypot(sx - p.sx0, sy - p.sy0) <= DRAG_PX) return;
      delete p.locatorPress;
      if (e.pointerType === 'touch' && !this._canAim()) p.maybePan = true;
      else {
        p.panned = true;
        return;
      }
    }
    if (this.gesture) {
      this._updateGesture();
      return;
    }
    if (this.panning) {
      this.camera.panBy(sx - this.panning.sx, sy - this.panning.sy);
      this.panning.sx = sx;
      this.panning.sy = sy;
      this.panning.moved = true;
      this.viewChanged();
      return;
    }
    if (this.aim && this.aim.id === e.pointerId) {
      // The aiming finger slides the crosshair; it never pans the view.
      this._moveAim(sx, sy);
      return;
    }
    if (p && p.maybePan && e.pointerType === 'touch') {
      // One finger drag pans when no prompt is asking for a point or object.
      if (Math.hypot(sx - p.sx0, sy - p.sy0) > DRAG_PX * 2 || p.panned) {
        if (!p.panned) {
          p.panned = true;
          p.lx = p.sx0;
          p.ly = p.sy0;
          // Panning replaces a selection window begun by an earlier tap.
          if (this.window) {
            this.window = null;
            this.drawOverlay();
          }
        }
        this.camera.panBy(sx - p.lx, sy - p.ly);
        p.lx = sx;
        p.ly = sy;
        this.viewChanged();
        return;
      }
    }
    this.cursor.inside = true;
    if (this.window) {
      this.window.x2 = sx;
      this.window.y2 = sy;
      if (p && p.windowStart && Math.hypot(sx - p.sx0, sy - p.sy0) > DRAG_PX) p.windowDrag = true;
    }
    this._updateCursor(sx, sy);
  }

  _up(e) {
    const p = this.pointers.get(e.pointerId);
    this.pointers.delete(e.pointerId);
    if (this.gesture) {
      if (this.pointers.size < 2) this._endGesture();
      return;
    }
    if (this.panning && this.panning.id === e.pointerId) {
      this._endPan();
      return;
    }
    if (!p) return;
    const { sx, sy } = this._pos(e);
    // A tap on the "Fit drawing" marker returns to the drawing extents.
    if (p.locatorPress) {
      delete p.locatorPress;
      if (Math.hypot(sx - p.sx0, sy - p.sy0) <= DRAG_PX) this.zoomExtents();
      return;
    }
    if (e.pointerType === 'touch') {
      if (this.aim && this.aim.id === e.pointerId) {
        this._moveAim(sx, sy);
        this.aim = null;
        // Lift places the point (or picks the object) under the crosshair.
        this._press(e, p);
        this.drawOverlay();
        return;
      }
      // A drag panned the view; a tap acts here.
      if (p.panned) return;
      this._updateCursor(sx, sy);
      this._press(e, p);
      return;
    }
    if ((p.dragResolve || p.gripDrag) && this.request) {
      const moved = Math.hypot(sx - p.sx0, sy - p.sy0) > DRAG_PX;
      if (moved) {
        const pt = { x: this.cursor.fx, y: this.cursor.fy };
        this._resolve(pt);
      } else if (this.request) this.request.opts.drag = false;
      return;
    }
    if (this.window && p.windowDrag) this._finishWindow(sx, sy, e.shiftKey);
  }

  _cancelPointer(e) {
    if (this.aim && this.aim.id === e.pointerId) {
      this.aim = null;
      this.drawOverlay();
    }
    this.pointers.delete(e.pointerId);
    if (this.gesture && this.pointers.size < 2) this._endGesture();
    else if (this.panning?.id === e.pointerId) this._endPan();
  }

  _endPan() {
    this.panning = null;
    this.el.classList.remove('is-panning');
  }

  /**
   * A pinch ended: the remaining finger keeps panning from where it is now
   * (with the Pan tool too, whose drag began before the pinch).
   */
  _endGesture() {
    this.gesture = null;
    for (const [id, q] of this.pointers) {
      q.panned = true;
      q.lx = q.sx;
      q.ly = q.sy;
      if (this.panning) Object.assign(this.panning, { id, sx: q.sx, sy: q.sy });
    }
    if (this.panning && !this.pointers.size) this._endPan();
    this.drawOverlay();
  }

  _startGesture() {
    const pts = [...this.pointers.values()];
    // A pending window and the aiming crosshair from the first finger are abandoned.
    this.window = null;
    this.aim = null;
    for (const p of pts) {
      p.panned = true;
      delete p.locatorPress;
      p.lx = p.sx;
      p.ly = p.sy;
    }
    this.gesture = { mid: mid(pts), dist: dist(pts) };
    this.drawOverlay();
  }

  _updateGesture() {
    const pts = [...this.pointers.values()];
    if (pts.length < 2) return;
    const m = mid(pts),
      d = dist(pts);
    const g = this.gesture;
    this.camera.panBy(m.sx - g.mid.sx, m.sy - g.mid.sy);
    if (g.dist > 0 && d > 0) this.camera.zoomAt(m.sx, m.sy, d / g.dist);
    g.mid = m;
    g.dist = d;
    this.viewChanged();
  }

  _wheel(e) {
    e.preventDefault();
    const { sx, sy } = this._pos(e);
    let dy = e.deltaY,
      dx = e.deltaX;
    if (e.deltaMode === 1) {
      dy *= 16;
      dx *= 16;
    } else if (e.deltaMode === 2) {
      dy *= 400;
      dx *= 400;
    }
    // Trackpads scroll in small fractional steps (a pinch sets ctrlKey). Mouse wheels give
    // lines, large steps, or on macOS multiples of 4.000244140625 px.
    const macWheel = dx === 0 && dy !== 0 && Number.isInteger(Math.abs(dy) / MAC_WHEEL_STEP);
    const trackpadPan = !e.ctrlKey && !macWheel && (Math.abs(dx) > 0.5 || (e.deltaMode === 0 && Math.abs(dy) < 40 && !Number.isInteger(dy)));
    if (trackpadPan && this.settings.trackpadPan !== false) {
      this.camera.panBy(-dx, -dy);
    } else {
      // A macOS step is tiny: zoom about as much as a line-mode notch, at most four per event.
      if (macWheel) dy = Math.sign(dy) * Math.min(Math.abs(dy) / MAC_WHEEL_STEP, 4) * 48;
      const k = e.ctrlKey ? 0.01 : 0.0018;
      this.camera.zoomAt(sx, sy, Math.exp(-dy * k));
    }
    this.viewChanged();
    this._updateCursor(sx, sy);
  }

  _dblclick(e) {
    const { sx, sy } = this._pos(e);
    // A double click on a grip opens the object like one anywhere else on
    // it: the grip edit its first or second press began is dropped.
    if (this._gripDoubleClick(sx, sy)) this.cancelAll();
    else if (this.request || this.active) return;
    const w = this.camera.toWorld(sx, sy);
    const hit = this._pick(w.x, w.y);
    if (!hit) return;
    // The phone touch shell must not pop Properties open on a quick second tap
    // while selecting; pass where the double tap came from so the app can tell.
    const source = e.pointerType ? e.pointerType : this.lastPointerType;
    this.ui.editEntity?.(hit.id, source === 'touch' ? 'touch' : 'mouse');
  }

  // Cursor, snaps and tracking -------------------------------------------------

  _updateCursor(sx, sy, force) {
    if (sx < 0 || !this.doc) return;
    const cam = this.camera;
    const c = this.cursor;
    c.sx = sx;
    c.sy = sy;
    const w = cam.toWorld(sx, sy);
    c.x = w.x;
    c.y = w.y;
    const r = this.request;
    const wantsPoint = r && (r.kind === 'point' || r.kind === 'distance' || r.kind === 'angle');
    this.snap = null;
    this.tracks = [];
    // Set again by _track when the point is on a tracking line.
    this.trackLabel = null;
    let fx = w.x,
      fy = w.y;
    if (wantsPoint) {
      const base = r.opts.base || null;
      const st = this.settings;
      let snapped = false;
      // A one-shot override snaps to that mode only, even with object snap off.
      const modes = this.snapOverride ? new Set([this.snapOverride]) : new Set(st.osnapModes);
      if ((st.osnap || this.snapOverride) && !r.opts.noSnap) {
        const ap = this._aperturePx() / cam.scale;
        const ids = this.doc.index.search(w.x - ap, w.y - ap, w.x + ap, w.y + ap, true);
        // Extension has no point of its own: hovering an end acquires it and
        // the cursor then tracks along the extension (see _track).
        const extOnly = this.snapOverride === 'ext';
        const s = extOnly ? null : findSnap(this.drawing, ids, w.x, w.y, ap, modes, base);
        if (s) {
          fx = s.x;
          fy = s.y;
          snapped = true;
          this.snap = s;
          this._acquire(s);
        } else if (extOnly) {
          this._acquire(findSnap(this.drawing, ids, w.x, w.y, ap, new Set(['end']), base));
        } else this._acquire(null);
      }
      // A quiet measure (text Height/Rotation) measures to the free cursor:
      // polar/object tracking must not bend the picked point onto an axis.
      const quiet = !!r.opts.noReadout;
      if (!snapped) {
        if (st.snap) {
          const g = st.snapSpacing || 10;
          fx = Math.round(fx / g) * g;
          fy = Math.round(fy / g) * g;
        }
        if (!quiet) {
          const t = this._track(base, fx, fy);
          fx = t.x;
          fy = t.y;
        }
      } else if (base && this.angleLock !== null) {
        // A typed <angle lock wins: the snap only sets the distance along it.
        const t = this._track(base, fx, fy);
        fx = t.x;
        fy = t.y;
      }
      // Alignment magnet: resist at the x (or y) of an existing endpoint, so
      // the new segment meets the old geometry squarely while drawing. It
      // never applies while moving existing objects (grip edits, MOVE & co.)
      // or on a quiet measure: there the point must follow the cursor freely,
      // diagonally included, instead of locking onto an axis line.
      const editCmds = ['GRIPEDIT', 'MOVE', 'COPY', 'ROTATE', 'SCALE', 'MIRROR', 'STRETCH', 'TEXT', 'MTEXT'];
      const noMagnet = quiet || editCmds.includes(this.active?.def?.name || '');
      if (!noMagnet && !snapped && base && !r.opts.noSnap && !this.snapOverride && this.angleLock === null && (st.osnap || st.otrack || st.polar || st.ortho)) {
        const m = this._magnet(base, fx, fy);
        if (m) {
          fx = m.x;
          fy = m.y;
          this.snap = { x: fx, y: fy, mode: 'int', tracked: true };
          if (m.lockX !== null) this._trackLine({ x: m.lockX, y: fy }, 0, 1);
          if (m.lockY !== null) this._trackLine({ x: fx, y: m.lockY }, 1, 0);
        }
      }
      // First touch aim of a factor/relative-angle request anchors the drag:
      // later points are measured against where the finger landed. The raw aim
      // point (w), not the snapped/aligned fx,fy: landing near the base point
      // itself would otherwise snap onto it and anchor the drag at zero.
      if (base && this.aim) {
        if (r.opts.factor && r._touchAnchor === undefined) r._touchAnchor = Math.hypot(w.x - base.x, w.y - base.y);
        if (r.opts.touchRelativeAngle && r._touchAngleAnchor === undefined) r._touchAngleAnchor = Math.atan2(w.y - base.y, w.x - base.x);
      }
    } else {
      this._idleHover(w.x, w.y, sx, sy);
    }
    c.fx = fx;
    c.fy = fy;
    if (wantsPoint && r.opts.preview) {
      try {
        const ents = r.opts.preview({ x: fx, y: fy });
        this.renderer.setPreview(ents || []);
      } catch (err) {
        console.warn(err);
      }
    }
    // A rigid preview: the same objects drawn through a matrix (see Renderer.setPreview).
    if (wantsPoint && r.opts.moved) this.renderer.setPreview(r.opts.moved.entities, r.opts.moved.matrix({ x: fx, y: fy }));
    if (wantsPoint && r.opts.onMove) r.opts.onMove({ x: fx, y: fy });
    // A finger aiming the crosshair feels each new object snap point it catches.
    const snapKey = this.aim && this.snap ? `${this.snap.mode}:${this.snap.x.toFixed(6)},${this.snap.y.toFixed(6)}` : null;
    if (snapKey !== this._snapBuzzed) {
      this._snapBuzzed = snapKey;
      if (snapKey) this._haptic('snap');
    }
    this.ui.coords(fx, fy, r?.opts.base);
    this.drawOverlay();
    void force;
  }

  /** Polar, ortho, angle lock and object snap tracking. */
  _track(base, x, y) {
    const st = this.settings;
    const cam = this.camera;
    const touch = this.lastPointerType === 'touch';
    const tolPx = touch ? TOUCH_TRACK_PX : 12;
    let best = null;
    if (base) {
      const dx = x - base.x,
        dy = y - base.y;
      const len = Math.hypot(dx, dy);
      if (this.angleLock !== null) {
        const { ux, uy } = unitAt(this.angleLock);
        const t = dx * ux + dy * uy;
        this._trackLine(base, ux, uy);
        return { x: base.x + ux * t, y: base.y + uy * t };
      }
      if (st.ortho) {
        if (Math.abs(dx) >= Math.abs(dy)) return { x, y: base.y };
        return { x: base.x, y };
      }
      if (st.polar && len * cam.scale > 4) {
        const inc = ((st.polarInc || 90) * Math.PI) / 180;
        const ang = Math.atan2(dy, dx);
        const k = Math.round(ang / inc);
        const a = k * inc;
        const { ux, uy } = unitAt(a);
        const t = dx * ux + dy * uy;
        const off = Math.abs(-uy * dx + ux * dy) * cam.scale;
        // A fingertip wobbles; catch near-axis corners from farther away, but keep
        // the window proportional on short segments so deliberate diagonals stay.
        const ptol = touch ? Math.min(TOUCH_TRACK_PX, Math.max(8, len * cam.scale * 0.5)) : Math.min(12, Math.max(6, len * cam.scale * 0.5));
        if (t > 0 && off < ptol) best = { x: base.x + ux * t, y: base.y + uy * t, line: [base, ux, uy], angle: a, dist: t };
      }
    }
    // Object snap tracking: align with acquired points horizontally or vertically.
    const extOnly = this.snapOverride === 'ext';
    if ((st.otrack || extOnly) && this.acquired.length) {
      const lines = [];
      const ext = extOnly || st.osnapModes.includes('ext');
      for (const p of this.acquired) {
        if (!extOnly) lines.push({ p, ux: 1, uy: 0 }, { p, ux: 0, uy: 1 });
        // Extension: continue straight objects that end at the acquired point.
        if (ext) for (const dir of p.dirs || []) lines.push({ p, ux: dir.x, uy: dir.y, ext: true });
      }
      if (base && st.polar && !extOnly) {
        const inc = ((st.polarInc || 90) * Math.PI) / 180;
        if (Math.abs(inc - Math.PI / 2) > 1e-9) {
          for (const p of this.acquired) {
            for (let a = inc; a < Math.PI - 1e-9; a += inc) {
              if (Math.abs(a - Math.PI / 2) > 1e-9) {
                const { ux, uy } = unitAt(a);
                lines.push({ p, ux, uy });
              }
            }
          }
        }
      }
      const near = [];
      for (const l of lines) {
        const dx = x - l.p.x,
          dy = y - l.p.y;
        const off = Math.abs(-l.uy * dx + l.ux * dy) * cam.scale;
        if (off < tolPx) near.push({ ...l, off });
      }
      if (best) near.push({ p: best.line[0], ux: best.line[1], uy: best.line[2], off: 0, polar: true });
      if (near.length >= 2) {
        near.sort((a, b) => a.off - b.off);
        for (let i = 0; i < near.length; i++) {
          for (let j = i + 1; j < near.length; j++) {
            const ip = lineInt(near[i], near[j]);
            if (ip && Math.hypot(ip.x - x, ip.y - y) * cam.scale < tolPx * 1.5) {
              this._trackLine(near[i].p, near[i].ux, near[i].uy, ip);
              this._trackLine(near[j].p, near[j].ux, near[j].uy, ip);
              this.snap = { x: ip.x, y: ip.y, mode: 'int', tracked: true };
              this.trackLabel = null;
              return ip;
            }
          }
        }
      }
      if (near.length && !best) {
        const l = near.sort((a, b) => a.off - b.off)[0];
        const t = (x - l.p.x) * l.ux + (y - l.p.y) * l.uy;
        const q = { x: l.p.x + l.ux * t, y: l.p.y + l.uy * t };
        this._trackLine(l.p, l.ux, l.uy, q);
        this.trackLabel = `Tracking: ${formatLinear(Math.abs(t), this.header)}`;
        return q;
      }
    }
    if (best) {
      this._trackLine(best.line[0], best.line[1], best.line[2]);
      this.trackLabel = `Polar: ${formatLinear(best.dist, this.header)} < ${formatDirection(best.angle, this.header)}`;
      return { x: best.x, y: best.y };
    }
    this.trackLabel = null;
    return { x, y };
  }

  /**
   * Alignment magnet for the point being placed from `base`: the x of the
   * nearest existing endpoint/centre within reach locks the x, its y locks
   * the y. Locking both (or one axis plus polar tracking from the base) lands
   * the point exactly where the two lines cross, with no drift past it.
   */
  _magnet(base, x, y) {
    const cam = this.camera;
    const tolPx = this.lastPointerType === 'touch' ? MAGNET_TOUCH_PX : MAGNET_MOUSE_PX;
    // Only once the segment is underway: at the base itself the magnet would
    // pin a finger that is just starting to drag.
    if (Math.hypot(x - base.x, y - base.y) * cam.scale <= tolPx) return null;
    const tolW = tolPx / cam.scale;
    const [vx0, vy0, vx1, vy1] = cam.bounds();
    const idx = this.doc.index;
    const ids = new Set([...idx.search(x - tolW, vy0, x + tolW, vy1, true), ...idx.search(vx0, y - tolW, vx1, y + tolW, true)]);
    if (!ids.size || ids.size > 2000) return null;
    let lockX = null,
      lockY = null,
      bestX = Infinity,
      bestY = Infinity;
    const consider = (p) => {
      if (p.x === base.x && p.y === base.y) return;
      const dx = Math.abs(p.x - x) * cam.scale;
      if (dx < tolPx && dx < bestX) {
        bestX = dx;
        lockX = p.x;
      }
      const dy = Math.abs(p.y - y) * cam.scale;
      if (dy < tolPx && dy < bestY) {
        bestY = dy;
        lockY = p.y;
      }
    };
    for (const id of ids) {
      const ent = this.drawing.get(id);
      if (!ent || !this.drawing.layerVisible(ent.layer)) continue;
      if (ent.type === 'insert' || ent.type === 'text' || ent.type === 'mtext' || ent.type === 'dimension') continue;
      try {
        for (const p of endpoints(ent)) consider(p);
        if (ent.type === 'circle' || ent.type === 'arc' || ent.type === 'ellipse') for (const p of centers(ent)) consider(p);
      } catch {
        /* odd entity: no magnet points from it */
      }
    }
    if (lockX === null && lockY === null) return null;
    return { x: lockX ?? x, y: lockY ?? y, lockX, lockY };
  }

  _trackLine(p, ux, uy) {
    const cam = this.camera;
    const s = cam.toScreen(p.x, p.y);
    const L = 5000;
    this.tracks.push({ x1: s.x - ux * L, y1: s.y + uy * L, x2: s.x + ux * L, y2: s.y - uy * L });
  }

  /** Snap to one mode for the next point only. */
  setSnapOverride(mode) {
    this.snapOverride = mode;
    this.ui.log(`Snap to ${SNAP_LABELS[mode] ?? mode} for the next point`, 'muted');
    this._updateCursor(this.cursor.sx, this.cursor.sy);
  }

  /** Directions of lines and straight polyline segments ending at (x, y), pointing away from them. */
  _extensionDirs(x, y) {
    const tol = 1e-6 * Math.max(1, Math.abs(x), Math.abs(y));
    const out = [];
    const add = (ax, ay, bx, by) => {
      // (bx, by) is the end at the point; extend beyond it.
      if (Math.abs(bx - x) > tol || Math.abs(by - y) > tol) return;
      const l = Math.hypot(bx - ax, by - ay);
      if (l > tol) out.push({ x: (bx - ax) / l, y: (by - ay) / l });
    };
    for (const id of this.doc.index.search(x - tol, y - tol, x + tol, y + tol, false)) {
      const e = this.drawing.get(id);
      if (!e) continue;
      if (e.type === 'line') {
        add(e.x1, e.y1, e.x2, e.y2);
        add(e.x2, e.y2, e.x1, e.y1);
      } else if (e.type === 'polyline' && !e.closed) {
        const p = e.pts,
          n = p.length / 3;
        if (n >= 2 && !p[2]) add(p[3], p[4], p[0], p[1]);
        if (n >= 2 && !p[(n - 2) * 3 + 2]) add(p[(n - 2) * 3], p[(n - 2) * 3 + 1], p[(n - 1) * 3], p[(n - 1) * 3 + 1]);
      }
    }
    return out.slice(0, 4);
  }

  /** Hovering an object snap point for a moment acquires it for tracking. */
  _acquire(s) {
    if (!this.settings.otrack && this.snapOverride !== 'ext') return;
    const key = s ? `${s.x.toFixed(9)},${s.y.toFixed(9)}` : null;
    // One visit toggles a point once: resting on it (a hand is never quite
    // still) must not start over and toggle it back.
    if (key === this._acqKey) return;
    this._acqKey = key;
    clearTimeout(this._acqTimer);
    if (!s) return;
    this._acqTimer = setTimeout(() => {
      const i = this.acquired.findIndex((p) => p.key === key);
      if (i >= 0) this.acquired.splice(i, 1);
      else {
        this.acquired.push({ x: s.x, y: s.y, key, dirs: this._extensionDirs(s.x, s.y) });
        if (this.acquired.length > 7) this.acquired.shift();
      }
      this.drawOverlay();
    }, ACQUIRE_MS);
  }

  _idleHover(x, y, sx, sy) {
    // Grips under the cursor.
    this.hoverGrip = -1;
    if (!this.request && !this.window && this.grips?.length) {
      // A fingertip catches a grip from as far as its drawn size plus a margin.
      const size = this.settings.gripSize;
      const g = this.lastPointerType === 'touch' ? Math.max(gripSizePx(size, true) + 4, TOUCH_GRIP.hit) : size + 2;
      let best = Infinity;
      for (let i = 0; i < this.grips.length; i++) {
        const s = this.camera.toScreen(this.grips[i].x, this.grips[i].y);
        const d = Math.max(Math.abs(s.x - sx), Math.abs(s.y - sy));
        if (d <= g && d < best) {
          best = d;
          this.hoverGrip = i;
        }
      }
    }
    // Rollover highlight, throttled to the next frame. With a finger aiming the
    // crosshair the object under it highlights, so the pick shows before lifting.
    if (!this.settings.selPreview || this.window || (this.pointers.size && !this.aim)) {
      this.renderer.setHover(null);
      return;
    }
    cancelAnimationFrame(this._hoverRaf);
    this._hoverRaf = requestAnimationFrame(() => {
      const r = this.request;
      if (r && r.kind !== 'select' && r.kind !== 'entity') {
        this.renderer.setHover(null);
        return;
      }
      const hit = this.hoverGrip < 0 ? this._pick(x, y, r?.opts.filter) : null;
      this.renderer.setHover(hit ? hit.id : null);
      this.hoverId = hit ? hit.id : null;
      // Repaint the loupe with the new highlight in it.
      if (this.aim) this.drawOverlay();
    });
  }

  // Grips ---------------------------------------------------------------------

  refreshGrips() {
    this.grips = [];
    if (!this.doc) return;
    const sel = this.selection;
    if (!sel.size || sel.size > 200 || this.active) return;
    // Touch shell: several selected objects keep the drawing clean. The action bar
    // above the command line offers Move, Copy, Rotate, Scale, Delete and Properties;
    // only a single selected object shows its grips (the classic AutoCAD interface keeps them).
    if (sel.size > 1 && this.app?.isPhoneShell?.() && !this.app?.cadUi) return;
    for (const id of sel) {
      const e = this.drawing.get(id);
      if (!e || !this.drawing.layerEditable(e.layer)) continue;
      const gs = gripsOf(e);
      for (let i = 0; i < gs.length; i++) this.grips.push({ ...gs[i], id, i });
    }
  }

  _startGripEdit(index, p) {
    const g = this.grips[index];
    if (!g) return;
    this._haptic('pick');
    // Releasing after a mouse drag places the grip; a click (or a tap) waits for a second one.
    const drag = !!p && p.type !== 'touch';
    if (drag) p.gripDrag = true;
    this._gripPress = p ? { sx: p.sx0, sy: p.sy0, t: performance.now() } : null;
    this.run({ name: 'GRIPEDIT', label: 'Grip edit', noRepeat: true, run: (ed) => gripEdit(ed, g, drag) });
  }

  /** True at (sx, sy) right after the press there that began a grip edit still waiting for its point. */
  _gripDoubleClick(sx, sy) {
    const g = this._gripPress;
    if (!g || this.active?.def.name !== 'GRIPEDIT' || !this.request) return false;
    return performance.now() - g.t < DOUBLE_CLICK_MS && Math.hypot(sx - g.sx, sy - g.sy) <= DRAG_PX;
  }

  // View ----------------------------------------------------------------------

  viewChanged() {
    this._zoomFeedback();
    this.renderer.invalidate();
    this.ui.viewChanged?.();
    // An in-place text box sits on the drawing: it follows every pan/zoom.
    this.app?.textEditor?.current?.place?.();
    this._updateCursor(this.cursor.sx, this.cursor.sy);
  }

  zoomExtents() {
    const b = this._extents();
    if (!b) {
      this.camera.fit(-10, -10, 290, 200);
    } else if (b[2] - b[0] <= 0 && b[3] - b[1] <= 0) {
      // A single point has no size to fit (it would zoom in as far as the
      // view goes): centre it at the current zoom.
      const c = this.camera;
      const ins = this.ui.viewInsets?.();
      c.cx = b[0] - (ins ? (ins.left - ins.right) / (2 * c.scale) : 0);
      c.cy = b[1] + (ins ? (ins.top - ins.bottom) / (2 * c.scale) : 0);
      this._pointRef = c.scale;
    } else {
      const pad = Math.max(b[2] - b[0], b[3] - b[1]) * 0.02;
      this.fitView(b[0] - pad, b[1] - pad, b[2] + pad, b[3] + pad, 24);
    }
    // Pressing Zoom extents always confirms the fit with a "Zoom 100%" readout,
    // even when the view was already there (or a lone point kept its scale).
    this._zoomFeedback(true);
    this.viewChanged();
  }

  /**
   * Visible drawing extents [minX, minY, maxX, maxY], or null when empty. Cached
   * per drawing revision (edits and layer changes bump it): the locator and zoom
   * readout ask for it on every frame of a pinch.
   */
  _extents() {
    const doc = this.doc;
    if (!doc) return null;
    const revision = doc.drawing.revision;
    const cache = this._extCache;
    if (cache && cache.doc === doc && cache.rev === revision) return cache.box;
    const box = doc.index.extents((id) => this.drawing.layerVisible(this.drawing.get(id)?.layer));
    this._extCache = { doc, rev: revision, box };
    return box;
  }

  /** The scale `zoomExtents()` would leave for this drawing: the 100% of the zoom readout. */
  _referenceScale() {
    const cam = this.camera;
    if (!(cam.width > 0) || !(cam.height > 0)) return null;
    const ext = this._extents();
    const box = fitBoxFor(ext);
    if (!box) return this._pointRef > 0 ? this._pointRef : null;
    // An empty drawing fits the raw canvas in zoomExtents(); a drawing keeps clear of the insets.
    const ins = ext ? this.ui.viewInsets?.() : null;
    const scale = fitScaleFor(box, cam.width, cam.height, ins || null, 24);
    return scale > 0 && Number.isFinite(scale) ? scale : null;
  }

  /** Show the zoom readout whenever the scale changed since the last view update. */
  _zoomFeedback(force = false) {
    const scale = this.camera.scale;
    const last = this._lastScale;
    this._lastScale = scale;
    if (!force && (last === undefined || scale === last)) return;
    const text = formatZoomPercent(zoomPercent(scale, this._referenceScale()));
    if (text) this._showZoomHud(text);
  }

  _showZoomHud(text) {
    this._zoomHud = { text, until: performance.now() + ZOOM_HUD_MS };
    clearTimeout(this._zoomHudTimer);
    this._zoomHudTimer = 0;
    // Paint the readout now: zoom changes that never touched the pointer (rail or
    // navigation buttons, ViewCube, menu commands) do not repaint the overlay
    // through _updateCursor, so without this the pill would only show up at its fade.
    this.drawOverlay();
    this._scheduleZoomHudTick();
  }

  /** Repaint the readout when its fade starts, on a few fade steps, and when it is gone. */
  _scheduleZoomHudTick(now = performance.now()) {
    if (this._zoomHudTimer || !this._zoomHud) return;
    const left = this._zoomHud.until - now;
    if (left <= 0) {
      this._zoomHud = null;
      this.drawOverlay();
      return;
    }
    const delay = left > ZOOM_HUD_FADE_MS ? left - ZOOM_HUD_FADE_MS + 16 : Math.min(left + 16, 48);
    this._zoomHudTimer = setTimeout(() => {
      this._zoomHudTimer = 0;
      const hud = this._zoomHud;
      if (!hud) return;
      const at = performance.now();
      if (at >= hud.until) {
        this._zoomHud = null;
        this.drawOverlay();
        return;
      }
      this.drawOverlay();
      this._scheduleZoomHudTick(at);
    }, Math.max(0, delay));
  }

  _clearZoomHud() {
    clearTimeout(this._zoomHudTimer);
    this._zoomHudTimer = 0;
    this._zoomHud = null;
  }

  /** Where the "Fit drawing" marker goes right now, or null while the drawing is big on screen. */
  _locator() {
    const ins = this.ui.locatorInsets?.() ?? this.ui.viewInsets?.() ?? null;
    return locatorFor(this._extents(), this.camera, ins);
  }

  /** Fit a box into the view, clear of the docked command line, ViewCube and navigation bar (ui.viewInsets). */
  fitView(x0, y0, x1, y1, margin) {
    const c = this.camera;
    c.fit(x0, y0, x1, y1, margin);
    const ins = this.ui.viewInsets?.();
    if (!ins) return;
    const s = Math.min((c.width - ins.left - ins.right - 2 * margin) / Math.max(x1 - x0, 1e-9), (c.height - ins.top - ins.bottom - 2 * margin) / Math.max(y1 - y0, 1e-9));
    if (s > 0 && s < c.scale) c.zoomAt(c.width / 2, c.height / 2, s / c.scale);
    c.cx = (x0 + x1) / 2 - (ins.left - ins.right) / (2 * c.scale);
    c.cy = (y0 + y1) / 2 + (ins.top - ins.bottom) / (2 * c.scale);
  }

  zoomBy(factor) {
    this.camera.zoomAt(this.camera.width / 2, this.camera.height / 2, factor);
    this.viewChanged();
  }

  // Overlay -------------------------------------------------------------------

  /** Repaint the overlay on the next frame, or now (after a resize cleared it). */
  drawOverlay(now = false) {
    if (now) {
      cancelAnimationFrame(this._overlayRaf);
      this._overlayRaf = 0;
      this._paintOverlay();
      return;
    }
    if (this._overlayRaf) return;
    this._overlayRaf = requestAnimationFrame((stamp) => {
      this._overlayRaf = 0;
      this._paintOverlay(stamp);
    });
  }

  _paintOverlay(stamp) {
    if (!this.doc) return;
    const cam = this.camera;
    const c = this.cursor;
    const r = this.request;
    const st = this.settings;
    const wantsPoint = r && (r.kind === 'point' || r.kind === 'distance' || r.kind === 'angle');
    const fs = cam.toScreen(c.fx, c.fy);
    const touch = this.lastPointerType === 'touch';
    const cursorPos = c.inside || touch ? (wantsPoint ? { sx: fs.x, sy: fs.y } : { sx: c.sx, sy: c.sy }) : null;
    // When zooming far out leaves the drawing tinier on screen than a fingertip,
    // a marker frames where it is and offers a one-tap "Fit drawing" pill.
    const loc = this._locator();
    if (loc) loc.hover = !touch && c.inside && inLocator(loc, c.sx, c.sy);
    const state = {
      cursor: loc?.hover ? null : cursorPos,
      cursorStyle: wantsPoint ? 'both' : r && (r.kind === 'select' || r.kind === 'entity') ? 'pick' : 'both',
      crossSize: wantsPoint ? 40 : 18,
      pickbox: touch ? Math.max(10, st.pickbox) : st.pickbox,
      snap: null,
      tracks: this.tracks,
      trackPoints: this.acquired.map((p) => {
        const s = cam.toScreen(p.x, p.y);
        return { sx: s.x, sy: s.y };
      }),
      window: this.window ? { ...this.window, crossing: this.window.x2 < this.window.x1 } : null,
      grips: [],
      gripSize: gripSizePx(st.gripSize, touch),
      rubber: [],
      textFrames: [],
      readouts: [],
      ucs: st.showUcs === false ? null : { sx: 28, sy: cam.height - 28 - (this.ui.ucsLift?.() ?? 0) },
    };
    if (this.snap) {
      const s = cam.toScreen(this.snap.x, this.snap.y);
      const label = this.snap.tracked ? 'Intersection' : SNAP_LABELS[this.snap.mode];
      state.snap = { sx: s.x, sy: s.y, mode: this.snap.mode, label };
    }
    if (!this.active && this.grips) {
      // Grips closer than 2 px look the same: draw one, so a selected polyline
      // with 100k vertices does not paint 200k squares on every move.
      const seen = new Set();
      for (let i = 0; i < this.grips.length; i++) {
        const g = this.grips[i];
        const s = cam.toScreen(g.x, g.y);
        if (s.x < -10 || s.y < -10 || s.x > cam.width + 10 || s.y > cam.height + 10) continue;
        const key = Math.round(s.x / 2) * 8192 + Math.round(s.y / 2);
        if (seen.has(key) && i !== this.hoverGrip) continue;
        seen.add(key);
        state.grips.push({ sx: s.x, sy: s.y, state: i === this.hoverGrip ? 'hover' : 'cold' });
      }
    }
    if (this.hotGrip) {
      const s = cam.toScreen(this.hotGrip.x, this.hotGrip.y);
      state.grips.push({ sx: s.x, sy: s.y, state: 'hot' });
    }
    // Selected text shows its frame, so there is a visible box to grab, not just thin glyphs.
    if (this.selection?.size) {
      for (const id of this.selection) {
        const ent = this.drawing.get(id);
        if (!ent || (ent.type !== 'text' && ent.type !== 'mtext')) continue;
        const b = textBounds(ent, this.drawing.textStyles.get(ent.style));
        const c = [
          [b[0], b[1]],
          [b[2], b[1]],
          [b[2], b[3]],
          [b[0], b[3]],
        ].map(([x, y]) => cam.toScreen(x, y));
        for (let i = 0; i < 4; i++) {
          const p = c[i],
            q = c[(i + 1) % 4];
          state.textFrames.push({ x1: p.x, y1: p.y, x2: q.x, y2: q.y });
        }
      }
    }
    // A quiet measure (text height/rotation) shows only the cursor: no rubber
    // line, no distance/angle chips and none of the long tracking lines.
    const quiet = wantsPoint && r.opts.noReadout;
    if (quiet) {
      state.tracks = [];
      state.trackPoints = [];
    }
    if (wantsPoint && r.opts.base && r.opts.rubber !== false) {
      const b = cam.toScreen(r.opts.base.x, r.opts.base.y);
      state.rubber.push({ x1: b.x, y1: b.y, x2: fs.x, y2: fs.y });
      if (st.dyn && c.inside && !r.opts.noReadout) {
        const d = Math.hypot(c.fx - r.opts.base.x, c.fy - r.opts.base.y);
        const a = Math.atan2(c.fy - r.opts.base.y, c.fx - r.opts.base.x);
        if (d * cam.scale > 20) {
          // A scale factor reads as a plain number, not a length (relative to the touch landing point when there is one).
          const shown = r.opts.factor ? this._factorWithAnchor(r.opts.base, { x: c.fx, y: c.fy }, r._touchAnchor) : d;
          const text = r.opts.factor ? String(+shown.toPrecision(4)) : formatLinear(d, this.header);
          // With a finger aiming, the angle readout moves clear of the loupe.
          const ao = this.aim ? TOUCH_AIM.radius + 12 : 18;
          state.readouts.push({ sx: (b.x + fs.x) / 2, sy: (b.y + fs.y) / 2 - 14, text });
          state.readouts.push({ sx: fs.x + ao, sy: fs.y - ao, text: formatDirection(a, this.header), align: 'left' });
        }
      }
    }
    if (st.dyn && c.inside && r && !touch) {
      const lines = [];
      const typed = this.ui.input();
      lines.push(typed ? `${r.prompt}: ${typed}` : r.prompt);
      if (r.opts.boxDims && wantsPoint && r.opts.base) {
        // Live box size (AutoCAD's dynamic width × height at the cursor).
        lines.push(`${formatLinear(Math.abs(c.fx - r.opts.base.x), this.header)} × ${formatLinear(Math.abs(c.fy - r.opts.base.y), this.header)}`);
      } else if (this.trackLabel && wantsPoint && !r.opts.noReadout) lines.push(this.trackLabel);
      else if (wantsPoint && !r.opts.base && !r.opts.noReadout) lines.push(`${formatLinear(c.fx, this.header)}, ${formatLinear(c.fy, this.header)}`);
      state.tooltip = { sx: fs.x + 22, sy: fs.y + 30, lines };
    } else if (st.dyn && c.inside && !r && this.ui.input() && !touch) {
      state.tooltip = { sx: c.sx + 22, sy: c.sy + 30, lines: [this.ui.input()] };
    }
    if (this.aim) {
      // Touch precision crosshair: offset from the finger, with a magnified
      // loupe of the drawing under it. Draw the GL frame now so the loupe can
      // copy the live canvas, preview and hover highlight included.
      const pos = cursorPos || { sx: this.aim.sx, sy: this.aim.sy };
      state.loupe = {
        sx: pos.sx,
        sy: pos.sy,
        finger: { sx: this.aim.finger.sx, sy: this.aim.finger.sy },
        radius: TOUCH_AIM.radius,
        zoom: TOUCH_AIM.zoom,
        source: this.renderer?.canvas ?? null,
        cursorStyle: state.cursorStyle,
        pickbox: state.pickbox,
        snap: state.snap,
        window: state.window,
        rubber: state.rubber,
        label: state.snap?.label ?? null,
      };
      this.renderer.refresh?.(stamp);
    }
    if (loc) state.locator = loc;
    const now = typeof stamp === 'number' ? stamp : performance.now();
    const hud = this._zoomHud;
    if (hud && now < hud.until) {
      const ins = this.ui.viewInsets?.();
      state.zoomHud = {
        text: `Zoom ${hud.text}`,
        sx: ins ? (ins.left + cam.width - ins.right) / 2 : cam.width / 2,
        sy: (ins ? ins.top : 0) + 26,
        alpha: Math.min(1, (hud.until - now) / ZOOM_HUD_FADE_MS),
      };
    }
    // A pointer cursor over the locator replaces the drawn crosshair, which stays hidden.
    this.el.style.cursor = loc?.hover ? 'pointer' : '';
    this.overlay.draw(state);
  }

  // Context menu ----------------------------------------------------------------

  _contextMenu(x, y) {
    const r = this.request;
    const items = [];
    if (r) {
      // While text is typed in place the text box holds the value: Enter
      // finishes it as its Done button does (when the box offers that).
      const enter = () => {
        const box = this.request?.kind === 'text' ? this.app?.textEditor?.current : null;
        if (typeof box?.finish === 'function') box.finish();
        else this.submit('');
      };
      items.push({ label: 'Enter', shortcut: 'Enter', action: enter });
      items.push({ label: 'Cancel', shortcut: 'Esc', action: () => this.cancel() });
      if (r.options.length) {
        items.push({ separator: true });
        for (const o of r.options) items.push({ label: o.label, action: () => this._resolve({ option: o.value ?? o.key }) });
      }
      items.push({ separator: true });
      if (r.kind === 'point' || r.kind === 'distance' || r.kind === 'angle') {
        items.push({
          label: 'Snap overrides',
          icon: 'osnap',
          submenu: Object.entries(SNAP_LABELS).map(([mode, label]) => ({ label, icon: `snap-${mode}`, action: () => this.setSnapOverride(mode) })),
        });
      }
      items.push({ label: 'Zoom extents', icon: 'zoom-extents', action: () => this.zoomExtents() });
    } else {
      this.ui.contextMenu(x, y, null);
      return;
    }
    this.ui.contextMenu(x, y, items);
  }
}

/** One mouse wheel step in Chrome and Firefox on macOS, in px (see _wheel). */
const MAC_WHEEL_STEP = 4.000244140625;

/** Typed snap override keywords. */
const SNAP_KEYWORDS = { END: 'end', MID: 'mid', CEN: 'cen', GCE: 'gcen', NOD: 'node', QUA: 'quad', INT: 'int', EXT: 'ext', INS: 'ins', PER: 'per', TAN: 'tan', NEA: 'nea' };

const SNAP_LABELS = {
  end: 'Endpoint',
  mid: 'Midpoint',
  cen: 'Center',
  gcen: 'Geometric center',
  node: 'Node',
  quad: 'Quadrant',
  int: 'Intersection',
  ext: 'Extension',
  ins: 'Insertion',
  per: 'Perpendicular',
  tan: 'Tangent',
  nea: 'Nearest',
};

function mid(pts) {
  return { sx: (pts[0].sx + pts[1].sx) / 2, sy: (pts[0].sy + pts[1].sy) / 2 };
}

function dist(pts) {
  return Math.hypot(pts[0].sx - pts[1].sx, pts[0].sy - pts[1].sy);
}

function lineInt(a, b) {
  const den = a.ux * b.uy - a.uy * b.ux;
  if (Math.abs(den) < 1e-9) return null;
  const t = ((b.p.x - a.p.x) * b.uy - (b.p.y - a.p.y) * b.ux) / den;
  return { x: a.p.x + a.ux * t, y: a.p.y + a.uy * t };
}

/**
 * Grip editing: stretch the hot grip, or press Space/Enter to cycle through
 * move, rotate, scale and mirror for the whole selection.
 */
async function gripEdit(ed, grip, fromPointer) {
  const modes = ['stretch', 'move', 'rotate', 'scale', 'mirror'];
  let mode = 0;
  let base = { x: grip.x, y: grip.y };
  let copy = false;
  // Objects on layers locked since they were selected stay put.
  const ids = ed.inDrawOrder([...ed.selection].filter((id) => ed._editable(id)));
  ed.hotGrip = grip;
  const options = [
    { key: 'B', label: 'Base point', value: 'base' },
    { key: 'C', label: 'Copy', value: 'copy' },
    { key: 'X', label: 'Exit', value: 'exit' },
  ];
  try {
    for (;;) {
      const m = modes[mode];
      const label = { stretch: 'Stretch to point', move: 'Move to point', rotate: 'Rotation angle', scale: 'Scale factor', mirror: 'Second point of mirror line' }[m];
      const matrixFor = (p) => gripMatrix(m, base, p);
      if (m === 'stretch') {
        const hot = coincidentGrips(ed, ids, grip);
        // The grip moves by base -> point (base is the grip unless Base point moved it).
        const stretched = (p) => {
          const x = grip.x + p.x - base.x,
            y = grip.y + p.y - base.y;
          return hot.map((h) => [h.id, h.idx.reduce((e, i) => applyGrip(e, i, x, y), h.ent)]);
        };
        ed.renderer.setHidden(new Set(hot.map((h) => h.id)));
        ed.renderer.setDragMatrix(null);
        const r = await ed.getPoint(`${label} (Space for next mode)`, {
          base,
          options,
          drag: fromPointer,
          preview: (p) => stretched(p).map(([, e]) => e),
        });
        fromPointer = false;
        if (r === null) {
          mode = (mode + 1) % modes.length;
          continue;
        }
        if (r.option === 'exit') return;
        if (r.option === 'base') {
          const b = await ed.getPoint('Base point');
          if (b && !b.option) base = b;
          continue;
        }
        if (r.option === 'copy') {
          copy = true;
          continue;
        }
        ed.commit('Stretch', () => {
          for (const [id, next] of stretched(r)) {
            if (copy) ed.drawing.add({ ...next, id: undefined });
            else ed.drawing.replace(id, next);
          }
        });
        if (!copy) return;
        continue;
      }
      ed.renderer.setHidden(new Set());
      // Touch previews measure scale/rotation from where the finger landed,
      // matching the values getDistance/getAngle settle on when the point lands.
      const previewFor = (p) => {
        if (m === 'rotate') {
          const a = ed.angleFromPoint(base, p);
          return matrixFor({ x: base.x + Math.cos(a), y: base.y + Math.sin(a) });
        }
        if (m === 'scale') return matrixFor({ x: base.x + ed.factorFromPoint(base, p), y: base.y });
        return matrixFor(p);
      };
      const ask = { base, options, onMove: (p) => ed.renderer.setDragMatrix(previewFor(p)) };
      const prompt = `${label} (Space for next mode)`;
      let r;
      if (m === 'rotate') {
        r = await ed.getAngle(prompt, { ...ask, touchRelativeAngle: true });
        if (typeof r === 'number') r = { x: base.x + Math.cos(r), y: base.y + Math.sin(r) };
      } else if (m === 'scale') {
        r = await ed.getDistance(prompt, { ...ask, factor: true });
        if (typeof r === 'number' && !(r > 0)) {
          ed.ui.log('The scale factor must be greater than zero.', 'error');
          continue;
        }
        if (typeof r === 'number') r = { x: base.x + r, y: base.y };
      } else r = await ed.getPoint(prompt, ask);
      if (r === null) {
        mode = (mode + 1) % modes.length;
        continue;
      }
      if (r.option === 'exit') return;
      if (r.option === 'base') {
        const b = await ed.getPoint('Base point');
        if (b && !b.option) base = b;
        continue;
      }
      if (r.option === 'copy') {
        copy = true;
        continue;
      }
      const mtx = matrixFor(r);
      ed.commit(m[0].toUpperCase() + m.slice(1), () => {
        for (const id of ids) {
          const e = ed.drawing.get(id);
          if (!e) continue;
          const t = transformEntity(e, mtx);
          if (copy) ed.drawing.add({ ...t, id: undefined });
          else ed.drawing.replace(id, t);
        }
      });
      if (!copy) return;
    }
  } finally {
    ed.hotGrip = null;
    ed.renderer.setDragMatrix(null);
    ed.renderer.setHidden(new Set());
  }
}

/** Objects whose grips are a list of vertices. */
const VERTEX_GRIPS = new Set(['polyline', 'spline', 'leader', 'hatch']);

/**
 * Grips of the selection that sit on the picked grip, so a shared corner
 * stretches every object meeting there. Returns [{ id, ent, idx: [grip indices] }].
 */
function coincidentGrips(ed, ids, grip) {
  const tol = 1e-9 * Math.max(1, Math.abs(grip.x), Math.abs(grip.y));
  const out = [{ id: grip.id, ent: ed.drawing.get(grip.id), idx: [grip.i] }];
  for (const id of ids) {
    const ent = ed.drawing.get(id);
    if (!ent || !ed.drawing.layerEditable(ent.layer)) continue;
    const idx = [];
    const grips = gripsOf(ent);
    // Within the picked object only repeated vertices move together (a
    // polyline closed by repeating its first vertex), never a midpoint or
    // center grip that happens to sit there (as on a zero-length line).
    const own = id === grip.id && VERTEX_GRIPS.has(ent.type) && !grips[grip.i]?.kind;
    grips.forEach((g, i) => {
      if (id === grip.id && (i === grip.i || !own || g.kind)) return;
      if (Math.abs(g.x - grip.x) <= tol && Math.abs(g.y - grip.y) <= tol) idx.push(i);
    });
    if (!idx.length) continue;
    if (id === grip.id) out[0].idx.push(...idx);
    else out.push({ id, ent, idx });
  }
  return out;
}

function gripMatrix(mode, base, p) {
  const dx = p.x - base.x,
    dy = p.y - base.y;
  switch (mode) {
    case 'move':
      return [1, 0, 0, 1, dx, dy];
    case 'rotate': {
      const a = Math.atan2(dy, dx);
      const c = Math.cos(a),
        s = Math.sin(a);
      return [c, s, -s, c, base.x - c * base.x + s * base.y, base.y - s * base.x - c * base.y];
    }
    case 'scale': {
      const k = Math.max(1e-6, Math.hypot(dx, dy));
      return [k, 0, 0, k, base.x - k * base.x, base.y - k * base.y];
    }
    case 'mirror': {
      const l = Math.hypot(dx, dy);
      if (l < 1e-12) return [1, 0, 0, 1, 0, 0];
      const ux = dx / l,
        uy = dy / l;
      const a = 2 * ux * ux - 1,
        b = 2 * ux * uy,
        d = 2 * uy * uy - 1;
      return [a, b, b, d, base.x - a * base.x - b * base.y, base.y - b * base.x - d * base.y];
    }
  }
  return [1, 0, 0, 1, 0, 0];
}

export { gripMatrix };
