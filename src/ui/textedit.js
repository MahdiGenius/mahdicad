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

// Arimo (and Arial) metrics: cap height and ascent as fractions of the em.
// A CSS font size whose cap height matches the text height on screen is
// therefore capPx / CAP_RATIO.
const CAP_RATIO = 1409 / 2048;
const ASCENT_RATIO = 1854 / 2048;

// Register the bundled outline fonts as browser fonts too, so the editor box
// shows the same letters the drawing will. Same files the PWA already caches.
let fontsReady = false;
function ensureEditorFonts() {
  if (fontsReady) return;
  fontsReady = true;
  try {
    if (typeof FontFace === 'undefined' || !document.fonts?.add) return;
    const base = import.meta.env?.BASE_URL || './';
    const url = (p) => `${base.endsWith('/') ? base : `${base}/`}${p}`;
    for (const [family, file] of [
      ['MahdiArimo', 'fonts/ArimoLatin.ttf'],
      ['MahdiAmiri', 'fonts/AmiriArabic.ttf'],
    ]) {
      const face = new FontFace(family, `url(${url(file)})`);
      document.fonts.add(face);
      face.load().catch(() => {});
    }
  } catch {
    /* the system fallback stack in the field font still works */
  }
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
    const field = opts.multiline
      ? h('textarea.te-field', { rows: 1, 'aria-label': 'Text', spellcheck: 'true', dir: 'auto' })
      : h('input.te-field', { type: 'text', 'aria-label': 'Text', spellcheck: 'true', autocomplete: 'off', dir: 'auto' });
    field.value = opts.initial ?? '';
    field.style.fontFamily =
      opts.font === 'mono'
        ? "ui-monospace, 'Cascadia Mono', Consolas, Menlo, monospace, 'MahdiAmiri', 'MahdiArimo'"
        : "'MahdiArimo', 'MahdiAmiri', Arial, 'Helvetica Neue', sans-serif";
    const el = h('div.text-editor', { role: 'dialog', 'aria-label': opts.multiline ? 'Multiline text' : 'Text' }, field);
    app.shell.canvasWrap.append(el);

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
      // Local box size: divide the width by the width factor so the affine
      // below stretches the typed glyphs exactly like layout stretches them.
      const wf = wfFor(field.value);
      let w0 = Math.max(wFull / wf, 0.6 * capPx);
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
      const a = (bx.x / (wFull >= 1e-9 ? wFull / wf : w0)) * k;
      const b = (bx.y / (wFull >= 1e-9 ? wFull / wf : w0)) * k;
      const c = (by.x / (hFull >= 1e-9 ? hFull : h0)) * k;
      const d = (by.y / (hFull >= 1e-9 ? hFull : h0)) * k;
      el.style.width = `${Math.max(1, w0)}px`;
      el.style.height = `${Math.max(1, h0)}px`;
      el.style.transform = `matrix(${a}, ${b}, ${c}, ${d}, ${tl.x}, ${tl.y})`;
      // Baseline: sits one cap height below the box top, like the real text.
      // The field is shifted up by the difference (and grown downward) so the
      // font's ascent box does not push the letters below their baseline.
      const ascentPx = ASCENT_RATIO * fontPx;
      const pitchPx = LINE_PITCH * capPx * lineSpacing;
      let marginTop;
      if (opts.multiline) {
        field.style.lineHeight = `${pitchPx}px`;
        marginTop = capPx - ((pitchPx - fontPx) / 2 + ascentPx);
      } else {
        field.style.lineHeight = `${fontPx}px`;
        marginTop = capPx - ascentPx;
      }
      field.style.fontSize = `${fontPx}px`;
      field.style.marginTop = `${marginTop}px`;
      field.style.height = `${h0 - marginTop + 0.35 * fontPx}px`;
    };
    place();
    // The canvas gets shorter when an on-screen keyboard opens (and when the
    // window is resized): the editor moves with it instead of ending up below
    // the edge with the keyboard over it.
    const resized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    resized?.observe(app.shell.canvasWrap);
    // Font faces arriving change the metrics the field was sized with.
    try {
      document.fonts?.ready?.then?.(() => place());
    } catch {
      /* ignore */
    }
    const teardown = () => {
      el.remove();
      resized?.disconnect();
      clearTimeout(timer);
      window.removeEventListener('pointerdown', outside, true);
      if (this.current === handle) this.current = null;
    };
    const finish = (value) => {
      if (done) return;
      done = true;
      teardown();
      app.focusCanvas?.();
      opts.onDone(value);
    };
    const outside = (e) => {
      if (el.contains(e.target)) return;
      // Clicking the canvas finishes the text, like pressing Enter.
      if (e.target === app.shell.overlay) {
        e.stopPropagation();
        e.preventDefault();
        finish(field.value);
      }
    };
    const onFieldInput = () => {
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
        // Stay in the box: there is nowhere else useful to tab to while typing.
        e.preventDefault();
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
      if (opts.initial) field.select?.();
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
