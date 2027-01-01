/**
 * In-place text entry, like AutoCAD's: a box sits on the drawing at the
 * insertion point, turned and sheared exactly like the text being typed, and
 * the glyphs are typed straight into it. The canvas only carries the text
 * frame preview; the field itself shows the letters (in the same bundled
 * Arimo/Amiri fonts the drawing text is set in), so nothing draws twice.
 *
 * opts: { anchor {x,y} world, height, rot, multiline, width, widthFactor,
 *         oblique, halign, valign, attach, lineSpacing, font, style,
 *         boxFor(value) -> flat world box [BL, BR, TR, TL] | null,
 *         initial, onChange(value), onDone(value | null) }
 * Returns a handle with finish(), close(silent) and place().
 */
import { h } from './dom.js';
import { layoutText, layoutMText, LINE_PITCH } from '../core/text/layout.js';

// Arimo metrics (the first font in the editor stack, so it sets the line box):
// cap height, ascent and descent as fractions of the em. A CSS font size
// whose cap height matches the text height on screen is capPx / CAP_RATIO.
const CAP_RATIO = 1409 / 2048;
const ASCENT_RATIO = 1854 / 2048;
const DESCENT_RATIO = 434 / 2048;
// Chrome's line-box baseline sits slightly above the pure hhea-metric formula
// (measured: a quarter of Arimo's 67-unit line gap per em), so nudge the text
// down by that much to land on the drawing's baseline.
const BASELINE_NUDGE = 67 / 2048 / 4;

// Register the bundled outline fonts as browser fonts too, so the editor box
// shows the same letters the drawing will. Same files the PWA already caches
// (and the same ones the canvas layout parses), loaded when the app starts so
// the first editor already measures with them.
let fontsReady = false;
const editorFontLoads = [];
function ensureEditorFonts() {
  if (fontsReady) {
    return Promise.all(editorFontLoads);
  }
  fontsReady = true;
  try {
    if (typeof FontFace === 'undefined' || !document.fonts?.add) return Promise.resolve();
    const base = import.meta.env?.BASE_URL || './';
    const url = (p) => `${base.endsWith('/') ? base : `${base}/`}${p}`;
    for (const [family, file] of [
      ['MahdiArimo', 'fonts/ArimoLatin.ttf'],
      ['MahdiAmiri', 'fonts/AmiriArabic.ttf'],
    ]) {
      const face = new FontFace(family, `url(${url(file)})`);
      document.fonts.add(face);
      editorFontLoads.push(face.load().catch(() => {}));
    }
  } catch {
    /* the system fallback stack in the field font still works */
  }
  return Promise.all(editorFontLoads);
}

/** Warm up the DOM editor fonts (called when the app starts). */
export function preloadEditorFonts() {
  return ensureEditorFonts().then(() => document.fonts?.ready).catch(() => {});
}

/** Tangent basis of world angle rot on screen: (cos, -sin) along the baseline. */
function screenDir(rot, len) {
  return { x: Math.cos(rot) * len, y: -Math.sin(rot) * len };
}

export class TextEditor {
  constructor(app) {
    this.app = app;
    this.current = null;
  }

  open(opts) {
    this.current?.close(true);
    ensureEditorFonts();
    const app = this.app;
    const anchor = opts.anchor || { x: 0, y: 0 };
    const height = opts.height > 0 ? opts.height : 1;
    const rot = opts.rot || 0;
    // The width factor may depend on the value (TEXT Fit computes it from the
    // typed length), so it is resolved per placement rather than once here.
    const wfFor = (v) => {
      const w = typeof opts.widthFactor === 'function' ? opts.widthFactor(v) : opts.widthFactor;
      return w > 0 ? w : 1;
    };
    const lineSpacing = opts.lineSpacing > 0 ? opts.lineSpacing : 1;
    // Both single-line and multiline work in a textarea: its text starts at
    // the content top (an <input> would vertically centre it inside its box),
    // so the baseline can be placed on the drawing's baseline exactly.
    const field = opts.multiline
      ? h('textarea.te-field', { rows: 1, 'aria-label': 'Text', spellcheck: 'true', dir: 'auto' })
      : h('textarea.te-field.te-single', { rows: 1, wrap: 'off', 'aria-label': 'Text', spellcheck: 'true', dir: 'auto' });
    field.value = opts.multiline ? (opts.initial ?? '') : String(opts.initial ?? '').replace(/\r?\n/g, ' ');
    field.style.fontFamily =
      opts.font === 'mono'
        ? "'Cascadia Mono', Consolas, Menlo, 'MahdiAmiri', monospace, 'MahdiArimo'"
        : "'MahdiArimo', 'MahdiAmiri', Arial, 'Helvetica Neue', sans-serif";
    // Same ink colour as the text the drawing will show (layer/entity colour).
    // Without an explicit colour, match the canvas foreground (white on dark,
    // black on light) rather than the dimmer UI text colour.
    const themeFg = app.renderer?.theme?.fg;
    const canvasFg = Array.isArray(themeFg) ? `rgb(${themeFg.map((v) => Math.round(v)).join(',')})` : 'var(--fg)';
    field.style.color = opts.color || canvasFg;
    // Match the canvas layout exactly: both use the fonts' default OpenType
    // features (kerning, ligatures, Arabic joining), and lines align
    // physically like the drawing (left/center/right attachment), not by
    // flipping start/end for right-to-left text.
    if (opts.multiline) {
      const ax = (opts.attach || 'tl')[1];
      field.style.textAlign = ax === 'c' ? 'center' : ax === 'r' ? 'right' : 'left';
    } else {
      field.style.textAlign = opts.halign === 'center' ? 'center' : opts.halign === 'right' ? 'right' : 'left';
    }
    const el = h('div.text-editor', { role: 'dialog', 'aria-label': opts.multiline ? 'Multiline text' : 'Text' }, field);
    app.shell.canvasWrap.append(el);
    // Formatting for the selection (multiline only): the codes the layout
    // renders — underline/overline/strike toggles and height factors.
    const bar = opts.multiline ? h('div.te-format', { role: 'toolbar', 'aria-label': 'Text formatting' }) : null;
    if (bar) {
      const applyFmt = (kind) => {
        let s = field.selectionStart ?? 0,
          en = field.selectionEnd ?? s;
        if (s === en) {
          // No selection: take the word under the caret.
          const v = field.value;
          let a = s,
            b = s;
          while (a > 0 && !/\s/.test(v[a - 1])) a--;
          while (b < v.length && !/\s/.test(v[b])) b++;
          if (a === b) return;
          s = a;
          en = b;
        }
        const sel = field.value.slice(s, en);
        const wrap =
          kind === 'u' ? ['\\L', '\\l'] : kind === 'o' ? ['\\O', '\\o'] : kind === 'k' ? ['\\K', '\\k'] : kind === 'up' ? ['\\H1.5x;', '\\H1x;'] : ['\\H0.75x;', '\\H1x;'];
        field.setRangeText(`${wrap[0]}${sel}${wrap[1]}`, s, en, 'end');
        field.focus();
        field.setSelectionRange(s + wrap[0].length, s + wrap[0].length + sel.length);
        field.dispatchEvent(new Event('input', { bubbles: true }));
      };
      for (const [kind, label, title] of [
        ['u', 'U', 'Underline'],
        ['o', 'Over', 'Overline'],
        ['k', 'Strike', 'Strikethrough'],
        ['up', 'H+', 'Taller (1.5x)'],
        ['down', 'H−', 'Shorter (0.75x)'],
      ]) {
        const btn = h('button.btn.sm.ghost', { type: 'button', title, 'aria-label': title }, label);
        btn.addEventListener('mousedown', (e) => {
          e.preventDefault();
          applyFmt(kind);
        });
        bar.append(btn);
      }
      app.shell.canvasWrap.append(bar);
    }

    // World box [BL, BR, TR, TL] for a value: the caller's layout when it can
    // supply one, otherwise a temporary entity laid out from the basic opts.
    const worldBox = (value) => {
      try {
        const b = opts.boxFor?.(value);
        if (b && b.length >= 8) return b;
      } catch {
        /* fall through to the temporary entity */
      }
      try {
        const ent = opts.multiline
          ? {
              type: 'mtext', x: anchor.x, y: anchor.y, h: height, rot, value, width: opts.width || 0,
              attach: opts.attach || 'tl', lineSpacing, widthFactor: wfFor(value), oblique: opts.oblique || 0,
            }
          : {
              type: 'text', x: anchor.x, y: anchor.y, h: height, rot, value,
              halign: opts.halign || 'left', valign: opts.valign || 'baseline',
              widthFactor: wfFor(value), oblique: opts.oblique || 0,
            };
        const lay = opts.multiline ? layoutMText(ent, opts.font) : layoutText(ent, opts.font);
        return lay.box;
      } catch {
        return null;
      }
    };

    let done = false;
    const place = () => {
      if (done) return;
      const cam = app.camera;
      const scale = cam?.scale > 0 ? cam.scale : 1;
      const toScreen = cam?.toScreen ? (x, y) => cam.toScreen(x, y) : (x, y) => ({ x, y });
      const box = worldBox(field.value);
      let bl, br, tl;
      if (box) {
        bl = toScreen(box[0], box[1]);
        br = toScreen(box[2], box[3]);
        tl = toScreen(box[6], box[7]);
      } else {
        // Minimum box at the anchor: 0.6 heights wide, descender..cap tall.
        const cs = Math.cos(rot),
          sn = Math.sin(rot);
        const corner = (lx, ly) => toScreen(anchor.x + cs * lx - sn * ly, anchor.y + sn * lx + cs * ly);
        bl = corner(0, -0.3 * height);
        br = corner(0.6 * height, -0.3 * height);
        tl = corner(0, height);
      }
      // The element's origin is the box's top-left corner and its local +y
      // runs from there down to the bottom-left: glyphs then stand upright
      // (mapping +y up instead would mirror them upside down).
      let bx = { x: br.x - bl.x, y: br.y - bl.y };
      let by = { x: bl.x - tl.x, y: bl.y - tl.y };
      const wFull = Math.hypot(bx.x, bx.y);
      const hFull = Math.hypot(by.x, by.y);
      // Cap height on screen: the text height, or (when it was not passed)
      // back out of the box, which spans descender..cap = 1.3 heights.
      const capPx = (opts.height > 0 ? opts.height : hFull > 0 ? hFull / (1.3 * scale) : 1) * scale;
      const fontPx = Math.max(1, capPx / CAP_RATIO);
      // Keep the editor readable, like AutoCAD's legible-size display: scale
      // the whole box up (or down) instead of changing the drawing's size.
      // Touch screens need 16 px so iOS does not zoom the page on focus.
      let k = 1;
      try {
        const coarse = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;
        if (fontPx < 16 && coarse) k = 16 / fontPx;
        else if (fontPx < 14) k = 14 / fontPx;
        else if (fontPx > 260) k = 260 / fontPx;
      } catch {
        /* keep k = 1 */
      }
      // Local box size: divide the width by the width factor so the affine
      // below stretches the typed glyphs exactly like layout stretches them.
      // Empty and zoomed far out, the box still gets a visible minimum width.
      const wf = wfFor(field.value);
      let w0 = Math.max(wFull / wf, 0.6 * capPx, k > 1 ? 24 / k : 0);
      let h0 = Math.max(hFull, 1.3 * capPx);
      if (wFull < 1e-9) bx = screenDir(rot, w0 * wf);
      if (hFull < 1e-9) by = { x: Math.sin(rot) * h0, y: Math.cos(rot) * h0 };
      // A single-line box running off the right edge shrinks its field (the
      // input then scrolls to the caret) instead of moving the anchor. A
      // multiline box keeps the picked width and height: shrinking either
      // would rewrap the text differently from the drawing.
      let wrapW = Infinity;
      try {
        const r = app.shell.canvasWrap.getBoundingClientRect();
        if (r.width > 0) wrapW = r.width;
      } catch {
        /* unbounded */
      }
      if (!opts.multiline) {
        const rightEdge = Math.max(tl.x + bx.x + by.x, tl.x + by.x);
        if (bx.x > 0 && rightEdge > wrapW - 4 && rightEdge - bx.x < wrapW - 4) w0 *= Math.max(0.15, Math.min(1, (wrapW - 4 - (rightEdge - bx.x)) / bx.x));
        else if (bx.x < 0 && rightEdge < 4 && rightEdge - bx.x > 4) w0 *= Math.max(0.15, Math.min(1, (4 - (rightEdge - bx.x)) / bx.x));
      }
      const a = (bx.x / (wFull >= 1e-9 ? wFull / wf : w0)) * k;
      const b = (bx.y / (wFull >= 1e-9 ? wFull / wf : w0)) * k;
      const c = (by.x / (hFull >= 1e-9 ? hFull : h0)) * k;
      const d = (by.y / (hFull >= 1e-9 ? hFull : h0)) * k;
      el.style.width = `${Math.max(1, w0)}px`;
      el.style.height = `${Math.max(1, h0)}px`;
      el.style.transform = `matrix(${a}, ${b}, ${c}, ${d}, ${tl.x}, ${tl.y})`;
      // Baseline: sits one cap height below the box top, like the real text.
      // In a CSS line box the baseline is at
      //   ascent + (lineHeight - (ascent + descent)) / 2
      // from the content top. The field is tall with padding (its border box
      // starts well above the box) so Amiri's tall marks and deep descenders
      // are never clipped while the first baseline lands exactly on the
      // drawing's baseline.
      const ascentPx = ASCENT_RATIO * fontPx;
      const pitchPx = LINE_PITCH * capPx * lineSpacing;
      const lineHeightPx = opts.multiline ? pitchPx : fontPx;
      const baselinePx = (lineHeightPx - (ASCENT_RATIO + DESCENT_RATIO) * fontPx) / 2 + ascentPx;
      const contentTop = capPx - baselinePx + BASELINE_NUDGE * fontPx;
      const fieldTop = -1.2 * fontPx;
      field.style.lineHeight = `${lineHeightPx}px`;
      field.style.fontSize = `${fontPx}px`;
      field.style.marginTop = `${fieldTop}px`;
      field.style.paddingTop = `${Math.max(0, contentTop - fieldTop)}px`;
      field.style.height = `${h0 - fieldTop + 1.0 * fontPx}px`;
      if (bar) {
        // Sit above the box's top-left corner (below it when there is no room).
        const bw = 230;
        bar.style.left = `${Math.max(8, Math.min(tl.x, (Number.isFinite(wrapW) ? wrapW : tl.x + bw) - bw - 8))}px`;
        bar.style.top = `${tl.y - 40 >= 8 ? tl.y - 40 : bl.y + 10}px`;
      }
      const cols = opts.columns;
      if (opts.multiline && cols && typeof cols === 'object') {
        const cwid = cols.width > 0 ? cols.width : opts.width > 0 ? Math.max(0, opts.width - (cols.gutter || 0) * (Math.max(1, cols.count || 1) - 1)) / Math.max(1, cols.count || 1) : 0;
        if (cwid > 0) {
          field.style.columnWidth = `${(cwid * scale) / wf}px`;
          field.style.columnGap = `${((cols.gutter || 0) * scale) / wf}px`;
          field.style.columnCount = cols.mode === 'dynamic' ? 'auto' : `${Math.max(1, cols.count || 1)}`;
        }
      }
    };
    place();
    // The canvas gets shorter when an on-screen keyboard opens (and when the
    // window is resized): the editor moves with it instead of ending up below
    // the edge with the keyboard over it.
    const resized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    resized?.observe(app.shell.canvasWrap);
    // Font faces arriving change the metrics the field was sized with.
    for (const p of editorFontLoads) p.then(() => !done && place());
    try {
      document.fonts?.ready?.then?.(() => !done && place());
    } catch {
      /* ignore */
    }
    const teardown = () => {
      el.remove();
      bar?.remove();
      resized?.disconnect();
      clearTimeout(timer);
      window.removeEventListener('pointerdown', outside, true);
      if (this.current === handle) this.current = null;
    };
    // How the edit ended, for callers that care (TEXT sets: a canvas click
    // starts a new set there, Tab moves between sets).
    let pendingEnd = null;
    const finish = (value) => {
      if (done) return;
      done = true;
      teardown();
      app.focusCanvas?.();
      opts.onEnd?.(pendingEnd || { type: 'enter' });
      pendingEnd = null;
      opts.onDone(value);
    };
    const outside = (e) => {
      if (el.contains(e.target)) return;
      // Clicking the canvas finishes the text; the caller hears where.
      if (e.target === app.shell.overlay) {
        e.stopPropagation();
        e.preventDefault();
        try {
          const r = app.shell.canvasWrap.getBoundingClientRect();
          const w = app.camera?.toWorld?.(e.clientX - r.left, e.clientY - r.top);
          pendingEnd = w ? { type: 'click', x: w.x, y: w.y } : { type: 'click' };
        } catch {
          pendingEnd = { type: 'click' };
        }
        finish(field.value);
      }
    };
    const onFieldInput = () => {
      // A single-line TEXT set has no line breaks; keep pasted/dropped
      // newlines as spaces so the field matches the drawing.
      if (!opts.multiline && /[\r\n]/.test(field.value)) {
        const s = field.selectionStart ?? field.value.length;
        const en = field.selectionEnd ?? s;
        field.value = field.value.replace(/\r?\n/g, ' ');
        try {
          field.setSelectionRange(s, en);
        } catch {
          /* ignore */
        }
      }
      place();
      opts.onChange?.(field.value);
    };
    field.addEventListener('input', onFieldInput);
    field.addEventListener('compositionend', place);
    // Escape works from anywhere in the editor.
    el.addEventListener('keydown', (e) => {
      e.stopPropagation();
      // Enter and Escape while an IME is composing belong to the IME.
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        finish(null);
      }
    });
    field.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Tab') {
        // With a caller listening (TEXT sets), Tab finishes this line and
        // moves to the next/previous set; otherwise stay in the box.
        e.preventDefault();
        if (typeof opts.onTab === 'function' || typeof opts.onEnd === 'function') {
          pendingEnd = { type: 'tab', dir: e.shiftKey ? -1 : 1 };
          finish(field.value);
        }
        return;
      }
      if (e.key === 'Enter' && (!opts.multiline || e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        finish(field.value);
      }
    });
    const timer = setTimeout(() => window.addEventListener('pointerdown', outside, true));
    requestAnimationFrame(() => {
      if (done) return;
      field.focus();
      if (opts.initial) {
        field.select?.();
        // Selecting a long single-line text scrolls the field to the caret at
        // the end; bring the logical start back into view instead, so editing
        // opens on the beginning of the text (like the drawing shows it).
        try {
          const rtl = getComputedStyle(field).direction === 'rtl';
          field.scrollLeft = rtl ? -(field.scrollWidth - field.clientWidth) : 0;
          field.scrollTop = 0;
        } catch {
          /* ignore */
        }
      }
    });
    if (opts.initial) opts.onChange?.(opts.initial);
    const handle = {
      /** Accept the text as typed (the Enter button / command line Enter). */
      finish: () => finish(field.value),
      close: (silent) => {
        if (done) return;
        done = true;
        teardown();
        if (!silent) app.focusCanvas?.();
      },
      place,
      field,
      el,
    };
    this.current = handle;
    return handle;
  }
}
