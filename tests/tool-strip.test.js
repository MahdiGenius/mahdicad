// @vitest-environment jsdom
/**
 * Tool sheet tab strip on a narrow phone: when the six ribbon tabs do not fit
 * (Output is cut off at 390 px), the strip shows edge fades and a chevron hint,
 * scrolls the selected tab into view, and drops its resize listener on close.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { buildRegistry } from '../src/editor/commands/index.js';
import { DEFAULT_SETTINGS } from '../src/editor/editor.js';
import { toolSheet } from '../src/ui/dialogs.js';
import { PHONE_TABS, tabOverflow } from '../src/ui/phone-tools.js';

const originalScrollIntoView = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
let scrolled = [];

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
  };
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    configurable: true,
    writable: true,
    value(opts) {
      scrolled.push({ el: this, opts });
    },
  });
});

afterAll(() => {
  if (originalScrollIntoView) Object.defineProperty(Element.prototype, 'scrollIntoView', originalScrollIntoView);
  else delete Element.prototype.scrollIntoView;
});

afterEach(() => {
  document.querySelectorAll('dialog').forEach((d) => d.remove());
  scrolled = [];
});

function makeApp() {
  const settings = { ...DEFAULT_SETTINGS, showUcs: true, showCmdLine: true };
  const app = {
    commands: buildRegistry(),
    settings,
    themePref: 'dark',
    runs: [],
    run(cmd, args) {
      app.runs.push({ cmd, args });
    },
    toggleSetting(key) {
      settings[key] = !settings[key];
    },
    setTheme(pref) {
      app.themePref = pref;
    },
    cmdline: { log() {} },
  };
  return app;
}

/** Give an element the geometry of a phone-width strip (jsdom has no layout). */
function layout(el, { scrollWidth, clientWidth, scrollLeft = 0 }) {
  let left = scrollLeft;
  Object.defineProperties(el, {
    scrollWidth: { configurable: true, get: () => scrollWidth },
    clientWidth: { configurable: true, get: () => clientWidth },
    scrollLeft: {
      configurable: true,
      get: () => left,
      set: (v) => {
        left = Math.max(0, Math.min(scrollWidth - clientWidth, v));
      },
    },
  });
  return (v) => (el.scrollLeft = v);
}

describe('tabOverflow', () => {
  it('says which ends hide tabs and nothing when every tab fits', () => {
    expect(tabOverflow({ scrollLeft: 0, scrollWidth: 462, clientWidth: 390 })).toEqual({ canLeft: false, canRight: true });
    expect(tabOverflow({ scrollLeft: 30, scrollWidth: 462, clientWidth: 390 })).toEqual({ canLeft: true, canRight: true });
    expect(tabOverflow({ scrollLeft: 72, scrollWidth: 462, clientWidth: 390 })).toEqual({ canLeft: true, canRight: false });
    // A strip wide enough for every tab (tablet, computer, landscape phone) has no hint.
    expect(tabOverflow({ scrollLeft: 0, scrollWidth: 390, clientWidth: 390 })).toEqual({ canLeft: false, canRight: false });
    expect(tabOverflow()).toEqual({ canLeft: false, canRight: false });
    // Sub-pixel scroll offsets at either end are not "more tabs".
    expect(tabOverflow({ scrollLeft: 0.5, scrollWidth: 462, clientWidth: 390 })).toEqual({ canLeft: false, canRight: true });
    expect(tabOverflow({ scrollLeft: 71.5, scrollWidth: 462, clientWidth: 390 })).toEqual({ canLeft: true, canRight: false });
  });

  it('ignores the strip’s inline padding: a first or last tab sitting flush against an edge hides nothing', () => {
    // Real phone geometry: six tabs, 8 px padding each side, 388 px viewport, 432 px scroll width.
    const phone = { scrollWidth: 432, clientWidth: 388, padLeft: 8, padRight: 8 };
    // Home at the start: only the right side hides tabs (Output).
    expect(tabOverflow({ ...phone, scrollLeft: 0 })).toEqual({ canLeft: false, canRight: true });
    // The first tab scrolled flush to the edge (scrollLeft 8) is not "more tabs on the left".
    expect(tabOverflow({ ...phone, scrollLeft: 8 })).toEqual({ canLeft: false, canRight: true });
    // Halfway: both ends hide something.
    expect(tabOverflow({ ...phone, scrollLeft: 20 })).toEqual({ canLeft: true, canRight: true });
    // Output fully in view stops at 36 px: the trailing 8 px of padding is not a hidden tab.
    expect(tabOverflow({ ...phone, scrollLeft: 36 })).toEqual({ canLeft: true, canRight: false });
    expect(tabOverflow({ ...phone, scrollLeft: 44 })).toEqual({ canLeft: true, canRight: false });
    // Every tab fits (padding included in clientWidth): no hints at all.
    expect(tabOverflow({ scrollLeft: 0, scrollWidth: 388, clientWidth: 388, padLeft: 8, padRight: 8 })).toEqual({ canLeft: false, canRight: false });
  });
});

describe('tool sheet tab strip', () => {
  it('wraps the tabs with a chevron hint and marks the ends that hide more tabs', async () => {
    const app = makeApp();
    const p = toolSheet(app, PHONE_TABS[0]);
    const dlg = document.querySelector('dialog.tool-sheet[open]');
    const wrap = dlg.querySelector('.ts-tabs-wrap');
    const strip = wrap.querySelector('.ts-tabs');
    const hint = wrap.querySelector('.ts-tabs-hint');

    expect(strip.querySelectorAll('.ts-tab')).toHaveLength(PHONE_TABS.length);
    expect(hint).toBeTruthy();
    expect(hint.getAttribute('aria-hidden')).toBe('true');
    expect(hint.querySelector('svg.icon')).toBeTruthy();

    // On a 390 px phone six tabs need about 460 px: Output is cut off on the right.
    const scrollTo = layout(strip, { scrollWidth: 462, clientWidth: 390 });
    strip.dispatchEvent(new Event('scroll'));
    expect(wrap.classList.contains('can-right')).toBe(true);
    expect(wrap.classList.contains('can-left')).toBe(false);

    // Halfway through the strip both ends hide tabs.
    scrollTo(30);
    strip.dispatchEvent(new Event('scroll'));
    expect(wrap.classList.contains('can-left')).toBe(true);
    expect(wrap.classList.contains('can-right')).toBe(true);

    // At the far end (Output in view) only the left edge fades.
    scrollTo(72);
    strip.dispatchEvent(new Event('scroll'));
    expect(wrap.classList.contains('can-left')).toBe(true);
    expect(wrap.classList.contains('can-right')).toBe(false);

    // Rotating to landscape widens the strip until every tab fits: no fades, no hint.
    layout(strip, { scrollWidth: 640, clientWidth: 640 });
    window.dispatchEvent(new Event('resize'));
    expect(wrap.classList.contains('can-left')).toBe(false);
    expect(wrap.classList.contains('can-right')).toBe(false);

    dlg.querySelector('.dialog-x').click();
    await p;
  });

  it('scrolls the selected tab into view when the sheet opens on Output, and when another tab is tapped', async () => {
    const app = makeApp();
    const output = PHONE_TABS.find((t) => t.id === 'output');
    const p = toolSheet(app, output);
    const dlg = document.querySelector('dialog.tool-sheet[open]');
    // Opening on the last tab (remembered from last time) brings Output into view.
    expect(scrolled.length).toBeGreaterThan(0);
    expect(scrolled.at(-1).el.id).toBe('tstab-output');
    expect(scrolled.at(-1).el.getAttribute('aria-selected')).toBe('true');
    expect(scrolled.at(-1).opts).toEqual({ block: 'nearest', inline: 'nearest' });

    // Tapping Home scrolls back so the selected tab is fully visible again.
    dlg.querySelector('#tstab-home').click();
    expect(scrolled.at(-1).el.id).toBe('tstab-home');
    expect(scrolled.at(-1).el.getAttribute('aria-selected')).toBe('true');
    // Keyboard arrow to the next tab reveals it too.
    dlg.querySelector('#tstab-home').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(scrolled.at(-1).el.id).toBe('tstab-modify');

    dlg.querySelector('.dialog-x').click();
    await p;
  });

  it('reads the strip’s computed padding so the end fades match the real edges', async () => {
    const app = makeApp();
    const p = toolSheet(app, PHONE_TABS[0]);
    const dlg = document.querySelector('dialog.tool-sheet[open]');
    const wrap = dlg.querySelector('.ts-tabs-wrap');
    const strip = wrap.querySelector('.ts-tabs');
    strip.style.padding = '0 8px';
    // Scrolled so Output is flush with the right edge, trailing padding still out of view.
    layout(strip, { scrollWidth: 432, clientWidth: 388, scrollLeft: 36 });
    strip.dispatchEvent(new Event('scroll'));
    expect(wrap.classList.contains('can-left')).toBe(true);
    expect(wrap.classList.contains('can-right')).toBe(false);
    // Back at the start with the left edge of Home flush against the viewport: no left fade.
    layout(strip, { scrollWidth: 432, clientWidth: 388, scrollLeft: 8 });
    strip.dispatchEvent(new Event('scroll'));
    expect(wrap.classList.contains('can-left')).toBe(false);
    expect(wrap.classList.contains('can-right')).toBe(true);
    dlg.querySelector('.dialog-x').click();
    await p;
  });

  it('stops watching window resizes once the sheet closes', async () => {
    const app = makeApp();
    const adds = [];
    const removes = [];
    const add = window.addEventListener.bind(window);
    const remove = window.removeEventListener.bind(window);
    window.addEventListener = (type, fn, opts) => {
      if (type === 'resize') adds.push(fn);
      return add(type, fn, opts);
    };
    window.removeEventListener = (type, fn, opts) => {
      if (type === 'resize') removes.push(fn);
      return remove(type, fn, opts);
    };
    try {
      const p = toolSheet(app, PHONE_TABS[0]);
      const dlg = document.querySelector('dialog.tool-sheet[open]');
      expect(adds).toHaveLength(1);
      expect(removes).toHaveLength(0);
      dlg.querySelector('.dialog-x').click();
      await p;
      expect(removes).toEqual(adds);
    } finally {
      window.addEventListener = add;
      window.removeEventListener = remove;
    }
  });
});
