// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { TextEditor } from '../src/ui/textedit.js';

globalThis.requestAnimationFrame ??= (cb) => setTimeout(cb, 0);

// A box 10 world units wide per character and 5 tall; the camera is 2 px per
// world unit, so a 5-high text has a 10 px cap height on screen.
const boxFor = (v) => {
  const w = Math.max(0, (v || '').length) * 10;
  return [0, 0, w, 0, w, 5, 0, 5];
};

function openEditor(opts = {}, camOpts = {}) {
  const canvasWrap = document.createElement('div');
  canvasWrap.getBoundingClientRect = () => ({ left: 0, top: 0, width: 390, height: 700 });
  const overlay = document.createElement('canvas');
  canvasWrap.append(overlay);
  document.body.append(canvasWrap);
  const at = camOpts.at ?? { x: 10, y: 100 };
  const app = {
    shell: { canvasWrap, overlay },
    camera: {
      scale: 2,
      toScreen: (x, y) => ({ x: at.x + x * 2, y: at.y - y * 2 }),
    },
    focusCanvas: () => {},
  };
  const done = [];
  const changes = [];
  new TextEditor(app).open({
    anchor: { x: 0, y: 0 },
    height: 5,
    boxFor,
    onChange: (v) => changes.push(v),
    onDone: (v) => done.push(v),
    ...opts,
  });
  const field = canvasWrap.querySelector('.te-field');
  const key = (k, extra = {}) =>
    field.dispatchEvent(
      new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...extra }),
    );
  const el = canvasWrap.querySelector('.text-editor');
  const matrix = () =>
    el.style.transform
      .match(/matrix\(([^)]+)\)/)[1]
      .split(',')
      .map((n) => parseFloat(n));
  return { el, field, key, done, changes, matrix, at };
}

describe('in-place text editor', () => {
  it('finishes on Enter and cancels on Escape', () => {
    const a = openEditor();
    a.field.value = 'Hello';
    a.key('Enter');
    expect(a.done).toEqual(['Hello']);
    const b = openEditor();
    b.key('Escape');
    expect(b.done).toEqual([null]);
  });

  it('leaves Enter and Escape to an IME that is composing', () => {
    const a = openEditor();
    a.field.value = 'にほん';
    a.key('Enter', { isComposing: true });
    a.key('Escape', { isComposing: true });
    a.key('Enter', { keyCode: 229 });
    expect(a.done).toEqual([]);
    a.key('Enter');
    expect(a.done).toEqual(['にほん']);
  });

  it('sits on the drawing at the insertion point, sized like the text', () => {
    const { el, field, matrix } = openEditor({ initial: 'abcd' });
    // TL at screen (10, 90); baseline runs +x, box down is +y on screen, so
    // the typed glyphs stand upright on the drawing.
    expect(matrix()).toEqual([1, 0, 0, 1, 10, 90]);
    expect(el.style.width).toBe('80px'); // 40 world units at 2 px each
    expect(el.style.height).toBe('13px'); // descender..cap: 1.3 heights at 10 px
    // Font size whose cap height is the 10 px text height (Arimo cap ratio).
    expect(parseFloat(field.style.fontSize)).toBeCloseTo(10 / (1409 / 2048), 3);
    // No floating panel furniture: the box is the editor.
    expect(el.querySelector('.te-bar')).toBeNull();
    expect(el.querySelector('button')).toBeNull();
  });

  it('turns with the text box', () => {
    const { matrix } = openEditor({
      initial: 'ab',
      boxFor: () => [0, 0, 0, 20, -20, 20, -20, 0],
    });
    expect(matrix()).toEqual([0, -1, 1, 0, -30, 100]);
  });

  it('grows while typing and reports each change', () => {
    const a = openEditor();
    expect(a.el.style.width).toBe('6px'); // empty: minimum 0.6 heights wide
    a.field.value = 'abcd';
    a.field.dispatchEvent(new Event('input', { bubbles: true }));
    expect(a.changes).toEqual(['abcd']);
    expect(a.el.style.width).toBe('80px');
    a.key('Escape');
  });

  it('stays anchored at an off-screen insertion point', () => {
    const { matrix } = openEditor({ initial: 'ab' }, { at: { x: -200, y: -80 } });
    expect(matrix()[4]).toBe(-200);
    expect(matrix()[5]).toBe(-90); // TL is one height (10 px) above BL
  });

  it('re-places when the canvas is resized (on-screen keyboard)', () => {
    const observers = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb) {
          this.cb = cb;
          this.targets = [];
          observers.push(this);
        }
        observe(t) {
          this.targets.push(t);
        }
        disconnect() {
          this.targets = [];
        }
      },
    );
    try {
      const a = openEditor({ initial: 'ab' });
      const watching = observers.find((o) => o.targets.includes(a.el.parentElement));
      expect(watching).toBeTruthy();
      a.at.x = 50;
      a.at.y = 300;
      watching.cb();
      expect(a.matrix()[4]).toBe(50);
      expect(a.matrix()[5]).toBe(290);
      a.key('Escape');
      expect(watching.targets).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('scales tiny text up to a readable editor size', () => {
    // Height 1 at 2 px/unit: a 2 px cap height, far below readable (and
    // below iOS's 16 px focus-zoom threshold).
    const { matrix, field } = openEditor({ initial: 'ab', height: 1 });
    const fontPx = 2 / (1409 / 2048);
    expect(parseFloat(field.style.fontSize)).toBeCloseTo(fontPx, 3);
    expect(matrix()[0]).toBeCloseTo(14 / fontPx, 3);
  });

  it('keeps a visible minimum width when zoomed far out', () => {
    const { el, matrix } = openEditor({ initial: '', height: 1, boxFor: () => [0, 0, 0, 0, 0, 5, 0, 5] });
    const fontPx = 2 / (1409 / 2048);
    const k = 14 / fontPx;
    // Rendered box is at least ~24 px wide instead of a 6 px sliver.
    expect(parseFloat(el.style.width)).toBeCloseTo(24 / k, 3);
    expect(matrix()[0]).toBeCloseTo(k, 3);
  });

  it('accepts a width factor that depends on the typed value', () => {
    const { el, matrix } = openEditor({
      initial: 'abcd',
      widthFactor: (v) => Math.max(1, v.length / 2),
    });
    // Box is 80 px wide on screen; at factor 2 the field is 40 px and the
    // affine stretches it back to the box.
    expect(el.style.width).toBe('40px');
    expect(matrix()[0]).toBe(2);
  });

  it('multiline finishes on Ctrl+Enter only', () => {
    const a = openEditor({ multiline: true });
    a.field.value = 'one\ntwo';
    a.key('Enter');
    expect(a.done).toEqual([]);
    a.key('Enter', { ctrlKey: true });
    expect(a.done).toEqual(['one\ntwo']);
  });
});
