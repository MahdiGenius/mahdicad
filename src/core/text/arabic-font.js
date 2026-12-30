/**
 * Arabic outline font (Amiri, SIL OFL — see public/fonts/OFL.txt), used for
 * shaped Arabic glyphs instead of the single-stroke font, whose hand-drawn
 * letterforms cannot stay regular. The font is a subset (~20 KB: Arabic
 * presentation forms, digits, marks, punctuation) loaded lazily on first use;
 * until it arrives (or if it fails) layout falls back to the stroke glyphs.
 *
 * Glyphs are returned in layout glyph units: font coordinates scaled so the
 * em is 10/7 units (a Latin cap height of 1 unit is ~0.7 em), x right, y up,
 * origin at the glyph's pen position on the baseline. Contours are flat
 * point lists per ring, ready to group into filled polygons.
 */

let font = null;
let loadPromise = null;
const cache = new Map();

export function arabicFontLoaded() {
  return !!font;
}

/** Parse and install font data (also the test hook). Returns true on success. */
export async function installArabicFont(buffer) {
  try {
    const { parse } = await import('opentype.js');
    font = parse(buffer);
    cache.clear();
    return !!font;
  } catch {
    font = null;
    return false;
  }
}

/** Fetch and install the bundled subset once; calls onReady after a successful load. */
export function loadArabicFont(onReady) {
  if (font) {
    onReady?.();
    return Promise.resolve(true);
  }
  if (!loadPromise) {
    loadPromise = (async () => {
      try {
        const url = `${import.meta.env.BASE_URL || '/'}fonts/AmiriArabic.ttf`;
        const res = await fetch(url);
        if (!res.ok) return false;
        const ok = await installArabicFont(await res.arrayBuffer());
        if (ok) onReady?.();
        return ok;
      } catch {
        return false;
      }
    })();
  }
  return loadPromise;
}

function flattenPath(path, scale) {
  const rings = [];
  let cur = null;
  let px = 0,
    py = 0;
  const push = (x, y) => cur.push(x * scale, -y * scale);
  const quad = (x1, y1, x, y) => {
    const steps = Math.max(4, Math.min(16, Math.ceil((Math.hypot(x1 - px, y1 - py) + Math.hypot(x - x1, y - y1)) / 40)));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps,
        u = 1 - t;
      push(u * u * px + 2 * u * t * x1 + t * t * x, u * u * py + 2 * u * t * y1 + t * t * y);
    }
  };
  const cubic = (x1, y1, x2, y2, x, y) => {
    const steps = 14;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps,
        u = 1 - t;
      push(
        u * u * u * px + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x,
        u * u * u * py + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y,
      );
    }
  };
  for (const c of path.commands) {
    if (c.type === 'M') {
      if (cur && cur.length >= 6) rings.push(cur);
      cur = [c.x * scale, -c.y * scale];
      px = c.x;
      py = c.y;
    } else if (!cur) {
      continue;
    } else if (c.type === 'L') {
      push(c.x, c.y);
      px = c.x;
      py = c.y;
    } else if (c.type === 'Q') {
      quad(c.x1, c.y1, c.x, c.y);
      px = c.x;
      py = c.y;
    } else if (c.type === 'C') {
      cubic(c.x1, c.y1, c.x2, c.y2, c.x, c.y);
      px = c.x;
      py = c.y;
    } else if (c.type === 'Z') {
      if (cur.length >= 6) rings.push(cur);
      cur = null;
    }
  }
  if (cur && cur.length >= 6) rings.push(cur);
  return rings;
}

/**
 * Outline glyph for a Unicode code point (presentation form, digit, mark…):
 * { advance, rings, top, bottom } in glyph units, or null when the font is
 * not loaded or has no such glyph.
 */
export function getArabicGlyph(cp) {
  if (!font) return null;
  if (cache.has(cp)) return cache.get(cp);
  let entry = null;
  try {
    const glyph = font.charToGlyph(String.fromCodePoint(cp));
    if (glyph && glyph.index !== 0) {
      const scale = (10 / 7) / font.unitsPerEm;
      const rings = flattenPath(glyph.getPath(0, 0, font.unitsPerEm), scale);
      if (rings.length) {
        let top = -Infinity,
          bottom = Infinity;
        for (const r of rings) {
          for (let i = 1; i < r.length; i += 2) {
            if (r[i] > top) top = r[i];
            if (r[i] < bottom) bottom = r[i];
          }
        }
        entry = { advance: glyph.advanceWidth * scale, rings, top, bottom };
      }
    }
  } catch {
    entry = null;
  }
  cache.set(cp, entry);
  return entry;
}
