/**
 * Zoom feedback for the drawing area.
 *
 * Zooming out stops at the fit view (zoomExtents, shown as 100%): the drawing
 * never shrinks below the view where it just fits the visible strip, so pinching
 * or rolling out at 100% confirms "Zoom 100%" instead of leaving a sub-pixel dot
 * on an unchanged grid. Zooming in stays unlimited. This module works out:
 *
 *  - the scale at which a drawing box just fits the canvas and its docked
 *    controls (insets), and the padded box zoomExtents() fits;
 *  - the scale a zoom step lands on when the 100% floor applies;
 *  - the zoom percentage against the fit view, for the brief readout shown while
 *    the scale changes or a zoom-out is stopped at 100%.
 */
import { clampScale } from '../render/camera.js';

/** How long the zoom readout stays after the last zoom step, and its fade at the end. */
export const ZOOM_HUD_MS = 1400;
export const ZOOM_HUD_FADE_MS = 280;
/** The world box zoomExtents() fits for an empty drawing. */
export const EMPTY_EXTENTS = Object.freeze([-10, -10, 290, 200]);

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

/**
 * Scale after zooming by `factor` from `scale`, stopping at the fit scale
 * (`fitScale`, the 100% of the readout): a zoom-out (factor below 1) never
 * goes below the fit. A view that is already below the fit (the drawing grew
 * while the view stayed put) cannot zoom out further, but is not jumped up
 * either; zooming in is never limited. Without a usable fit scale the camera
 * limits apply as before.
 */
export function clampedZoomScale(scale, factor, fitScale) {
  const next = clampScale(scale * factor);
  if (!(factor < 1) || !(fitScale > 0) || !Number.isFinite(fitScale)) return next;
  const floor = Math.min(scale, fitScale);
  return next < floor ? clampScale(floor) : next;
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
