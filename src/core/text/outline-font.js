/**
 * Lazy-loaded outline (filled) fonts for text layout: Arabic in Amiri and
 * Latin in Arimo (both SIL OFL, complete fonts in public/fonts). Glyphs come
 * back as flattened contour rings in layout glyph units (x right, y up, origin
 * at the pen position on the baseline), ready to group into filled polygons.
 * Until a font arrives — or for code points it lacks — layout falls back to
 * the single-stroke glyphs in font.js.
 *
 * Glyphs can be fetched by code point (fallback layout) or by glyph id (the
 * HarfBuzz-shaped path in shaping.js), so contextual forms, ligatures and
 * mark positioning come from the font exactly as the browser renders them.
 */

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
 * One lazily loaded outline font.
 *   url    font file under public/
 *   scaleOf(font) -> glyph units per font unit (Amiri: (2048/1409)/upem so
 *                    both fonts share the editor's em; Latin: 1/capHeight)
 */
export function createOutlineFont(url, scaleOf) {
  let font = null;
  let buffer = null;
  let loadPromise = null;
  let scale = 0;
  let version = 0;
  const cache = new Map();
  const byId = new Map();
  const support = new Map();
  const NO_GLYPH = Object.freeze({ advance: 0, rings: [], top: 0, bottom: 0 });

  function buildGlyph(glyph) {
    // Blank glyphs (space, no-break space) still carry the font's advance, so
    // spacing matches the DOM editor exactly.
    let top = 0,
      bottom = 0;
    const rings = flattenPath(glyph.getPath(0, 0, font.unitsPerEm), scale);
    if (rings.length) {
      top = -Infinity;
      bottom = Infinity;
      for (const r of rings) {
        for (let i = 1; i < r.length; i += 2) {
          if (r[i] > top) top = r[i];
          if (r[i] < bottom) bottom = r[i];
        }
      }
    }
    return { advance: (glyph.advanceWidth || 0) * scale, rings, top, bottom };
  }

  async function install(buf) {
    try {
      const mod = await import('opentype.js');
      const parseFont = mod.parse || mod.default?.parse || mod['module.exports']?.parse;
      if (typeof parseFont !== 'function') throw new Error('opentype.js parse unavailable');
      const parsed = parseFont(buf);
      font = parsed;
      buffer = buf;
      scale = scaleOf(parsed);
      version++;
      cache.clear();
      byId.clear();
      support.clear();
      return true;
    } catch {
      font = null;
      buffer = null;
      return false;
    }
  }

  return {
    loaded: () => !!font,
    version: () => version,

    /** Parse and install font data (also the test hook). */
    install,

    /** Fetch the font once; calls onReady after a successful load. */
    load(onReady) {
      if (font) {
        onReady?.();
        return Promise.resolve(true);
      }
      if (!loadPromise) {
        loadPromise = (async () => {
          try {
            const res = await fetch(`${import.meta.env.BASE_URL || '/'}${url}`);
            if (!res.ok) return false;
            const ok = await install(await res.arrayBuffer());
            if (ok) onReady?.();
            return ok;
          } catch {
            return false;
          }
        })();
      }
      return loadPromise;
    },

    /** True when the font has a real (non-.notdef) glyph for a code point. */
    hasGlyph(cp) {
      if (!font) return false;
      if (support.has(cp)) return support.get(cp);
      let ok = false;
      try {
        ok = font.charToGlyphIndex(String.fromCodePoint(cp)) !== 0;
      } catch {
        ok = false;
      }
      support.set(cp, ok);
      return ok;
    },

    /** { advance, rings, top, bottom } in glyph units by code point, or null. */
    glyph(cp) {
      if (!font) return null;
      if (cache.has(cp)) return cache.get(cp);
      let entry = null;
      try {
        const g = font.charToGlyph(String.fromCodePoint(cp));
        if (g && g.index !== 0) entry = buildGlyph(g);
      } catch {
        entry = null;
      }
      cache.set(cp, entry);
      return entry;
    },

    /** { advance, rings, top, bottom } in glyph units by font glyph id, or null. */
    glyphById(gid) {
      if (!font || gid <= 0) return null;
      if (byId.has(gid)) return byId.get(gid);
      let entry = null;
      try {
        const g = font.glyphs.get(gid);
        if (g && g.index === gid) entry = buildGlyph(g);
      } catch {
        entry = null;
      }
      byId.set(gid, entry);
      return entry;
    },

    /** Raw font data HarfBuzz shapes with, or null before the font arrives. */
    shapingData() {
      if (!font || !buffer) return null;
      return { buffer, upem: font.unitsPerEm, scale };
    },

    /** A blank glyph entry (used for zero-width placeholders). */
    blank: NO_GLYPH,
  };
}
