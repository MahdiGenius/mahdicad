// @vitest-environment jsdom
/**
 * Arabic text: shaping (joined forms, lam-alef, RTL paragraphs), combining
 * marks with zero advance, and layout through the stroke font. Before this,
 * every Arabic character fell back to the hollow box glyph.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { layoutText, layoutMText, measureText, shapeText } from '../src/core/text/layout.js';
import { arabForm, LAM_ALEF_FINAL, LAM_ALEF_ISOL, hasGlyph } from '../src/core/text/font.js';
import { installArabicFont, installLatinFont } from '../src/core/text/arabic-font.js';

const text = (value, extra = {}) => ({ type: 'text', value, x: 0, y: 0, h: 10, rot: 0, halign: 'left', valign: 'bottom', ...extra });
const finite = (strokes) => strokes.every((s) => s.every((v) => Number.isFinite(v)));

describe('Arabic shaping', () => {
  it('every shaped code point of common Arabic words has a real glyph (no fallback boxes)', () => {
    for (const word of ['السلام عليكم', 'مهدي كاد', 'بسم الله الرحمن', 'جامعة الصفوة', 'هندسة الحاسوب', 'سنة ٢٠٢٦', 'لا إله إلا الله']) {
      for (const cp of shapeText(word)) expect(hasGlyph(cp), `${word} U+${cp.toString(16)}`).toBe(true);
    }
  });

  it('chooses joined forms and reverses the run for reading', () => {
    // بسم: beh initial, seen medial, meem final — visual order is the reverse.
    expect(shapeText('بسم')).toEqual([arabForm(0x0645, 1), arabForm(0x0633, 3), arabForm(0x0628, 2)]);
    // مهدي: meem initial, heh medial, dal final (does not join forward), yeh isolated.
    expect(shapeText('مهدي')).toEqual([arabForm(0x064a, 0), arabForm(0x062f, 1), arabForm(0x0647, 3), arabForm(0x0645, 2)]);
  });

  it('joins lam-alef into one ligature glyph', () => {
    expect(shapeText('لا')).toEqual([LAM_ALEF_ISOL]);
    // سلام: seen initial, lam-alef final (preceded by a joining letter), meem isolated.
    expect(shapeText('سلام')).toEqual([arabForm(0x0645, 0), LAM_ALEF_FINAL, arabForm(0x0633, 2)]);
  });

  it('paragraph direction follows the first strong character', () => {
    // Latin first: sentence stays left-to-right, the Arabic run reverses inside it.
    const ltr = shapeText('ABC مرحبا');
    expect(ltr.slice(0, 4)).toEqual([0x41, 0x42, 0x43, 0x20]);
    expect(ltr.at(-1)).toBe(arabForm(0x0645, 2));
    // Arabic first: the whole line is right-to-left, Latin trails on the left reading order.
    const rtl = shapeText('مرحبا ABC');
    expect(rtl.slice(0, 4)).toEqual([0x20, 0x41, 0x42, 0x43]);
    expect(rtl.at(-1)).toBe(arabForm(0x0645, 2));
  });

  it('combining marks ride along with zero advance', () => {
    expect(measureText('بّ', 10)).toBeCloseTo(measureText('ب', 10), 12);
    const withMarks = layoutText(text('بَّسْمِ'));
    const plain = layoutText(text('بسم'));
    expect(withMarks.strokes.length).toBeGreaterThan(plain.strokes.length);
    expect(finite(withMarks.strokes)).toBe(true);
    // Shaping is idempotent over its own output (word wrap re-shapes pieces).
    const once = shapeText('السلام');
    const twice = shapeText(String.fromCodePoint(...once));
    expect(twice).toEqual(once);
  });

  it('leaves Latin text untouched', () => {
    expect(shapeText('Hello')).toEqual([72, 101, 108, 108, 111]);
    expect(layoutText(text('Hi')).strokes).toHaveLength(5);
  });
});

describe('Arabic layout', () => {
  it('lays out a word inside its measured box', () => {
    const ent = text('مهدي كاد');
    const { strokes, box } = layoutText(ent);
    expect(strokes.length).toBeGreaterThan(10);
    expect(finite(strokes)).toBe(true);
    const w = measureText('مهدي كاد', 10);
    expect(Math.abs(box[2] - box[0])).toBeCloseTo(w, 6);
    const xs = strokes.flat().filter((_, i) => i % 2 === 0);
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(box[0] - 3);
    expect(Math.max(...xs)).toBeLessThanOrEqual(box[2] + 3);
  });

  it('right alignment accounts for the shaped width', () => {
    const left = layoutText(text('سلام', { halign: 'left' }));
    const right = layoutText(text('سلام', { halign: 'right', x: 100 }));
    const span = (lay) => {
      const xs = lay.strokes.flat().filter((_, i) => i % 2 === 0);
      return [Math.min(...xs), Math.max(...xs)];
    };
    const [l0, l1] = span(left);
    const [r0, r1] = span(right);
    expect(r1 - r0).toBeCloseTo(l1 - l0, 6);
    // Ink stops one right-side bearing (0.12 units x h=10) short of 100.
    expect(r1).toBeGreaterThan(97.5);
    expect(r1).toBeLessThanOrEqual(100.01);
  });

  it('wraps Arabic MTEXT over lines without losing glyphs (stroke fallback)', () => {
    const ent = { type: 'mtext', value: 'مهدي كاد جامعة الصفوة', x: 0, y: 0, h: 10, rot: 0, width: 30, attach: 'tl' };
    const { strokes, lines } = layoutMText(ent);
    expect(lines).toBeGreaterThan(1);
    expect(strokes.length).toBeGreaterThan(10);
    expect(finite(strokes)).toBe(true);
  });
});

describe('Arabic outline font (Amiri)', () => {
  beforeAll(async () => {
    const buf = readFileSync('public/fonts/AmiriArabic.ttf');
    expect(await installArabicFont(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength))).toBe(true);
  });

  it('draws Arabic as filled contours with no stroke fallback for pure Arabic', () => {
    const { strokes, fills } = layoutText(text('سلام'));
    expect(fills).toHaveLength(3); // seen initial, lam-alef final, meem isolated
    expect(strokes).toHaveLength(0);
    for (const rings of fills) {
      expect(rings.length).toBeGreaterThan(0);
      for (const ring of rings) {
        expect(ring.length).toBeGreaterThanOrEqual(6);
        expect(ring.every((v) => Number.isFinite(v))).toBe(true);
      }
    }
  });

  it('measures with the font advances', () => {
    // U+FE8F (beh isolated) advance is 926 font units; 1 glyph unit = 0.7 em = 700 units.
    expect(measureText('ب', 10)).toBeCloseTo((926 / 700) * 10, 6);
  });

  it('places combining marks above their base glyph', () => {
    const { fills } = layoutText(text('بَّ'));
    // Visual order puts the marks before the beh: [fatha, shadda, beh].
    expect(fills.length).toBeGreaterThanOrEqual(3);
    const topOf = (rings) => Math.max(...rings.flat().filter((_, i) => i % 2 === 1));
    const baseTop = topOf(fills.at(-1));
    expect(topOf(fills[0])).toBeGreaterThan(baseTop);
    expect(topOf(fills[1])).toBeGreaterThan(baseTop);
  });

  it('lays out Arabic MTEXT as fills inside the frame', () => {
    const ent = { type: 'mtext', value: 'مهدي كاد\nجامعة الصفوة', x: 0, y: 0, h: 10, rot: 0, width: 60, attach: 'tl' };
    const { fills, lines, box } = layoutMText(ent);
    expect(lines).toBeGreaterThanOrEqual(2);
    expect(fills.length).toBeGreaterThan(5);
    for (const rings of fills) for (const ring of rings) expect(ring.every((v) => Number.isFinite(v))).toBe(true);
    expect(box).toHaveLength(8);
  });
});

describe('Latin outline font (Arimo)', () => {
  beforeAll(async () => {
    const buf = readFileSync('public/fonts/ArimoLatin.ttf');
    expect(await installLatinFont(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength))).toBe(true);
  });

  it('draws Latin as filled contours', () => {
    const { strokes, fills } = layoutText(text('Hello'));
    expect(fills.length).toBeGreaterThan(0);
    expect(strokes).toHaveLength(0);
    for (const rings of fills) for (const ring of rings) expect(ring.every((v) => Number.isFinite(v))).toBe(true);
  });

  it('measures H at true cap height', () => {
    // Arimo H advance is 1479 units with capHeight 1409: 1479/1409 glyph units.
    expect(measureText('H', 10)).toBeCloseTo((1479 / 1409) * 10, 4);
  });

  it('keeps the mono style on stroke glyphs', () => {
    const { strokes, fills } = layoutText(text('Hello'), 'mono');
    expect(fills).toHaveLength(0);
    expect(strokes.length).toBeGreaterThan(0);
  });

  it('falls back to strokes for symbols outside the subset', () => {
    // U+2300 (⌀) is not in the Latin subset: the stroke glyph still draws it.
    const { strokes } = layoutText(text('⌀'));
    expect(strokes.length).toBeGreaterThan(0);
  });
});
