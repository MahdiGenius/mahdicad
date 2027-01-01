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
    // Arabic first: the whole line is right-to-left, so the Latin run sits on
    // the left and the space stays between the two runs (not at the far left).
    const rtl = shapeText('مرحبا ABC');
    expect(rtl.slice(0, 4)).toEqual([0x41, 0x42, 0x43, 0x20]);
    expect(rtl.at(-1)).toBe(arabForm(0x0645, 2));
  });

  it('keeps English words and numbers intact inside an Arabic line', () => {
    const mixed = shapeText('مرحبا 123 عالم');
    // The second Arabic word is on the left, the first on the right; the
    // number stays "123" left-to-right between them.
    expect(mixed[0]).toBe(arabForm(0x0645, 1)); // final م of عالم (leftmost)
    const d = mixed.indexOf(0x31);
    expect(mixed.slice(d, d + 3)).toEqual([0x31, 0x32, 0x33]);
    expect(mixed.at(-1)).toBe(arabForm(0x0645, 2)); // initial م of مرحبا (rightmost)
    // A Latin word and its trailing punctuation in an Arabic sentence:
    // "اسمي Ali." reads right-to-left as Arabic, then Ali., so "." is leftmost.
    const s = shapeText('اسمي Ali.');
    expect(s.slice(0, 5)).toEqual([0x2e, 0x41, 0x6c, 0x69, 0x20]);
  });

  it('keeps decimals and percent signs attached to their number', () => {
    const dec = shapeText('سعر 3.14 دينار');
    const d = dec.indexOf(0x33);
    expect(dec.slice(d, d + 4)).toEqual([0x33, 0x2e, 0x31, 0x34]);
    const pct = shapeText('نسبة 50%');
    const p = pct.indexOf(0x35);
    expect(pct.slice(p, p + 3)).toEqual([0x35, 0x30, 0x25]);
  });

  it('mirrors brackets in right-to-left runs', () => {
    // Latin inside brackets in an Arabic sentence keeps (Ali), not )Ali(.
    const a = shapeText('مرحبا (Ali)');
    expect(a.slice(0, 5)).toEqual([0x28, 0x41, 0x6c, 0x69, 0x29]);
    // Arabic inside brackets in an Arabic sentence: the whole "(عالم)" is on
    // the left, opening bracket on the left and closing on the right.
    const b = shapeText('مرحبا (عالم)');
    expect(b[0]).toBe(0x28);
    expect(b[5]).toBe(0x29);
    expect(b[6]).toBe(0x20);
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
    // U+FE8F (beh isolated) advance is 926 font units; one em is 1000 units
    // and equals 2048/1409 text heights (the shared DOM editor em).
    expect(measureText('ب', 10)).toBeCloseTo((926 * (2048 / 1409) * 10) / 1000, 6);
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

  it('uses the Latin space advance from Arimo, not the stroke fallback', () => {
    // Arimo space is 569 units at upem 2048 / cap height 1409.
    expect(measureText('a b', 10) - measureText('ab', 10)).toBeCloseTo((569 / 1409) * 10, 6);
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

  it('draws mixed Arabic, English and numbers as outlines with no fallback strokes', () => {
    const { strokes, fills } = layoutText(text('مهدي CAD 2026 — تصميم'));
    expect(strokes).toHaveLength(0);
    expect(fills.length).toBeGreaterThan(10);
  });

  it('covers every Arabic letter form, mark, digit and punctuation with Amiri', () => {
    const amiri = [
      'أبتثجحخدذرزسشصضطظعغفقكلمنهوي',
      'ءآأؤإئابةتثجحخدذرزسشصضطظعغفقكلمنهوىي',
      'ًٌٍَُِّْٰ',
      '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹',
      '،؛؟٪٫٬',
      'لا لأ لإ لآ',
    ];
    for (const value of amiri) {
      const { strokes, fills } = layoutText(text(value));
      expect(strokes, value).toHaveLength(0);
      expect(fills.length, value).toBeGreaterThan(0);
    }
  });

  it('covers Latin letters, digits, punctuation and symbols with Arimo', () => {
    const value = "The quick brown fox 0123456789 .,:;/()[]{}<>%°±×÷#@!?_-=+*&^~|$'";
    const { strokes, fills } = layoutText(text(value));
    expect(strokes).toHaveLength(0);
    expect(fills.length).toBeGreaterThan(50);
  });
});
