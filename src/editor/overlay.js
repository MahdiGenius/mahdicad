/**
 * 2D canvas layer over the WebGL view for interaction feedback: cursor,
 * snap markers, tracking lines, selection windows, grips, the coordinate
 * system icon and dimension readouts. Redrawn only when the editor asks.
 */
export class Overlay {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.dpr = 1;
    this.colors = {};
    this.readColors();
  }

  readColors() {
    const cs = getComputedStyle(document.documentElement);
    const v = (n, f) => cs.getPropertyValue(n).trim() || f;
    // color-scheme follows the chosen theme; the media query only knows the system one.
    const scheme = cs.colorScheme;
    const dark = scheme ? scheme.includes('dark') : matchMedia('(prefers-color-scheme: dark)').matches;
    this.colors = {
      cursor: dark ? '#f2f4f6' : '#1f1f1f',
      accent: v('--accent', '#3f9ee0'),
      snap: dark ? '#4fd06f' : '#0f8a3b',
      track: dark ? 'rgba(79, 208, 111, 0.8)' : 'rgba(15, 138, 59, 0.85)',
      grip: v('--accent', '#3f9ee0'),
      gripHover: '#e05ad8',
      gripHot: '#ef4444',
      windowFill: dark ? 'rgba(63, 158, 224, 0.16)' : 'rgba(31, 119, 201, 0.10)',
      windowStroke: v('--accent', '#3f9ee0'),
      crossFill: dark ? 'rgba(79, 208, 111, 0.12)' : 'rgba(15, 138, 59, 0.10)',
      crossStroke: dark ? '#4fd06f' : '#0f8a3b',
      tipBg: dark ? 'rgba(40, 44, 50, 0.96)' : 'rgba(255, 255, 255, 0.97)',
      tipFg: dark ? '#e8e8e8' : '#1e1e1e',
      tipBorder: dark ? '#5c5c5c' : '#b8b8b8',
      // The coordinate icon is drawn in one light colour, as in AutoCAD.
      axisX: dark ? '#dfe3e8' : '#2b3038',
      axisY: dark ? '#dfe3e8' : '#2b3038',
      rubber: dark ? 'rgba(242, 244, 246, 0.55)' : 'rgba(32, 38, 47, 0.55)',
      canvasBg: v('--bg-canvas', dark ? '#212830' : '#ffffff'),
      // Drawing locator ("Fit drawing") when zoomed far out; the zoom readout reuses the tooltip chip.
      locatorBg: v('--bg-elev', dark ? '#2b3038' : '#ffffff'),
      locatorFg: v('--fg', dark ? '#f2f4f6' : '#1e1e1e'),
      locatorAccent: v('--accent', '#3f9ee0'),
      locatorHotBg: v('--accent-strong', '#2b7fc4'),
      locatorHotFg: v('--accent-fg', '#ffffff'),
    };
  }

  resize(w, h, dpr) {
    this.dpr = dpr;
    this.canvas.width = Math.max(1, Math.round(w * dpr));
    this.canvas.height = Math.max(1, Math.round(h * dpr));
    this.w = w;
    this.h = h;
  }

  /**
   * state = {
   *   cursor: {sx, sy} | null, cursorStyle: 'cross' | 'pick' | 'none', crossSize, pickbox,
   *   snap: {sx, sy, mode, label} | null,
   *   tracks: [{x1, y1, x2, y2}], trackPoints: [{sx, sy}],
   *   window: {x1, y1, x2, y2, crossing} | null,
   *   grips: [{sx, sy, state}], gripSize,
   *   rubber: [{x1, y1, x2, y2}],
   *   readouts: [{sx, sy, text}],
   *   ucs: {sx, sy, angle} | null,
   *   tooltip: { sx, sy, lines } | null,
   *   loupe: { sx, sy, finger: {sx, sy}, radius, zoom, source, cursorStyle, pickbox,
   *            snap, window, rubber, label } | null,
   *   locator: { box: {x, y, w, h}, pill: {x, y, w, h}, hit: {x, y, w, h}, arrow, label, hover } | null,
   *   zoomHud: { text, sx, sy, alpha } | null
   * }
   */
  draw(s) {
    const c = this.ctx,
      d = this.dpr,
      col = this.colors;
    c.setTransform(d, 0, 0, d, 0, 0);
    c.clearRect(0, 0, this.w, this.h);
    c.lineCap = 'butt';
    c.lineJoin = 'miter';

    if (s.ucs) this._ucs(s.ucs);

    if (s.window) {
      const { x1, y1, x2, y2, crossing } = s.window;
      const x = Math.min(x1, x2),
        y = Math.min(y1, y2),
        w = Math.abs(x2 - x1),
        h = Math.abs(y2 - y1);
      c.fillStyle = crossing ? col.crossFill : col.windowFill;
      c.fillRect(x, y, w, h);
      c.strokeStyle = crossing ? col.crossStroke : col.windowStroke;
      c.lineWidth = 1;
      c.setLineDash(crossing ? [5, 4] : []);
      c.strokeRect(Math.round(x) + 0.5, Math.round(y) + 0.5, Math.round(w), Math.round(h));
      c.setLineDash([]);
    }

    if (s.rubber && s.rubber.length) {
      c.strokeStyle = col.rubber;
      c.lineWidth = 1;
      c.setLineDash([6, 4]);
      c.beginPath();
      for (const r of s.rubber) {
        c.moveTo(r.x1, r.y1);
        c.lineTo(r.x2, r.y2);
      }
      c.stroke();
      c.setLineDash([]);
    }

    if (s.textFrames && s.textFrames.length) {
      c.strokeStyle = col.windowStroke;
      c.lineWidth = 1.5;
      c.setLineDash([]);
      c.beginPath();
      for (const r of s.textFrames) {
        c.moveTo(r.x1, r.y1);
        c.lineTo(r.x2, r.y2);
      }
      c.stroke();
    }

    if (s.tracks && s.tracks.length) {
      c.strokeStyle = col.track;
      c.lineWidth = 1;
      c.setLineDash([2, 4]);
      c.beginPath();
      for (const t of s.tracks) {
        c.moveTo(t.x1, t.y1);
        c.lineTo(t.x2, t.y2);
      }
      c.stroke();
      c.setLineDash([]);
    }
    if (s.trackPoints) {
      c.strokeStyle = col.snap;
      c.lineWidth = 1.2;
      for (const p of s.trackPoints) {
        c.beginPath();
        c.moveTo(p.sx - 4, p.sy);
        c.lineTo(p.sx + 4, p.sy);
        c.moveTo(p.sx, p.sy - 4);
        c.lineTo(p.sx, p.sy + 4);
        c.stroke();
      }
    }

    if (s.grips && s.grips.length) {
      const g = s.gripSize || 5;
      for (const p of s.grips) {
        c.fillStyle = p.state === 'hot' ? col.gripHot : p.state === 'hover' ? col.gripHover : col.grip;
        const x = Math.round(p.sx - g) + 0.5,
          y = Math.round(p.sy - g) + 0.5;
        c.fillRect(x, y, g * 2, g * 2);
        c.strokeStyle = 'rgba(0,0,0,0.45)';
        c.lineWidth = 1;
        c.strokeRect(x, y, g * 2, g * 2);
      }
    }

    if (s.readouts) {
      c.font = '11px system-ui, sans-serif';
      c.textBaseline = 'middle';
      for (const r of s.readouts) this._label(r.sx, r.sy, r.text, r.align || 'center');
    }

    if (s.snap && !s.loupe) this._snapMarker(s.snap);

    if (s.cursor && s.cursorStyle !== 'none') this._cursor(s);

    if (s.loupe) this._loupe(s.loupe);

    if (s.locator) this._locator(s.locator);

    if (s.tooltip) this._tooltip(s.tooltip);

    if (s.zoomHud) this._zoomHud(s.zoomHud);
  }

  /**
   * Drawing locator: shown when zooming out has shrunk the drawing below a
   * fingertip. A dashed frame marks the spot, a chevron points toward it when
   * it lies off-screen, and a "Fit drawing" pill below it zooms back to extents
   * (highlighted while hovered, when the pointer cursor replaces the crosshair).
   */
  _locator(loc) {
    const c = this.ctx,
      col = this.colors;
    const b = loc.box,
      p = loc.pill,
      hot = !!loc.hover;
    const shape = (x, y, w, h, r) => {
      c.beginPath();
      if (c.roundRect) c.roundRect(x, y, w, h, r);
      else c.rect(x, y, w, h);
    };
    c.save();
    // Frame round the tiny drawing: a dark halo under the accent makes it readable on any line.
    c.lineWidth = 4;
    c.strokeStyle = 'rgba(0, 0, 0, 0.28)';
    shape(b.x + 0.5, b.y + 0.5, b.w - 1, b.h - 1, 5);
    c.stroke();
    c.lineWidth = 1.6;
    c.strokeStyle = col.locatorAccent;
    c.setLineDash(hot ? [] : [4, 3]);
    shape(b.x + 0.5, b.y + 0.5, b.w - 1, b.h - 1, 5);
    c.stroke();
    c.setLineDash([]);

    // Pill: solid accent while hovered, chip-like otherwise.
    c.fillStyle = hot ? col.locatorHotBg : col.locatorBg;
    c.strokeStyle = hot ? col.locatorHotBg : col.locatorAccent;
    c.lineWidth = 1;
    shape(p.x + 0.5, p.y + 0.5, p.w - 1, p.h - 1, Math.min(15, (p.h - 1) / 2));
    c.fill();
    c.stroke();
    c.fillStyle = hot ? col.locatorHotFg : col.locatorFg;
    c.font = '600 12px "Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, Roboto, sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(loc.label || 'Fit drawing', p.x + p.w / 2, p.y + p.h / 2 + 0.5);

    // Chevron on the side facing the real spot when the frame had to be clamped into view.
    if (loc.arrow) {
      const cx = b.x + b.w / 2;
      const cy = b.y + b.h / 2;
      const gap = 4,
        len = 6,
        half = 5;
      let pts;
      if (loc.arrow === 'left') pts = [[b.x - gap - len, cy], [b.x - gap, cy - half], [b.x - gap, cy + half]];
      else if (loc.arrow === 'right') pts = [[b.x + b.w + gap + len, cy], [b.x + b.w + gap, cy - half], [b.x + b.w + gap, cy + half]];
      else if (loc.arrow === 'top') pts = [[cx, b.y - gap - len], [cx - half, b.y - gap], [cx + half, b.y - gap]];
      else pts = [[cx, p.y + p.h + gap + len], [cx - half, p.y + p.h + gap], [cx + half, p.y + p.h + gap]];
      c.fillStyle = col.locatorAccent;
      c.beginPath();
      c.moveTo(pts[0][0], pts[0][1]);
      c.lineTo(pts[1][0], pts[1][1]);
      c.lineTo(pts[2][0], pts[2][1]);
      c.closePath();
      c.fill();
    }
    c.restore();
  }

  /** Transient zoom readout ("Zoom 42.1%") as a pill at the top of the visible drawing strip. */
  _zoomHud(hud) {
    const c = this.ctx,
      col = this.colors;
    const text = hud.text || '';
    if (!text) return;
    c.save();
    c.font = '600 12px "Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, Roboto, sans-serif';
    const w = Math.ceil(c.measureText(text).width) + 22;
    const h = 26;
    const x = Math.round(Math.max(4, Math.min(this.w - w - 4, hud.sx - w / 2))) + 0.5;
    const y = Math.round(Math.max(4, Math.min(this.h - h - 4, hud.sy - h / 2))) + 0.5;
    c.globalAlpha = Math.max(0, Math.min(1, hud.alpha ?? 1));
    c.fillStyle = col.tipBg;
    c.strokeStyle = col.tipBorder;
    c.lineWidth = 1;
    c.beginPath();
    if (c.roundRect) c.roundRect(x, y, w, h, 13);
    else c.rect(x, y, w, h);
    c.fill();
    c.stroke();
    c.fillStyle = col.tipFg;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(text, x + w / 2, y + h / 2 + 0.5);
    c.restore();
  }

  /**
   * Touch precision loupe: a circle magnifying the drawing around the crosshair.
   * It slides inward at the canvas edges, while still magnifying the crosshair
   * point, and keeps a dashed leader to the fingertip that drives it.
   */
  _loupe(lp) {
    const c = this.ctx,
      col = this.colors;
    const R = lp.radius ?? 36,
      z = lp.zoom ?? 2;
    const sx = lp.sx,
      sy = lp.sy;
    const pad = 6;
    const lx = Math.max(R + pad, Math.min(Math.max(R + pad, this.w - R - pad), sx));
    const ly = Math.max(R + pad, Math.min(Math.max(R + pad, this.h - R - pad), sy));
    const finger = lp.finger;
    c.save();
    if (finger) {
      // Leader from the fingertip to the lens and a ring around where it touched.
      const dx = finger.sx - lx,
        dy = finger.sy - ly;
      const d = Math.hypot(dx, dy) || 1;
      const ex = lx + (dx / d) * (R + 3),
        ey = ly + (dy / d) * (R + 3);
      c.strokeStyle = col.rubber;
      c.lineWidth = 1;
      c.setLineDash([4, 3]);
      c.beginPath();
      c.moveTo(ex, ey);
      c.lineTo(finger.sx, finger.sy);
      c.stroke();
      c.setLineDash([]);
      c.strokeStyle = col.accent;
      c.lineWidth = 1.5;
      c.beginPath();
      c.arc(finger.sx, finger.sy, 12, 0, Math.PI * 2);
      c.stroke();
    }
    // Magnified content, clipped to the lens.
    c.save();
    c.beginPath();
    c.arc(lx, ly, R, 0, Math.PI * 2);
    c.clip();
    c.fillStyle = col.canvasBg;
    c.fillRect(lx - R, ly - R, R * 2, R * 2);
    const src = lp.source;
    if (src && src.width > 0 && src.height > 0 && this.w > 0 && this.h > 0) {
      const kx = src.width / this.w,
        ky = src.height / this.h;
      const half = R / z;
      try {
        c.imageSmoothingEnabled = z <= 2;
        c.drawImage(src, (sx - half) * kx, (sy - half) * ky, half * 2 * kx, half * 2 * ky, lx - R, ly - R, R * 2, R * 2);
      } catch {
        /* context lost: keep the plain lens */
      }
    }
    // Rubber band and selection window live on this layer, so magnify them too.
    if (lp.rubber && lp.rubber.length) {
      c.strokeStyle = col.rubber;
      c.lineWidth = 1;
      c.setLineDash([6, 4]);
      c.beginPath();
      for (const r of lp.rubber) {
        c.moveTo(lx + (r.x1 - sx) * z, ly + (r.y1 - sy) * z);
        c.lineTo(lx + (r.x2 - sx) * z, ly + (r.y2 - sy) * z);
      }
      c.stroke();
      c.setLineDash([]);
    }
    if (lp.window) {
      const { x1, y1, x2, y2, crossing } = lp.window;
      const ax = lx + (x1 - sx) * z,
        ay = ly + (y1 - sy) * z,
        bx = lx + (x2 - sx) * z,
        by = ly + (y2 - sy) * z;
      const wx = Math.min(ax, bx),
        wy = Math.min(ay, by),
        ww = Math.abs(bx - ax),
        wh = Math.abs(by - ay);
      c.fillStyle = crossing ? col.crossFill : col.windowFill;
      c.fillRect(wx, wy, ww, wh);
      c.strokeStyle = crossing ? col.crossStroke : col.windowStroke;
      c.lineWidth = 1.5;
      c.setLineDash(crossing ? [5, 4] : []);
      c.strokeRect(Math.round(wx) + 0.5, Math.round(wy) + 0.5, Math.round(ww), Math.round(wh));
      c.setLineDash([]);
    }
    if (lp.snap) {
      // The snap marker at the magnified point (normally the lens centre).
      this._snapMarker({ ...lp.snap, sx: lx + (lp.snap.sx - sx) * z, sy: ly + (lp.snap.sy - sy) * z, label: null });
    }
    // Crosshair (or pick box) at the magnified cursor point.
    const pb = Math.max(6, (lp.pickbox ?? 5) * 1.4);
    const arm = 26;
    c.strokeStyle = col.cursor;
    c.lineWidth = 1.25;
    c.beginPath();
    if (lp.cursorStyle === 'cross' || lp.cursorStyle === 'both') {
      c.moveTo(lx - arm, ly);
      c.lineTo(lx - pb, ly);
      c.moveTo(lx + pb, ly);
      c.lineTo(lx + arm, ly);
      c.moveTo(lx, ly - arm);
      c.lineTo(lx, ly - pb);
      c.moveTo(lx, ly + pb);
      c.lineTo(lx, ly + arm);
      c.stroke();
    }
    if (lp.cursorStyle === 'pick' || lp.cursorStyle === 'both') {
      c.strokeRect(Math.round(lx - pb) + 0.5, Math.round(ly - pb) + 0.5, pb * 2, pb * 2);
    }
    c.restore();
    // Lens rim: a dark halo for any background and an accent ring.
    c.strokeStyle = 'rgba(0, 0, 0, 0.35)';
    c.lineWidth = 5;
    c.beginPath();
    c.arc(lx, ly, R, 0, Math.PI * 2);
    c.stroke();
    c.strokeStyle = col.accent;
    c.lineWidth = 2;
    c.beginPath();
    c.arc(lx, ly, R, 0, Math.PI * 2);
    c.stroke();
    if (lp.label) {
      c.font = '11px system-ui, sans-serif';
      c.textBaseline = 'middle';
      // The chip goes on the side away from the finger so the hand never hides
      // it, and flips to the other side when the lens is against a canvas edge.
      const gap = R + 15;
      let ty = finger && finger.sy < ly ? ly + gap : ly - gap;
      if (ty < 16) ty = ly + gap;
      if (ty > this.h - 16) ty = ly - gap;
      this._label(lx, ty, lp.label, 'center');
    }
    c.restore();
  }

  _cursor(s) {
    const c = this.ctx,
      col = this.colors;
    const x = Math.round(s.cursor.sx) + 0.5,
      y = Math.round(s.cursor.sy) + 0.5;
    c.strokeStyle = col.cursor;
    c.lineWidth = 1;
    const pb = Math.max(7, s.pickbox ?? 4);
    if (s.cursorStyle === 'cross' || s.cursorStyle === 'both') {
      const size = s.crossSize ?? 40;
      c.beginPath();
      c.moveTo(x - size, y);
      c.lineTo(x - pb, y);
      c.moveTo(x + pb, y);
      c.lineTo(x + size, y);
      c.moveTo(x, y - size);
      c.lineTo(x, y - pb);
      c.moveTo(x, y + pb);
      c.lineTo(x, y + size);
      c.stroke();
    }
    // The aperture box is always drawn with the crosshair: it is the target the
    // next pick lands in, and bare crosshair lines made aiming point placement vague.
    if (s.cursorStyle === 'cross' || s.cursorStyle === 'pick' || s.cursorStyle === 'both') {
      c.strokeRect(x - pb, y - pb, pb * 2, pb * 2);
    }
  }

  _snapMarker(sn) {
    const c = this.ctx,
      col = this.colors;
    const x = sn.sx,
      y = sn.sy,
      r = 6;
    c.strokeStyle = col.snap;
    c.lineWidth = 2;
    c.beginPath();
    switch (sn.mode) {
      case 'end':
        c.rect(x - r, y - r, r * 2, r * 2);
        break;
      case 'mid':
        c.moveTo(x, y - r - 1);
        c.lineTo(x + r + 1, y + r);
        c.lineTo(x - r - 1, y + r);
        c.closePath();
        break;
      case 'cen':
        c.arc(x, y, r, 0, Math.PI * 2);
        break;
      case 'gcen':
        c.arc(x, y, r, 0, Math.PI * 2);
        c.moveTo(x - r * 0.7, y - r * 0.7);
        c.lineTo(x + r * 0.7, y + r * 0.7);
        c.moveTo(x + r * 0.7, y - r * 0.7);
        c.lineTo(x - r * 0.7, y + r * 0.7);
        break;
      case 'node':
        c.arc(x, y, r, 0, Math.PI * 2);
        c.moveTo(x - r, y - r);
        c.lineTo(x + r, y + r);
        c.moveTo(x + r, y - r);
        c.lineTo(x - r, y + r);
        break;
      case 'quad':
        c.moveTo(x, y - r - 1);
        c.lineTo(x + r + 1, y);
        c.lineTo(x, y + r + 1);
        c.lineTo(x - r - 1, y);
        c.closePath();
        break;
      case 'int':
        c.moveTo(x - r, y - r);
        c.lineTo(x + r, y + r);
        c.moveTo(x + r, y - r);
        c.lineTo(x - r, y + r);
        break;
      case 'per':
        c.moveTo(x - r, y - r);
        c.lineTo(x - r, y + r);
        c.lineTo(x + r, y + r);
        c.moveTo(x - r, y);
        c.lineTo(x, y);
        c.lineTo(x, y + r);
        break;
      case 'tan':
        c.arc(x, y + 1, r - 1, 0, Math.PI * 2);
        c.moveTo(x - r - 1, y - r + 1);
        c.lineTo(x + r + 1, y - r + 1);
        break;
      case 'nea':
        c.moveTo(x - r, y - r);
        c.lineTo(x + r, y - r);
        c.lineTo(x - r, y + r);
        c.lineTo(x + r, y + r);
        c.closePath();
        break;
      case 'ins':
        c.rect(x - r, y - r, r, r);
        c.rect(x, y, r, r);
        break;
      case 'ext':
        c.moveTo(x - r, y);
        c.lineTo(x + r, y);
        c.moveTo(x - 2, y - 3);
        c.lineTo(x + 2, y - 3);
        break;
      case 'grid':
        c.moveTo(x - r, y);
        c.lineTo(x + r, y);
        c.moveTo(x, y - r);
        c.lineTo(x, y + r);
        break;
      default:
        c.rect(x - r, y - r, r * 2, r * 2);
    }
    c.stroke();
    if (sn.label) {
      c.font = '11px system-ui, sans-serif';
      c.textBaseline = 'middle';
      // Above and to the right, clear of the cursor tooltip below it.
      this._label(x + 14, y - 20, sn.label, 'left');
    }
  }

  _label(x, y, text, align) {
    const c = this.ctx,
      col = this.colors;
    const w = c.measureText(text).width + 10;
    const h = 18;
    let lx = align === 'center' ? x - w / 2 : align === 'right' ? x - w : x;
    lx = Math.max(2, Math.min(this.w - w - 2, lx));
    const ly = Math.max(2, Math.min(this.h - h - 2, y - h / 2));
    c.fillStyle = col.tipBg;
    c.strokeStyle = col.tipBorder;
    c.lineWidth = 1;
    c.beginPath();
    c.roundRect ? c.roundRect(lx + 0.5, ly + 0.5, w, h, 3) : c.rect(lx + 0.5, ly + 0.5, w, h);
    c.fill();
    c.stroke();
    c.fillStyle = col.tipFg;
    c.textAlign = 'left';
    c.fillText(text, lx + 5.5, ly + h / 2 + 1);
  }

  _tooltip(t) {
    const c = this.ctx;
    c.font = '12px system-ui, sans-serif';
    c.textBaseline = 'middle';
    let y = t.sy;
    for (const line of t.lines) {
      this._label(t.sx, y, line, 'left');
      y += 22;
    }
  }

  /** AutoCAD-style 2D coordinate icon: an origin square, two arrowed axes and their letters. */
  _ucs({ sx, sy }) {
    const c = this.ctx,
      col = this.colors;
    const L = 38;
    const sq = 11;
    const ox = Math.round(sx) + 0.5;
    const oy = Math.round(sy) + 0.5;
    c.lineWidth = 1.25;
    c.lineCap = 'butt';
    c.lineJoin = 'miter';
    c.strokeStyle = col.axisX;
    c.fillStyle = col.axisX;
    c.beginPath();
    c.moveTo(ox + sq, oy);
    c.lineTo(ox + L, oy);
    c.moveTo(ox, oy - sq);
    c.lineTo(ox, oy - L);
    c.stroke();
    c.strokeRect(ox + 0.5, oy - sq + 0.5, sq, sq);
    const head = (tipX, tipY, dx, dy) => {
      const w = 3.2;
      c.beginPath();
      c.moveTo(tipX - dx * 6 - dy * w, tipY - dy * 6 + dx * w);
      c.lineTo(tipX, tipY);
      c.lineTo(tipX - dx * 6 + dy * w, tipY - dy * 6 - dx * w);
      c.closePath();
      c.fill();
    };
    head(ox + L, oy, 1, 0);
    head(ox, oy - L, 0, -1);
    c.font = '600 10px "Segoe UI", system-ui, sans-serif';
    c.textBaseline = 'middle';
    c.textAlign = 'left';
    c.fillText('X', ox + L + 4, oy);
    c.fillText('Y', ox - 3, oy - L - 8);
  }
}
