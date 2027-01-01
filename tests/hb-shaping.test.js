import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { layoutText, layoutMText, measureText } from '../src/core/text/layout.js';
import { ADVANCES, glyphIndex } from '../src/core/text/font.js';
import { installArabicFont, installLatinFont } from '../src/core/text/arabic-font.js';
import { loadHarfBuzz, shapeRun, shapingReady } from '../src/core/text/shaping.js';

const text = (value, extra = {}) => ({ type: 'text', value, x: 0, y: 0, h: 10, rot: 0, halign: 'left', valign: 'bottom', ...extra });

describe('HarfBuzz shaping in layout', () => {
  beforeAll(async () => {
    const ab = (p) => { const b = readFileSync(p); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
    expect(await installArabicFont(ab('public/fonts/AmiriArabic.ttf'))).toBe(true);
    expect(await installLatinFont(ab('public/fonts/ArimoLatin.ttf'))).toBe(true);
    expect(await loadHarfBuzz()).toBe(true);
    expect(shapingReady()).toBe(true);
  });

  it('uses HarfBuzz advances for Arabic, ligatures and marks', () => {
    for (const s of ['سلام', 'مهدي', 'عليكم', 'بَّ', 'لا']) {
      const lay = layoutText(text(s));
      expect(measureText(s, 10)).toBeCloseTo(shapeRun('arabic', s, { dir: 'rtl' }).width * 10, 6);
      expect(lay.strokes).toHaveLength(0);
      expect(lay.fills.length).toBeGreaterThan(0);
      expect(lay.box[2] - lay.box[0]).toBeCloseTo(measureText(s, 10), 6);
    }
  });

  it('uses HarfBuzz advances for Latin kerning and ligatures', () => {
    for (const s of ['AV', 'Office', 'Hello', 'To']) {
      expect(measureText(s, 10)).toBeCloseTo(shapeRun('latin', s, { dir: 'ltr' }).width * 10, 6);
    }
    // Kerning matters in "AV": it is narrower than the sum of its glyphs.
    const a = measureText('A', 10) + measureText('V', 10);
    expect(measureText('AV', 10)).toBeLessThan(a - 0.5);
  });

  it('places combining marks with HarfBuzz GPOS offsets', () => {
    const { fills } = layoutText(text('بَّ'));
    expect(fills).toHaveLength(3);
    const topOf = (rings) => Math.max(...rings.flat().filter((_, i) => i % 2 === 1));
    const baseTop = topOf(fills[2]);
    expect(topOf(fills[0])).toBeGreaterThan(baseTop);
    expect(topOf(fills[1])).toBeGreaterThan(baseTop);
    // The base glyph comes last in visual order (RTL), with marks before it.
    expect(measureText('بَّ', 10)).toBeCloseTo(measureText('ب', 10), 6);
  });

  it('shapes mixed Arabic, Latin and numbers in bidi order', () => {
    for (const s of ['اسمي Ali.', 'مرحبا (عالم)', 'سعر 3.14 دينار', 'نسبة 50%', 'مهدي CAD 2026 — تصميم']) {
      const lay = layoutText(text(s));
      expect(lay.strokes).toHaveLength(0);
      expect(lay.fills.length).toBeGreaterThan(0);
      const w = measureText(s, 10);
      expect(lay.box[2] - lay.box[0]).toBeCloseTo(w, 6);
      // Every glyph stays inside the box (generous margin for Amiri ink).
      const xs = lay.fills.flat(2).filter((_, i) => i % 2 === 0);
      const ys = lay.fills.flat(2).filter((_, i) => i % 2 === 1);
      expect(Math.min(...xs)).toBeGreaterThan(lay.box[0] - 10);
      expect(Math.max(...xs)).toBeLessThan(lay.box[2] + 10);
      expect(Math.min(...ys)).toBeGreaterThan(lay.box[1] - 15);
      expect(Math.max(...ys)).toBeLessThan(lay.box[5] + 15);
    }
    // "Ali." alone: the trailing period resolves to the RTL base, so it is
    // its own RTL run after the Latin word.
    const parts = shapeRun('arabic', 'اسمي', { dir: 'rtl' }).width + shapeRun('latin', 'Ali', { dir: 'ltr' }).width + shapeRun('latin', ' ', { dir: 'rtl' }).width + shapeRun('latin', '.', { dir: 'rtl' }).width;
    expect(measureText('اسمي Ali.', 10)).toBeCloseTo(parts * 10, 5);
  });

  it('uses UAX#9 bidi runs matching the DOM editor', () => {
    // W7: after Latin, the digits of "2026" become L, so "Ali. 2026" is one
    // LTR run (the browser editor shows exactly this).
    const w1 = (shapeRun('arabic', 'اسمي', { dir: 'rtl' }).width + shapeRun('latin', ' ', { dir: 'rtl' }).width + shapeRun('latin', 'Ali. 2026', { dir: 'ltr' }).width) * 10;
    expect(measureText('اسمي Ali. 2026', 10)).toBeCloseTo(w1, 5);
    // After Arabic, digits are AN and a trailing % resolves to the RTL base:
    // visually "%50" then the word, the same as the browser's bidi.
    const w2 = (shapeRun('arabic', 'نسبة', { dir: 'rtl' }).width + shapeRun('latin', ' ', { dir: 'rtl' }).width + shapeRun('latin', '50', { dir: 'ltr' }).width + shapeRun('latin', '%', { dir: 'rtl' }).width) * 10;
    expect(measureText('نسبة 50%', 10)).toBeCloseTo(w2, 5);
    const lay = layoutText(text('نسبة 50%'));
    const minX = (f) => Math.min(...f.flat().filter((_, i) => i % 2 === 0));
    const maxX = (f) => Math.max(...f.flat().filter((_, i) => i % 2 === 0));
    // Visual left-to-right: "%", "50", then the Arabic word.
    expect(lay.fills).toHaveLength(7);
    expect(maxX(lay.fills[0])).toBeLessThan(minX(lay.fills[1]));
    expect(maxX(lay.fills[2])).toBeLessThan(minX(lay.fills[3]));
  });

  it('keeps RTL brackets inside the mixed run (HarfBuzz mirrors them)', () => {
    const w = (shapeRun('arabic', 'مرحبا', { dir: 'rtl' }).width + shapeRun('latin', ' (', { dir: 'rtl' }).width + shapeRun('arabic', 'عالم', { dir: 'rtl' }).width + shapeRun('latin', ')', { dir: 'rtl' }).width) * 10;
    expect(measureText('مرحبا (عالم)', 10)).toBeCloseTo(w, 5);
    const lay = layoutText(text('مرحبا (عالم)'));
    expect(lay.fills).toHaveLength(11);
    expect(lay.strokes).toHaveLength(0);
  });

  it('keeps mono on stroke glyphs even when HarfBuzz is ready', () => {
    const lay = layoutText(text('Hello'), 'mono');
    expect(lay.fills).toHaveLength(0);
    expect(lay.strokes.length).toBeGreaterThan(0);
  });

  it('falls back to strokes for symbols neither font has', () => {
    const lay = layoutText(text('⌀20'));
    expect(lay.strokes.length).toBeGreaterThan(0);
    expect(lay.fills.length).toBeGreaterThan(0);
    expect(measureText('⌀20', 10)).toBeCloseTo(measureText('20', 10) + 10 * ADVANCES[glyphIndex(0x2300)], 6);
  });

  it('wraps long Arabic words without losing marks or glyphs', () => {
    const ent = { type: 'mtext', value: 'مهدي كاد جامعة الصفوة', x: 0, y: 0, h: 10, rot: 0, width: 30, attach: 'tl' };
    const { fills, lines } = layoutMText(ent);
    expect(lines).toBeGreaterThan(1);
    expect(fills.length).toBeGreaterThan(5);
    for (const rings of fills) for (const ring of rings) expect(ring.every((v) => Number.isFinite(v))).toBe(true);
  });

  it('wraps mixed Arabic/Latin/numbers and keeps every contour finite', () => {
    const ent = { type: 'mtext', value: 'اسمي Ali. 2026\nVerify 50% today', x: 0, y: 0, h: 10, rot: 0, width: 55, attach: 'tl' };
    const { fills, lines, box } = layoutMText(ent);
    expect(lines).toBeGreaterThanOrEqual(2);
    expect(fills.length).toBeGreaterThan(8);
    expect(box.every((v) => Number.isFinite(v))).toBe(true);
    for (const rings of fills) for (const ring of rings) expect(ring.every((v) => Number.isFinite(v))).toBe(true);
  });
});
