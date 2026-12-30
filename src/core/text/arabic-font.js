/**
 * Bundled outline fonts (SIL OFL, subsets in public/fonts):
 *  - Arabic in Amiri: shaped glyphs are filled contours, not hand-drawn strokes.
 *  - Latin in Arimo: filled letters at true cap height, like TTF text in AutoCAD.
 * Both load lazily; until they arrive layout falls back to the stroke glyphs
 * in font.js per glyph.
 */
import { createOutlineFont } from './outline-font.js';

export const arabicOutline = createOutlineFont('fonts/AmiriArabic.ttf', (f) => (10 / 7) / f.unitsPerEm);
export const latinOutline = createOutlineFont('fonts/ArimoLatin.ttf', (f) => 1 / (f.tables?.os2?.sCapHeight || f.unitsPerEm * 0.716));

export const arabicFontLoaded = () => arabicOutline.loaded();
export const installArabicFont = (buffer) => arabicOutline.install(buffer);
export const loadArabicFont = (onReady) => arabicOutline.load(onReady);
export const getArabicGlyph = (cp) => arabicOutline.glyph(cp);

export const latinFontLoaded = () => latinOutline.loaded();
export const installLatinFont = (buffer) => latinOutline.install(buffer);
export const loadLatinFont = (onReady) => latinOutline.load(onReady);
export const getLatinGlyph = (cp) => latinOutline.glyph(cp);
