/**
 * Text layout: turns 'text' and 'mtext' entities into world-space stroke
 * polylines using the single-stroke font in font.js.
 *
 * Local text space has the alignment point at the origin, x along the
 * baseline and y up. The local frame is then rotated by `rot` about the
 * alignment point. Glyph point (gx, gy) of a glyph whose pen position is p
 * (glyph units) lands at local (h * wf * (p + gx) + h * tan(oblique) * gy, h * gy).
 *
 * A text box spans the advance width horizontally and DESCENDER * h .. h
 * vertically, so it contains every glyph's ink.
 */
import {
  ADVANCES,
  ARABIC_DUAL,
  ARABIC_FORM_BASE,
  ARABIC_RIGHT,
  COORDS,
  DESCENDER,
  GLYPH_BOUNDS,
  GLYPH_STROKES,
  LAM_ALEF_FINAL,
  LAM_ALEF_ISOL,
  MONO_ADVANCE,
  MONO_SCALE,
  MONO_SHIFT,
  SPACE_GLYPH,
  STROKE_STARTS,
  arabForm,
  glyphIndex,
  isArabicFormCp,
} from './font.js';
import { getArabicGlyph, getLatinGlyph, arabicOutline, latinOutline } from './arabic-font.js';
import { shapeRun, shapingReady } from './shaping.js';
import bidiFactory from 'bidi-js';

/** Baseline-to-baseline distance of mtext lines, in text heights. */
export const LINE_PITCH = 5 / 3;

const SPECIAL = { d: '°', p: '±', c: '⌀', '%': '%', u: '', o: '', k: '' };
const SPECIAL_RE = /%%(?:([dDpPcC%uUoOkK])|(\d{3}))|\\[uU]\+([0-9a-fA-F]{4})/g;
/** Heights (glyph units) of the underline, overline and strike-through lines. */
const DECOR_Y = { u: -0.15, o: 1.12, k: 0.45 };

/**
 * Decode drafting control codes: %%d degree, %%p plus-minus, %%c diameter,
 * %%% percent, %%nnn decimal character code, and \U+XXXX escapes. The
 * underline, overline and strike-through toggles %%u, %%o and %%k are removed.
 */
export function decodeSpecial(str) {
  if (str == null) return '';
  const s = String(str);
  if (s.indexOf('%%') < 0 && s.indexOf('\\') < 0) return s;
  return s.replace(SPECIAL_RE, (m, k, n, hex) => {
    if (k) return SPECIAL[k.toLowerCase()];
    if (n) return String.fromCharCode(Number(n));
    return String.fromCodePoint(parseInt(hex, 16));
  });
}

// Bidi and Arabic shaping -----------------------------------------------------
// Arabic letters join into contextual forms and read right to left. Shaping
// turns a logical string into the visual sequence of glyph code points the
// pen walks left to right. A small Unicode bidi pass orders runs: the base
// direction follows the first strong letter, Latin and numbers keep their
// left-to-right order inside Arabic, neutrals (spaces, punctuation) take the
// direction of their neighbours, and brackets mirror in right-to-left runs.
// Combining marks keep zero advance and stay with their base glyph.

const AR_DUAL = new Set(ARABIC_DUAL);
const AR_RIGHT = new Set(ARABIC_RIGHT);
const AR_TATWEEL = 0x0640;
const AR_ALEF = new Set([0x0627, 0x0622, 0x0623, 0x0625]);
const isArMark = (cp) => (cp >= 0x064b && cp <= 0x0652) || cp === 0x0670;
const isArDigit = (cp) => (cp >= 0x0660 && cp <= 0x0669) || (cp >= 0x06f0 && cp <= 0x06f9);
const isArPunct = (cp) => cp === 0x060c || cp === 0x061b || cp === 0x061f || cp === 0x066a || cp === 0x066b || cp === 0x066c;
const isArLetter = (cp) => AR_DUAL.has(cp) || AR_RIGHT.has(cp) || cp === 0x0621;
const isArJoining = (cp) => AR_DUAL.has(cp) || AR_RIGHT.has(cp) || cp === AR_TATWEEL;
const joinsForward = (cp) => AR_DUAL.has(cp) || cp === AR_TATWEEL;

/** Bracket pairs that mirror (visual flip) in right-to-left runs. */
const MIRROR = new Map([
  [0x28, 0x29],
  [0x29, 0x28],
  [0x5b, 0x5d],
  [0x5d, 0x5b],
  [0x7b, 0x7d],
  [0x7d, 0x7b],
  [0x3c, 0x3e],
  [0x3e, 0x3c],
  [0xab, 0xbb],
  [0xbb, 0xab],
  [0x2039, 0x203a],
  [0x203a, 0x2039],
]);

/** Latin, Greek, Cyrillic and other left-to-right letters (not Arabic). */
const isLtrLetter = (cp) =>
  (cp >= 0x41 && cp <= 0x5a) ||
  (cp >= 0x61 && cp <= 0x7a) ||
  (cp >= 0xc0 && cp <= 0x24f && cp !== 0xd7 && cp !== 0xf7) ||
  (cp >= 0x370 && cp <= 0x3ff) ||
  (cp >= 0x400 && cp <= 0x4ff) ||
  (cp >= 0x1e00 && cp <= 0x1eff);

/** Numeric punctuation: keeps "3.14", "1,000", "12:30", "3/4" together. */
const isNumJoiner = (cp) => cp === 0x2e || cp === 0x2c || cp === 0x3a || cp === 0x2f || cp === 0x66b || cp === 0x66c;
/** Percent/degree signs attach to the number they follow ("50%", "45°"). */
const isNumSuffix = (cp) => cp === 0x25 || cp === 0x66a || cp === 0xb0 || cp === 0x2030;

function tokenClass(cp) {
  if (isArMark(cp)) return 'NSM';
  if (isNumJoiner(cp) || isNumSuffix(cp)) return 'ON';
  if (isArabicFormCp(cp) || isArLetter(cp) || cp === AR_TATWEEL || isArPunct(cp)) return 'R';
  if (isArDigit(cp)) return 'AN';
  if (cp >= 0x30 && cp <= 0x39) return 'EN';
  if (isLtrLetter(cp)) return 'L';
  return 'ON';
}

/**
 * Shape Arabic letters into contextual form tokens (logical order). Lam-alef
 * becomes one ligature token; combining marks pass through as zero-width
 * mark tokens so the visual reorder keeps them next to their base.
 */
function shapeTokens(cps) {
  const toks = [];
  const prevLetter = (i) => {
    for (let j = i - 1; j >= 0; j--) if (!isArMark(cps[j])) return j;
    return -1;
  };
  const nextLetter = (i) => {
    for (let j = i + 1; j < cps.length; j++) if (!isArMark(cps[j])) return j;
    return -1;
  };
  for (let i = 0; i < cps.length; i++) {
    const cp = cps[i];
    if (isArMark(cp)) {
      toks.push({ cp, mark: true });
      continue;
    }
    if (cp === 0x0644) {
      const j = nextLetter(i);
      if (j >= 0 && AR_ALEF.has(cps[j])) {
        const p = prevLetter(i);
        const joinsPrev = p >= 0 && joinsForward(cps[p]);
        toks.push({ cp: joinsPrev ? LAM_ALEF_FINAL : LAM_ALEF_ISOL });
        for (let k = i + 1; k < j; k++) if (isArMark(cps[k])) toks.push({ cp: cps[k], mark: true });
        i = j;
        continue;
      }
    }
    if (!isArLetter(cp)) {
      toks.push({ cp });
      continue;
    }
    if (cp === 0x0621) {
      toks.push({ cp: arabForm(cp, 0) });
      continue;
    }
    const p = prevLetter(i);
    const n = nextLetter(i);
    const joinsPrev = p >= 0 && joinsForward(cps[p]) && isArJoining(cp);
    const joinsNext = joinsForward(cp) && n >= 0 && isArJoining(cps[n]);
    toks.push({ cp: arabForm(cp, joinsPrev && joinsNext ? 3 : joinsPrev ? 1 : joinsNext ? 2 : 0) });
  }
  return toks;
}

/**
 * Turn a decoded string into glyph code points in visual (left-to-right)
 * order, shaping Arabic runs and resolving bidirectional runs. The line
 * direction follows the first strong letter (Arabic right-to-left, Latin
 * left-to-right). Already-shaped code points (from font.js form ids, e.g.
 * after a word wrap) pass through untouched, so shaping twice is safe.
 */
export function shapeText(str) {
  const cps = Array.from(String(str ?? ''), (ch) => ch.codePointAt(0));
  // Already shaped visual sequence (word-wrap pieces): keep its order.
  if (cps.some(isArabicFormCp) && !cps.some(isArLetter)) return cps;
  const toks = shapeTokens(cps);
  // Base direction: first strong letter (Arabic or Latin); digits/neutrals skip.
  let rtl = false;
  for (const t of toks) {
    const c = tokenClass(t.cp);
    if (c === 'L') {
      rtl = false;
      break;
    }
    if (c === 'R') {
      rtl = true;
      break;
    }
  }
  const baseCls = rtl ? 'R' : 'L';
  // Combining marks take the class of the preceding character.
  let prevCls = baseCls;
  for (const t of toks) {
    let c = tokenClass(t.cp);
    if (c === 'NSM') c = prevCls;
    t.cls = c;
    t.raw = c;
    prevCls = c;
  }
  // Neutrals (spaces, punctuation, symbols): same on both sides -> that side;
  // otherwise (or at the line edges) the line direction. Numbers count as RTL
  // for this purpose, as in Unicode bidi rule N1. Numeric punctuation and
  // percent signs next to numbers join that number run instead.
  const dirOf = (c) => (c === 'L' ? 'L' : c === 'R' || c === 'EN' || c === 'AN' ? 'R' : null);
  const isNum = (c) => c === 'EN' || c === 'AN';
  for (let i = 0; i < toks.length; ) {
    if (toks[i].cls !== 'ON') {
      i++;
      continue;
    }
    let j = i;
    while (j < toks.length && toks[j].cls === 'ON') j++;
    const beforeRaw = i > 0 ? toks[i - 1].raw : null;
    const afterRaw = j < toks.length ? toks[j].raw : null;
    let numCls = null;
    if (isNum(beforeRaw) && isNum(afterRaw) && toks.slice(i, j).every((t) => isNumJoiner(t.cp))) {
      numCls = beforeRaw === 'AN' && afterRaw === 'AN' ? 'AN' : 'EN';
    } else if (j === i + 1 && isNumSuffix(toks[i].cp) && isNum(beforeRaw)) {
      numCls = beforeRaw;
    }
    if (numCls) {
      for (let k = i; k < j; k++) toks[k].cls = numCls;
      i = j;
      continue;
    }
    let before = null;
    for (let k = i - 1; k >= 0; k--) {
      const d = dirOf(toks[k].cls);
      if (d) {
        before = d;
        break;
      }
    }
    let after = null;
    for (let k = j; k < toks.length; k++) {
      const d = dirOf(toks[k].cls);
      if (d) {
        after = d;
        break;
      }
    }
    const left = before || baseCls;
    const right = after || baseCls;
    const d = left === right ? left : baseCls;
    for (let k = i; k < j; k++) toks[k].cls = d;
    i = j;
  }
  // Levels: RTL runs level 1, LTR runs level 2 inside an RTL line (and vice
  // versa), numbers level 2 in RTL lines so their digits stay left-to-right.
  for (const t of toks) {
    if (t.cls === 'R') t.level = 1;
    else if (t.cls === 'L') t.level = rtl ? 2 : 0;
    else if (t.cls === 'EN' || t.cls === 'AN') t.level = rtl ? 2 : 0;
    else t.level = rtl ? 1 : 0;
  }
  // UAX #9 rule L2: reverse runs from the highest level down to level 1.
  const order = toks.slice();
  let max = 0;
  for (const t of order) if (t.level > max) max = t.level;
  for (let lv = max; lv >= 1; lv--) {
    let i = 0;
    while (i < order.length) {
      if (order[i].level < lv) {
        i++;
        continue;
      }
      let j = i;
      while (j < order.length && order[j].level >= lv) j++;
      for (let a = i, b = j - 1; a < b; a++, b--) {
        const tmp = order[a];
        order[a] = order[b];
        order[b] = tmp;
      }
      i = j;
    }
  }
  return order.map((t) => (t.level % 2 === 1 && MIRROR.has(t.cp) ? MIRROR.get(t.cp) : t.cp));
}

// HarfBuzz line shaping -------------------------------------------------------
// Once HarfBuzz and both bundled fonts are ready, proportional text is shaped
// with the same OpenType engine the browser uses for the in-place editor, so
// glyph choice, joining, lam-alef, kerning, ligatures and mark positions match
// the DOM editor and the font's own design. Before that (and for the mono
// style) the static presentation-form / stroke fallback above still draws.

const OUTLINES = { arabic: arabicOutline, latin: latinOutline };
const SHAPED_CACHE_MAX = 3000;
const shapedCache = new Map();
let shapedSig = '';

const hbUsable = () => shapingReady() && arabicOutline.loaded() && latinOutline.loaded();

/** Arabic letters, marks, punctuation, digits and private static forms. */
function isArabicFontCp(cp) {
  return isArLetter(cp) || cp === AR_TATWEEL || isArPunct(cp) || isArMark(cp) || isArDigit(cp) || isArabicFormCp(cp);
}

/** Font key for a character, matching the editor stack Arimo then Amiri. */
function fontKeyFor(cp) {
  if (isArabicFontCp(cp)) {
    if (arabicOutline.hasGlyph(cp)) return 'arabic';
    if (latinOutline.hasGlyph(cp)) return 'latin';
    return null;
  }
  if (latinOutline.hasGlyph(cp)) return 'latin';
  if (arabicOutline.hasGlyph(cp)) return 'arabic';
  return null;
}

const bidi = bidiFactory();

/**
 * Bidi embedding levels for a logical string, from the full Unicode
 * Bidirectional Algorithm (bidi-js, UAX #9): auto base direction from the
 * first strong letter, W/N/I rules for numbers, punctuation and neutrals,
 * bracket pairs, and explicit embeddings/isolates. This matches what the
 * browser's DOM editor does (unicode-bidi: plaintext), so the in-place editor
 * and the canvas lay out mixed Arabic/Latin/number text identically.
 * Returns tokens in logical order with their resolved levels.
 */
function bidiLevels(str) {
  const s = String(str ?? '');
  if (!s) return [];
  let levels;
  try {
    levels = bidi.getEmbeddingLevels(s).levels;
  } catch {
    return Array.from(s, (ch) => ({ cp: ch.codePointAt(0), level: 0, ch }));
  }
  const toks = [];
  let i = 0;
  for (const ch of s) {
    const lv = levels[i] ?? 0;
    toks.push({ cp: ch.codePointAt(0), level: lv, ch });
    i += ch.length;
  }
  return toks;
}

/**
 * Directional runs in visual (left-to-right) order. Each run keeps its
 * characters in logical order with a direction, ready for HarfBuzz; rule L2
 * is applied to the order of runs (HarfBuzz reverses within an RTL run, and
 * mirrors brackets itself, so text is never pre-mirrored here).
 */
function visualRuns(str) {
  const toks = bidiLevels(str);
  const runs = [];
  for (const t of toks) {
    const dir = t.level % 2 === 1 ? 'rtl' : 'ltr';
    const ch = String.fromCodePoint(t.cp);
    const last = runs[runs.length - 1];
    if (last && last.level === t.level && last.dir === dir) last.text += ch;
    else runs.push({ level: t.level, dir, text: ch });
  }
  let max = 0;
  for (const r of runs) if (r.level > max) max = r.level;
  for (let lv = max; lv >= 1; lv--) {
    let i = 0;
    while (i < runs.length) {
      if (runs[i].level < lv) {
        i++;
        continue;
      }
      let j = i;
      while (j < runs.length && runs[j].level >= lv) j++;
      for (let a = i, b = j - 1; a < b; a++, b--) {
        const tmp = runs[a];
        runs[a] = runs[b];
        runs[b] = tmp;
      }
      i = j;
    }
  }
  return runs;
}

/** Split one directional run into font sub-runs, kept in logical order. */
function splitFontRuns(text) {
  const out = [];
  for (const ch of String(text)) {
    const cp = ch.codePointAt(0);
    const key = fontKeyFor(cp);
    const last = out[out.length - 1];
    if (last && last.key === key) last.text += ch;
    else out.push({ key, text: ch });
  }
  return out;
}

function buildShapedLine(str) {
  const runs = visualRuns(str);
  const items = [];
  let width = 0;
  for (const run of runs) {
    const subs = splitFontRuns(run.text);
    // HarfBuzz reverses an RTL buffer itself; sub-runs of one RTL run are
    // therefore laid out in reverse logical order, each still shaped RTL.
    const seq = run.dir === 'rtl' ? subs.slice().reverse() : subs;
    for (const sub of seq) {
      if (sub.key) {
        const shaped = shapeRun(sub.key, sub.text, {
          dir: run.dir,
          script: sub.key === 'arabic' ? 'arab' : 'latn',
          lang: sub.key === 'arabic' ? 'ar' : 'en',
        });
        if (!shaped) return null;
        for (const g of shaped.glyphs) {
          items.push({ font: sub.key, gid: g.gid, adv: g.adv, x: g.x, y: g.y });
          width += g.adv;
        }
      } else {
        // Symbols neither bundled font has: draw the stroke glyph at the pen.
        const cps = Array.from(sub.text, (ch) => ch.codePointAt(0));
        const ordered = run.dir === 'rtl' ? cps.slice().reverse() : cps;
        for (const cp of ordered) {
          const mark = isArMark(cp);
          const g = glyphIndex(cp);
          const adv = mark ? 0 : (ADVANCES[g] || 0);
          items.push({ stroke: cp, adv, x: 0, y: 0 });
          width += adv;
        }
      }
    }
  }
  return { width, items };
}

/** Shaped line in glyph units, or null when HB/fonts are not ready. */
function shapedLine(s) {
  if (!hbUsable()) return null;
  const sig = `${arabicOutline.version()}:${latinOutline.version()}`;
  if (sig !== shapedSig) {
    shapedSig = sig;
    shapedCache.clear();
  }
  if (shapedCache.has(s)) return shapedCache.get(s);
  let out = null;
  try {
    out = buildShapedLine(s);
  } catch {
    out = null;
  }
  if (shapedCache.size >= SHAPED_CACHE_MAX) shapedCache.delete(shapedCache.keys().next().value);
  shapedCache.set(s, out);
  return out;
}

/** Sum of advances of a decoded string in glyph units. */
function advanceUnits(s, mono) {
  if (!mono) {
    const lay = shapedLine(s);
    if (lay) return lay.width;
  }
  let w = 0;
  for (const cp of shapeText(s)) {
    if (isArMark(cp)) continue;
    if (mono) {
      w += MONO_ADVANCE;
      continue;
    }
    w += outlineAdvance(cp) ?? ADVANCES[glyphIndex(cp)];
  }
  return w;
}

// Arabic outline glyphs -------------------------------------------------------
// Shaped code points (private form ids) map to the font's presentation-form
// code points. When the outline font is loaded, Arabic glyphs are filled
// contours from it; otherwise layout falls back to the stroke glyphs.

const AR_PRES = new Map(
  [
    [0x0621, [0xfe80]],
    [0x0622, [0xfe81, 0xfe82]],
    [0x0623, [0xfe83, 0xfe84]],
    [0x0624, [0xfe85, 0xfe86]],
    [0x0625, [0xfe87, 0xfe88]],
    [0x0626, [0xfe89, 0xfe8a, 0xfe8b, 0xfe8c]],
    [0x0627, [0xfe8d, 0xfe8e]],
    [0x0628, [0xfe8f, 0xfe90, 0xfe91, 0xfe92]],
    [0x0629, [0xfe93, 0xfe94]],
    [0x062a, [0xfe95, 0xfe96, 0xfe97, 0xfe98]],
    [0x062b, [0xfe99, 0xfe9a, 0xfe9b, 0xfe9c]],
    [0x062c, [0xfe9d, 0xfe9e, 0xfe9f, 0xfea0]],
    [0x062d, [0xfea1, 0xfea2, 0xfea3, 0xfea4]],
    [0x062e, [0xfea5, 0xfea6, 0xfea7, 0xfea8]],
    [0x062f, [0xfea9, 0xfeaa]],
    [0x0630, [0xfeab, 0xfeac]],
    [0x0631, [0xfead, 0xfeae]],
    [0x0632, [0xfeaf, 0xfeb0]],
    [0x0633, [0xfeb1, 0xfeb2, 0xfeb3, 0xfeb4]],
    [0x0634, [0xfeb5, 0xfeb6, 0xfeb7, 0xfeb8]],
    [0x0635, [0xfeb9, 0xfeba, 0xfebb, 0xfebc]],
    [0x0636, [0xfebd, 0xfebe, 0xfebf, 0xfec0]],
    [0x0637, [0xfec1, 0xfec2, 0xfec3, 0xfec4]],
    [0x0638, [0xfec5, 0xfec6, 0xfec7, 0xfec8]],
    [0x0639, [0xfec9, 0xfeca, 0xfecb, 0xfecc]],
    [0x063a, [0xfecd, 0xfece, 0xfecf, 0xfed0]],
    [0x0641, [0xfed1, 0xfed2, 0xfed3, 0xfed4]],
    [0x0642, [0xfed5, 0xfed6, 0xfed7, 0xfed8]],
    [0x0643, [0xfed9, 0xfeda, 0xfedb, 0xfedc]],
    [0x0644, [0xfedd, 0xfede, 0xfedf, 0xfee0]],
    [0x0645, [0xfee1, 0xfee2, 0xfee3, 0xfee4]],
    [0x0646, [0xfee5, 0xfee6, 0xfee7, 0xfee8]],
    [0x0647, [0xfee9, 0xfeea, 0xfeeb, 0xfeec]],
    [0x0648, [0xfeed, 0xfeee]],
    [0x0649, [0xfeef, 0xfef0]],
    [0x064a, [0xfef1, 0xfef2, 0xfef3, 0xfef4]],
  ].map(([base, forms]) => [base, forms]),
);

/** Font code point for a shaped code point, or null when it has no outline glyph. */
function outlineCpFor(cp) {
  if (cp === LAM_ALEF_ISOL) return 0xfefb;
  if (cp === LAM_ALEF_FINAL) return 0xfefc;
  if (isArabicFormCp(cp)) {
    const rel = cp - ARABIC_FORM_BASE;
    return AR_PRES.get(Math.floor(rel / 4))?.[rel % 4] ?? null;
  }
  if (cp === AR_TATWEEL || isArPunct(cp) || isArMark(cp)) return cp;
  if (isArDigit(cp)) return cp >= 0x06f0 ? cp - 0x90 : cp;
  return null;
}

/** Outline glyph for a shaped code point: Amiri for Arabic, Arimo for Latin. */
function outlineGlyphFor(cp) {
  const pres = outlineCpFor(cp);
  if (pres != null) {
    const g = getArabicGlyph(pres);
    if (g) return g;
  }
  if (!isArabicFormCp(cp)) return getLatinGlyph(cp);
  return null;
}

/** Advance of the outline glyph for a shaped code point, or null. */
function outlineAdvance(cp) {
  return outlineGlyphFor(cp)?.advance ?? null;
}

/** Width of a text string in world units. */
export function measureText(value, h, widthFactor = 1, font = 'sans') {
  return advanceUnits(decodeSpecial(value), font === 'mono') * h * widthFactor;
}

/** Slant limit: obliquing angles are limited to ±85 degrees, as in AutoCAD. */
const MAX_TAN = Math.tan((85 * Math.PI) / 180);
const slant = (a) => {
  const t = Math.tan(a);
  return Number.isFinite(t) ? Math.max(-MAX_TAN, Math.min(MAX_TAN, t)) : 0;
};

/** Resolve font, width factor and oblique from the entity, then the style. */
function params(ent, style) {
  const font = typeof style === 'string' ? style : (style?.font ?? ent.font ?? 'sans');
  const so = typeof style === 'object' && style ? style : null;
  return {
    h: ent.h > 0 ? ent.h : 1,
    wf: ent.widthFactor > 0 ? ent.widthFactor : so?.widthFactor > 0 ? so.widthFactor : 1,
    tan: slant(ent.oblique ?? so?.oblique ?? 0),
    mono: font === 'mono',
    rot: ent.rot || 0,
  };
}

/**
 * Append the strokes of decoded string s. A glyph-space point (u, v), where u
 * includes the pen position, maps to (a*u + c*v + e, b*u + d*v + f).
 */
function emit(s, mono, a, b, c, d, e, f, out) {
  if (!mono) {
    const lay = shapedLine(s);
    if (lay) {
      let pen = 0;
      for (const item of lay.items) {
        if (item.font) {
          const og = OUTLINES[item.font].glyphById(item.gid);
          if (og && og.rings.length) {
            const ox = pen + item.x;
            const oy = item.y;
            const rings = og.rings.map((ring) => {
              const pts = new Array(ring.length);
              for (let i = 0; i < ring.length; i += 2) {
                const u = ring[i] + ox;
                const v = ring[i + 1] + oy;
                pts[i] = a * u + c * v + e;
                pts[i + 1] = b * u + d * v + f;
              }
              return pts;
            });
            out.fills.push(rings);
          }
          pen += item.adv;
        } else {
          const g = glyphIndex(item.stroke);
          const k1 = GLYPH_STROKES[g + 1];
          for (let k = GLYPH_STROKES[g]; k < k1; k++) {
            const j0 = STROKE_STARTS[k],
              j1 = STROKE_STARTS[k + 1];
            const pts = new Array(j1 - j0);
            for (let j = j0, o = 0; j < j1; j += 2, o += 2) {
              const u = COORDS[j] + pen;
              const v = COORDS[j + 1];
              pts[o] = a * u + c * v + e;
              pts[o + 1] = b * u + d * v + f;
            }
            out.strokes.push(pts);
          }
          pen += item.adv;
        }
      }
      return;
    }
  }
  let pen = 0;
  let prevAdv = 0;
  const items = shapeText(s);
  // In visual order an Arabic mark precedes its base glyph (the run is reversed),
  // so a mark anchors to the next non-mark glyph, whose cell starts at the pen now.
  const markBase = (idx) => {
    let j = idx + 1;
    while (j < items.length && isArMark(items[j])) j++;
    if (j >= items.length) return null;
    const baseCp = items[j];
    const bog = outlineGlyphFor(baseCp);
    if (bog) return { adv: bog.advance, top: bog.top, bottom: bog.bottom };
    const bg = glyphIndex(baseCp);
    const bb = GLYPH_BOUNDS.subarray(bg * 4, bg * 4 + 4);
    return { adv: ADVANCES[bg], top: bb[3], bottom: bb[1] };
  };
  for (let idx = 0; idx < items.length; idx++) {
    const cp = items[idx];
    const mark = isArMark(cp);
    const base = mark ? markBase(idx) : null;
    // Arabic keeps its outline glyphs in the mono style too; Latin switching to
    // the filled font only happens in the proportional style.
    const og = mono && outlineCpFor(cp) == null ? null : outlineGlyphFor(cp);
    if (og) {
      let sc = 1,
        sh = pen;
      if (!mark && mono) {
        const g = glyphIndex(cp);
        sc = MONO_SCALE[g];
        sh = pen + MONO_SHIFT[g];
      }
      let vy = 0;
      if (mark && base) {
        // Font marks are drawn for the base glyph's own origin (pen is where the
        // base glyph starts); shift vertically so the mark's ink sits just clear of it.
        const below = cp === 0x0650 || cp === 0x064d;
        const markH = og.top - og.bottom;
        vy = below ? base.bottom - 0.07 - markH - og.top : base.top + 0.07 + markH - og.top;
        sh = pen;
      }
      if (og.rings.length) {
        const rings = og.rings.map((ring) => {
          const pts = new Array(ring.length);
          for (let i = 0; i < ring.length; i += 2) {
            const u = ring[i] * sc + sh,
              v = ring[i + 1] + vy;
            pts[i] = a * u + c * v + e;
            pts[i + 1] = b * u + d * v + f;
          }
          return pts;
        });
        out.fills.push(rings);
      }
      if (!mark) {
        prevAdv = mono ? MONO_ADVANCE : og.advance;
        pen += prevAdv;
      }
      continue;
    }
    const g = glyphIndex(cp);
    const k1 = GLYPH_STROKES[g + 1];
    let sc = 1,
      sh = pen;
    if (mark) {
      // Stroke combining marks sit over the middle of their base glyph (next in visual order).
      sh = base ? pen + base.adv / 2 : pen - prevAdv / 2;
    } else if (mono) {
      sc = MONO_SCALE[g];
      sh = pen + MONO_SHIFT[g];
    }
    for (let k = GLYPH_STROKES[g]; k < k1; k++) {
      const j0 = STROKE_STARTS[k],
        j1 = STROKE_STARTS[k + 1];
      const pts = new Array(j1 - j0);
      for (let j = j0, o = 0; j < j1; j += 2, o += 2) {
        const u = COORDS[j] * sc + sh,
          v = COORDS[j + 1];
        pts[o] = a * u + c * v + e;
        pts[o + 1] = b * u + d * v + f;
      }
      out.strokes.push(pts);
    }
    if (!mark) {
      prevAdv = mono ? MONO_ADVANCE : ADVANCES[g];
      pen += prevAdv;
    }
  }
}

/** Corners of local rectangle [x0, x1] x [y0, y1] rotated by (cs, sn) about (x, y), shear-free. */
function rectCorners(x, y, cs, sn, x0, y0, x1, y1) {
  return [
    x + cs * x0 - sn * y0,
    y + sn * x0 + cs * y0,
    x + cs * x1 - sn * y0,
    y + sn * x1 + cs * y0,
    x + cs * x1 - sn * y1,
    y + sn * x1 + cs * y1,
    x + cs * x0 - sn * y1,
    y + sn * x0 + cs * y1,
  ];
}

/**
 * Underline, overline and strike-through runs of a raw text value as
 * [kind, from, to] in glyph units along the decoded string, or null.
 */
function decorRuns(raw, mono) {
  if (raw.indexOf('%%') < 0) return null;
  const open = {};
  const runs = [];
  let pen = 0,
    last = 0;
  for (const m of raw.matchAll(SPECIAL_RE)) {
    pen += advanceUnits(raw.slice(last, m.index), mono);
    last = m.index + m[0].length;
    const k = m[1]?.toLowerCase();
    if (k in DECOR_Y) {
      if (open[k] === undefined) open[k] = pen;
      else {
        if (pen > open[k]) runs.push([k, open[k], pen]);
        delete open[k];
      }
    } else pen += advanceUnits(decodeSpecial(m[0]), mono);
  }
  pen += advanceUnits(raw.slice(last), mono);
  for (const k in open) if (pen > open[k]) runs.push([k, open[k], pen]);
  return runs.length ? runs : null;
}

/** Alignment, transform and box of a single-line text entity. */
function textFrame(ent, style) {
  const p = params(ent, style);
  const str = decodeSpecial(ent.value);
  const { h, wf, tan } = p;
  const units = advanceUnits(str, p.mono);
  const w = units * h * wf;
  const ax = ent.halign === 'center' ? w / 2 : ent.halign === 'right' ? w : 0;
  const va = ent.valign;
  const ay = va === 'bottom' ? DESCENDER * h : va === 'middle' ? h / 2 : va === 'top' ? h : 0;
  const cs = Math.cos(p.rot),
    sn = Math.sin(p.rot);
  const x = ent.x || 0,
    y = ent.y || 0;
  const a = cs * h * wf,
    b = sn * h * wf,
    c = (cs * tan - sn) * h,
    d = (sn * tan + cs) * h,
    e = x - cs * ax + sn * ay,
    f = y - sn * ax - cs * ay;
  // Box: advance width by descender..cap height, sheared like the glyphs.
  const box = [];
  for (const [u, v] of [
    [0, DESCENDER],
    [units, DESCENDER],
    [units, 1],
    [0, 1],
  ]) {
    box.push(a * u + c * v + e, b * u + d * v + f);
  }
  return { str, mono: p.mono, a, b, c, d, e, f, box };
}

/**
 * Lay out a 'text' entity. `style` is an optional text style object (or a
 * font name) supplying font, and widthFactor/oblique when the entity has none.
 * Returns { strokes: number[][] world polylines, box: flat 4 corners
 * (bottom-left, bottom-right, top-right, top-left) }.
 */
export function layoutText(ent, style) {
  const fr = textFrame(ent, style);
  const out = { strokes: [], fills: [] };
  emit(fr.str, fr.mono, fr.a, fr.b, fr.c, fr.d, fr.e, fr.f, out);
  for (const [k, u0, u1] of decorRuns(String(ent.value ?? ''), fr.mono) ?? []) {
    const v = DECOR_Y[k];
    const { a, b, c, d, e, f } = fr;
    out.strokes.push([a * u0 + c * v + e, b * u0 + d * v + f, a * u1 + c * v + e, b * u1 + d * v + f]);
  }
  return { strokes: out.strokes, fills: out.fills, box: fr.box };
}

/**
 * Split decoded mtext into lines. Paragraphs break at '\n'; with limit > 0
 * (glyph units) words wrap at spaces and overlong words break between
 * characters. Returns { texts: string[], widths: number[] glyph units }.
 */
/** MTEXT formatting codes this layout understands (see layoutMText). */
const FMT_RE = /\\H\d+(?:\.\d+)?x?;|\\[LOKlok]/g;
const stripFmt = (s) => s.replace(FMT_RE, '');

/**
 * Break an overlong word into pieces that fit `limit` (glyph units). With
 * HarfBuzz the split happens between logical clusters (an Arabic base and its
 * combining marks stay together) and each piece is measured as it will be
 * shaped on its own line. The static fallback keeps the visual-cluster split.
 */
function breakLongWord(word, mono, limit, eps) {
  const plain = stripFmt(word);
  if (!mono && hbUsable()) {
    const clusters = [];
    for (const ch of plain) {
      const cp = ch.codePointAt(0);
      if (isArMark(cp) && clusters.length) clusters[clusters.length - 1].push(cp);
      else clusters.push([cp]);
    }
    const pieces = [];
    let cur = [],
      curW = 0;
    for (const cl of clusters) {
      const cand = cur.concat(cl);
      const w = advanceUnits(String.fromCodePoint(...cand), mono);
      if (cur.length && w > limit + eps) {
        pieces.push({ text: String.fromCodePoint(...cur), width: curW });
        cur = cl.slice();
        curW = advanceUnits(String.fromCodePoint(...cur), mono);
      } else {
        cur = cand;
        curW = w;
      }
    }
    if (cur.length) pieces.push({ text: String.fromCodePoint(...cur), width: curW });
    return pieces.length ? pieces : [{ text: '', width: 0 }];
  }
  // Fallback: break the shaped visual sequence between non-mark glyphs.
  const clusters = [];
  let pending = [];
  for (const cp of shapeText(plain)) {
    if (isArMark(cp)) {
      pending.push(cp);
      continue;
    }
    clusters.push(pending.length ? [...pending, cp] : [cp]);
    pending = [];
  }
  if (pending.length) {
    if (clusters.length) clusters[clusters.length - 1].push(...pending);
    else clusters.push(pending);
  }
  const cwOf = (cp) => (isArMark(cp) ? 0 : mono ? MONO_ADVANCE : (outlineAdvance(cp) ?? ADVANCES[glyphIndex(cp)]));
  const pieces = [];
  let piece = [],
    pw = 0;
  for (const cl of clusters) {
    const cw = cl.reduce((sum, cp) => sum + cwOf(cp), 0);
    if (piece.length && pw + cw > limit + eps) {
      pieces.push({ text: String.fromCodePoint(...piece.flat()), width: pw });
      piece = [];
      pw = 0;
    }
    piece.push(cl);
    pw += cw;
  }
  if (piece.length) pieces.push({ text: String.fromCodePoint(...piece.flat()), width: pw });
  return pieces.length ? pieces : [{ text: '', width: 0 }];
}

function wrapLines(str, limit, mono) {
  const texts = [];
  const widths = [];
  const spaceW = mono ? MONO_ADVANCE : advanceUnits(' ', false);
  const eps = 1e-9;
  const pushLine = (text) => {
    texts.push(text);
    widths.push(advanceUnits(stripFmt(text), mono));
  };
  for (const para of str.split('\n')) {
    if (!(limit > 0)) {
      texts.push(para);
      widths.push(advanceUnits(stripFmt(para), mono));
      continue;
    }
    let line = null,
      lw = 0;
    for (let word of para.split(' ')) {
      let ww = advanceUnits(stripFmt(word), mono);
      if (line !== null) {
        if (lw + spaceW + ww <= limit + eps) {
          line += ' ' + word;
          lw += spaceW + ww;
          continue;
        }
        // Spaces at a break belong to neither line: one that does not fit
        // does not start a new line, and the line ends without them.
        if (!word) continue;
        const trimmed = line.replace(/ +$/, '');
        pushLine(trimmed);
      }
      if (ww > limit + eps) {
        const pieces = breakLongWord(word, mono, limit, eps);
        for (let pi = 0; pi < pieces.length - 1; pi++) pushLine(pieces[pi].text);
        const last = pieces[pieces.length - 1];
        word = last.text;
        ww = last.width;
      }
      line = word;
      lw = ww;
    }
    texts.push(line ?? '');
    widths.push(advanceUnits(stripFmt(line ?? ''), mono));
  }
  return { texts, widths };
}

const ATTACH_X = { l: 0, c: 0.5, r: 1 };
const ATTACH_Y = { t: 0, m: 0.5, b: 1 };

/** Lines, line placement and box of an mtext entity. */
function mtextFrame(ent, style) {
  const p = params(ent, style);
  const { h, wf } = p;
  // Paragraph breaks are '\n' in the model (readers turn MTEXT's \P into
  // it); a backslash left in the value is a real one, as in C:\Projects.
  const str = decodeSpecial(String(ent.value ?? '').replace(/\r\n?/g, '\n'));
  const width = ent.width > 0 ? ent.width : 0;
  // Columns (AutoCAD MTEXT): text wraps at the column width and flows down
  // each column into the next. Static keeps the chosen count in the frame;
  // dynamic grows as many columns as the text needs.
  const cols = ent.columns && typeof ent.columns === 'object' ? ent.columns : null;
  const gutter = cols && cols.gutter > 0 ? cols.gutter : 0;
  const wanted = cols ? Math.max(1, Math.round(cols.count || 1)) : 1;
  let colW = cols ? (cols.width > 0 ? cols.width : 0) : width;
  if (cols && !(colW > 0)) colW = width > gutter * (wanted - 1) ? (width - gutter * (wanted - 1)) / wanted : width;
  const { texts, widths } = wrapLines(str, (cols ? colW : width) / (h * wf), p.mono);
  const n = texts.length;
  const pitch = LINE_PITCH * h * (ent.lineSpacing > 0 ? ent.lineSpacing : 1);
  const colH = cols && cols.height > 0 ? cols.height : 0;
  const linesPerCol = !cols ? Infinity : colH > 0 ? Math.max(1, 1 + Math.floor((colH - h * (1 - DESCENDER)) / pitch)) : Infinity;
  const neededCols = cols ? Math.max(1, Math.ceil(n / linesPerCol)) : 1;
  const usedCols = cols ? (cols.mode === 'dynamic' ? neededCols : Math.max(wanted, neededCols)) : 1;
  const tallest = cols ? Math.min(n, linesPerCol) : n;
  const textH = (tallest - 1) * pitch + h * (1 - DESCENDER);
  const boxH = cols && colH > 0 ? Math.max(colH, textH) : textH;
  let maxW = 0;
  for (const w of widths) if (w > maxW) maxW = w;
  maxW *= h * wf;
  const frameW = cols ? usedCols * colW + (usedCols - 1) * gutter : Math.max(width, maxW);
  const at = ent.attach || 'tl';
  const fx = ATTACH_X[at[1]] ?? 0;
  const fy = ATTACH_Y[at[0]] ?? 0;
  const left = -fx * frameW;
  const top = fy * boxH;
  const cs = Math.cos(p.rot),
    sn = Math.sin(p.rot);
  const x = ent.x || 0,
    y = ent.y || 0;
  const box = rectCorners(x, y, cs, sn, left, top - boxH, left + frameW, top);
  return { p, texts, widths, n, pitch, frameW, fx, left, top, cs, sn, x, y, box, cols, colW, gutter, linesPerCol };
}

/**
 * Lay out an 'mtext' entity: word wrap at `width` (0 = none), paragraphs at
 * '\n', placement by `attach` and line pitch LINE_PITCH * h * lineSpacing.
 * Returns { strokes, box, lines } where box is the frame (wrap width or the
 * widest line, by the full height including the last line's descenders).
 */
/**
 * Split one laid-out line into formatting runs. State carries across lines:
 * \H<factor>x; / \H<absolute>; set the height, \L \O \K switch underline,
 * overline and strikethrough on, \l \o \k switch them off (AutoCAD codes).
 */
function mtextRuns(line, state, baseH) {
  const segs = [];
  const re = /\\H(\d+(?:\.\d+)?)(x)?;|\\([LOKlok])/g;
  let last = 0,
    m;
  const push = (txt) => {
    if (txt) segs.push({ text: txt, hf: state.hf, u: state.u, o: state.o, k: state.k });
  };
  while ((m = re.exec(line))) {
    push(line.slice(last, m.index));
    if (m[1] !== undefined) {
      const v = parseFloat(m[1]);
      state.hf = m[2] ? v : baseH > 0 ? v / baseH : 1;
      if (!(state.hf > 0)) state.hf = 1;
    } else {
      const on = m[3] === m[3].toUpperCase();
      if (m[3].toLowerCase() === 'l') state.u = on;
      else if (m[3].toLowerCase() === 'o') state.o = on;
      else state.k = on;
    }
    last = re.lastIndex;
  }
  push(line.slice(last));
  return segs;
}

export function layoutMText(ent, style) {
  const fr = mtextFrame(ent, style);
  const { p, cs, sn, x, y } = fr;
  const { h, wf, tan } = p;
  const out = { strokes: [], fills: [] };
  const fmt = { hf: 1, u: false, o: false, k: false };
  const colW = fr.cols ? fr.colW : fr.frameW;
  for (let i = 0; i < fr.n; i++) {
    const col = fr.cols ? Math.floor(i / fr.linesPerCol) : 0;
    const row = fr.cols ? i % fr.linesPerCol : i;
    const lx = fr.left + col * (fr.colW + fr.gutter) + fr.fx * (colW - fr.widths[i] * h * wf);
    const ly = fr.top - h - row * fr.pitch;
    let cum = 0;
    for (const seg of mtextRuns(fr.texts[i], fmt, h)) {
      const hs = h * seg.hf;
      const a = cs * hs * wf,
        b = sn * hs * wf,
        c = (cs * tan - sn) * hs,
        d = (sn * tan + cs) * hs;
      const lxSeg = lx + cum;
      const ox = x + cs * lxSeg - sn * ly,
        oy = y + sn * lxSeg + cs * ly;
      emit(seg.text, p.mono, a, b, c, d, ox, oy, out);
      const segW = measureText(seg.text, hs, wf, p.mono ? 'mono' : 'sans');
      for (const [kind, on] of [
        ['u', seg.u],
        ['o', seg.o],
        ['k', seg.k],
      ]) {
        if (!on) continue;
        const v = DECOR_Y[kind];
        out.strokes.push([ox + c * v, oy + d * v, ox + c * v + cs * segW, oy + d * v + sn * segW]);
      }
      cum += segW;
    }
  }
  return { strokes: out.strokes, fills: out.fills, box: fr.box, lines: fr.n };
}

/**
 * Each line of an 'mtext' entity as single-line text placement:
 * [{ value, x, y, halign }], (x, y) being the alignment point on the line's
 * baseline. Laying these out as 'text' reproduces layoutMText's strokes.
 */
export function mtextLines(ent, style) {
  const fr = mtextFrame(ent, style);
  const halign = fr.fx === 0.5 ? 'center' : fr.fx === 1 ? 'right' : 'left';
  const colW = fr.cols ? fr.colW : fr.frameW;
  return fr.texts.map((value, i) => {
    const col = fr.cols ? Math.floor(i / fr.linesPerCol) : 0;
    const row = fr.cols ? i % fr.linesPerCol : i;
    const lx = fr.left + col * (fr.colW + fr.gutter) + fr.fx * colW;
    const ly = fr.top - fr.p.h - row * fr.pitch;
    return { value, x: fr.x + fr.cs * lx - fr.sn * ly, y: fr.y + fr.sn * lx + fr.cs * ly, halign };
  });
}

/** Axis-aligned [minX, minY, maxX, maxY] of a flat point list. */
function extent(pts) {
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (let i = 0; i < pts.length; i += 2) {
    const px = pts[i],
      py = pts[i + 1];
    if (px < x0) x0 = px;
    if (px > x1) x1 = px;
    if (py < y0) y0 = py;
    if (py > y1) y1 = py;
  }
  return [x0, y0, x1, y1];
}

/**
 * Quick bounds [minX, minY, maxX, maxY] of a 'text' or 'mtext' entity from
 * its box, without building strokes.
 */
export function textBounds(ent, style) {
  return extent(ent.type === 'mtext' ? mtextFrame(ent, style).box : textFrame(ent, style).box);
}
