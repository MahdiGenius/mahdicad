/**
 * Real OpenType shaping for canvas text, using a bundled HarfBuzz WASM build
 * (public/vendor/hb, MIT licensed). The browser renders the same Amiri/Arimo
 * files with HarfBuzz for the DOM text editor, so shaping here with the same
 * library and default features makes canvas text and the in-place editor
 * agree in glyph choice, ligatures, kerning and marks.
 *
 * HarfBuzz loads lazily and asynchronously; layout keeps its static-form
 * fallback until both a font and the WASM module are ready, then the app
 * redraws.
 */
import { arabicOutline, latinOutline } from './arabic-font.js';

const FORGETS = { arabic: arabicOutline, latin: latinOutline };

let hb = null;
let hbPromise = null;
let hbBuffer = null;
const states = new Map();
const shapeCache = new Map();
const SHAPE_CACHE_MAX = 4000;

function fontData(mod) {
  return mod && typeof mod.shape === 'function' && mod.Face && mod.Font && mod.Buffer && mod.Direction ? mod : null;
}

function clearCaches() {
  shapeCache.clear();
}

/** Install an already imported HarfBuzz module (synchronous test hook). */
export function installHarfBuzz(mod) {
  const ok = fontData(mod);
  if (!ok) return false;
  hb = ok;
  hbBuffer = null;
  states.clear();
  clearCaches();
  return true;
}

/** True once HarfBuzz has been loaded. */
export function shapingReady() {
  return !!hb;
}

/**
 * Load the bundled HarfBuzz WASM module. onReady runs after a successful
 * load (layouts drawn before that use the static-form fallback).
 */
export function loadHarfBuzz(onReady) {
  if (hb) {
    onReady?.();
    return Promise.resolve(true);
  }
  if (!hbPromise) {
    hbPromise = (async () => {
      try {
        let url;
        const node = typeof process !== 'undefined' && !!process.versions?.node;
        if (node) {
          const rel = ['..', '..', '..', 'public', 'vendor', 'hb', 'index.mjs'].join('/');
          url = new URL(rel, import.meta.url).href;
        } else {
          let base = import.meta.env?.BASE_URL || './';
          if (!base.endsWith('/')) base += '/';
          url = new URL(`${base}vendor/hb/index.mjs`, document.baseURI).href;
        }
        const mod = await import(/* @vite-ignore */ url);
        return installHarfBuzz(mod);
      } catch (err) {
        try {
          console.warn('HarfBuzz shaping unavailable; using fallback text layout.', err);
        } catch {
          /* ignore */
        }
        return false;
      }
    })();
  }
  return hbPromise.then((ok) => {
    if (ok) onReady?.();
    return ok;
  });
}

function hbFontFor(key) {
  if (!hb) return null;
  const outline = FORGETS[key];
  const data = outline?.shapingData?.();
  if (!data) return null;
  let state = states.get(key);
  if (state && state.buffer === data.buffer && state.scale === data.scale) return state;
  try {
    const blob = new hb.Blob(data.buffer);
    const face = new hb.Face(blob);
    const font = new hb.Font(face);
    if (typeof font.setScale === 'function') font.setScale(data.upem, data.upem);
    state = { buffer: data.buffer, scale: data.scale, upem: data.upem, blob, face, font };
    states.set(key, state);
    clearCaches();
    return state;
  } catch {
    return null;
  }
}

/**
 * Shape a logical-order string with one of the bundled fonts ('arabic' or
 * 'latin'). Returns null when HarfBuzz or that font is not ready.
 * Positions are in layout glyph units (1 = text height): glyphs come in
 * visual left-to-right order, ready to draw by advancing the pen.
 *   { dir, width, glyphs: [{ gid, cluster, adv, x, y }] }
 */
export function shapeRun(key, text, opts = {}) {
  if (!hb) return null;
  const state = hbFontFor(key);
  if (!state) return null;
  const dir = opts.dir === 'rtl' ? 'rtl' : 'ltr';
  const script = opts.script || (key === 'arabic' ? 'arab' : 'latn');
  const lang = opts.lang || (key === 'arabic' ? 'ar' : 'en');
  const cacheKey = `${key}|${dir}|${script}|${lang}|${text}`;
  const hit = shapeCache.get(cacheKey);
  if (hit) return hit;
  try {
    if (!hbBuffer) hbBuffer = new hb.Buffer();
    const buf = hbBuffer;
    buf.reset();
    buf.addText(text);
    buf.setDirection(dir === 'rtl' ? hb.Direction.RTL : hb.Direction.LTR);
    buf.setScript(script);
    buf.setLanguage(lang);
    hb.shape(state.font, buf);
    const infos = buf.getGlyphInfos();
    const pos = buf.getGlyphPositions();
    const s = state.scale;
    const glyphs = new Array(infos.length);
    let width = 0;
    for (let i = 0; i < infos.length; i++) {
      const adv = (pos[i]?.xAdvance || 0) * s;
      const g = {
        gid: infos[i].codepoint,
        cluster: infos[i].cluster,
        adv,
        x: (pos[i]?.xOffset || 0) * s,
        y: (pos[i]?.yOffset || 0) * s,
      };
      glyphs[i] = g;
      width += adv;
    }
    const out = { dir, width, glyphs };
    if (shapeCache.size >= SHAPE_CACHE_MAX) {
      // Drop the oldest entry (Maps iterate in insertion order).
      shapeCache.delete(shapeCache.keys().next().value);
    }
    shapeCache.set(cacheKey, out);
    return out;
  } catch {
    return null;
  }
}

/** True when every outline font named in keys has data for HarfBuzz. */
export function canShape(keys) {
  if (!hb) return false;
  for (const key of keys) {
    if (!FORGETS[key]?.shapingData?.()) return false;
  }
  return true;
}
