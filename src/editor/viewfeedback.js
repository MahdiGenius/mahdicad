/**
 * Zoom feedback for the drawing area.
 *
 * Zooming is unbounded in both directions, and the adaptive grid keeps the same
 * screen density at every scale. Without a readout, pinching out a few times or
 * rolling the wheel leaves the drawing a sub-pixel dot on an unchanged grid, so
 * zooming out feels stuck at a limit. This module works out:
 *
 *  - the zoom percentage relative to the fit view (zoomExtents), shown briefly
 *    while the scale changes ("Zoom 42.1%");
 *  - the drawing locator: when the drawing's extents shrink below a fingertip
 *    on screen, a dashed frame marks where it is and a "Fit drawing" pill offers
 *    a one-tap way back (clamped inside the visible strip and pointing toward
 *    the drawing when it has left the view).
 */
import { clampScale } from '../render/camera.js';

/** How long the zoom readout stays after the last zoom step, and its fade at the end. */
export const ZOOM_HUD_MS = 1400;
export const ZOOM_HUD_FADE_MS = 280;
/** Extents smaller than this on screen (in CSS px, longest side) get the locator. */
export const LOCATOR_TINY_PX = 28;
export const LOCATOR_BOX = 28;
export const LOCATOR_GAP = 6;
export const LOCATOR_PILL_W = 112;
export const LOCATOR_PILL_H = 30;
export const LOCATOR_LABEL = 'Fit drawing';
/** The world box zoomExtents() fits for an empty drawing. */
export const EMPTY_EXTENTS = Object.freeze([-10, -10, 290, 200]);

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/**
 * Scale at which `box` ([minX, minY, maxX, maxY], world units) just fits the
 * canvas: the result of Camera.fit plus the inset fit of Editor.fitView, with
 * `margin` px on each side and the docked controls (insets) left clear.
 */
export function fitScaleFor(box, width, height, insets = null, margin = 24) {
  const w = Math.max(box[2] - box[0], 1e-9);
  const h = Math.max(box[3] - box[1], 1e-9);
  // A side too short for its margins gives them up (see Camera.fit).
  const room = (size) => (size > 1 ? Math.max(size - margin * 2, size / 2) : Infinity);
  const full = clampScale(Math.min(room(width) / w, room(height) / h));
  if (!insets) return full;
  const inner = Math.min(
    (width - (insets.left || 0) - (insets.right || 0) - margin * 2) / w,
    (height - (insets.top || 0) - (insets.bottom || 0) - margin * 2) / h,
  );
  return inner > 0 && inner < full ? clampScale(inner) : full;
}

/** The padded box zoomExtents() fits for extents, EMPTY_EXTENTS for none, or null for a lone point. */
export function fitBoxFor(ext) {
  if (!ext) return EMPTY_EXTENTS;
  const w = ext[2] - ext[0];
  const h = ext[3] - ext[1];
  if (w <= 0 && h <= 0) return null;
  const pad = Math.max(w, h) * 0.02;
  return [ext[0] - pad, ext[1] - pad, ext[2] + pad, ext[3] + pad];
}

/** Zoom as a percentage of the fit scale. */
export function zoomPercent(scale, fitScale) {
  if (!(scale > 0) || !(fitScale > 0) || !Number.isFinite(scale) || !Number.isFinite(fitScale)) return 0;
  return (scale / fitScale) * 100;
}

/** "100%", "42.1%", "0.0421%", "1.2e-7%": whole percentages above 100, three significant digits below. */
export function formatZoomPercent(pct) {
  if (!(pct > 0) || !Number.isFinite(pct)) return '';
  if (pct >= 1e5) return `${pct.toExponential(1).replace('e+', 'e')}%`;
  if (pct >= 100) return `${Math.round(pct)}%`;
  return `${Number(pct.toPrecision(3))}%`;
}

/**
 * Placement of the drawing locator for world extents `ext` seen through
 * `camera`, or null when the drawing is at least LOCATOR_TINY_PX wide/tall on
 * screen or the visible strip (canvas less `insets`) is too small for it.
 * Coordinates are overlay-canvas CSS pixels.
 */
export function locatorFor(ext, camera, insets = null) {
  if (!ext || !camera || !(camera.width > 0) || !(camera.height > 0) || !(camera.scale > 0)) return null;
  const s = camera.scale;
  const x0 = (ext[0] - camera.cx) * s + camera.width / 2;
  const x1 = (ext[2] - camera.cx) * s + camera.width / 2;
  const y0 = camera.height / 2 - (ext[3] - camera.cy) * s;
  const y1 = camera.height / 2 - (ext[1] - camera.cy) * s;
  if (Math.max(x1 - x0, y1 - y0) >= LOCATOR_TINY_PX) return null;

  const ins = insets || {};
  const left = Math.max(0, ins.left || 0);
  const top = Math.max(0, ins.top || 0);
  const right = camera.width - Math.max(0, ins.right || 0);
  const bottom = camera.height - Math.max(0, ins.bottom || 0);
  // Room for the frame, the gap and the label below it, inside the visible strip.
  // Margins shrink from 12 px to 4 px on tight strips (classic phone landscape with
  // the ribbon up, or a short history panel) so the marker still shows where it matters.
  const box = LOCATOR_BOX;
  const gap = LOCATOR_GAP;
  const pillH = LOCATOR_PILL_H;
  if (right - left < box + 8 || bottom - top < box + gap + pillH + 8) return null;
  const pad = Math.min(12, Math.max(4, (bottom - top - box - gap - pillH) / 2), Math.max(4, (right - left - box) / 2));

  const mx = (x0 + x1) / 2;
  const my = (y0 + y1) / 2;
  // Keep the frame and its label clear of the docked command line, keypad and navigation.
  const bx = clamp(mx, left + pad + box / 2, right - pad - box / 2);
  const by = clamp(my, top + pad + box / 2, bottom - pad - pillH - gap - box / 2);
  const pw = Math.min(LOCATOR_PILL_W, right - left - pad * 2);
  const px = clamp(bx, left + pad + pw / 2, right - pad - pw / 2);
  const py = by + box / 2 + gap + pillH / 2;

  // A small chevron on the clamped frame points toward the drawing when it is off-screen.
  let arrow = null;
  const dx = mx - bx;
  const dy = my - by;
  if (Math.abs(dx) > 2 || Math.abs(dy) > 2) {
    arrow = Math.abs(dx) >= Math.abs(dy) ? (dx < 0 ? 'left' : 'right') : dy < 0 ? 'top' : 'bottom';
  }

  const frame = { x: bx - box / 2, y: by - box / 2, w: box, h: box };
  const pill = { x: px - pw / 2, y: py - pillH / 2, w: pw, h: pillH };
  const hx0 = Math.min(frame.x, pill.x) - 6;
  const hy0 = frame.y - 6;
  const hx1 = Math.max(frame.x + frame.w, pill.x + pill.w) + 6;
  const hy1 = pill.y + pill.h + 6;
  return {
    box: frame,
    pill,
    hit: { x: hx0, y: hy0, w: hx1 - hx0, h: hy1 - hy0 },
    arrow,
    label: LOCATOR_LABEL,
    hover: false,
  };
}

/** True when (x, y) lies inside a locator's touch/click area. */
export function inLocator(loc, x, y) {
  const h = loc?.hit;
  return !!h && x >= h.x && y >= h.y && x <= h.x + h.w && y <= h.y + h.h;
}
