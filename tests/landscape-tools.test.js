// @vitest-environment jsdom
/**
 * Landscape AutoCAD tools: on a touch screen held sideways the tool sheet is a
 * full-height drawer from the left with the ribbon tabs as a vertical rail, so
 * the tools get the whole screen height instead of the one row a bottom sheet
 * leaves under its header, search, tabs and recents. Portrait keeps the sheet.
 */
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildRegistry } from '../src/editor/commands/index.js';
import { DEFAULT_SETTINGS } from '../src/editor/editor.js';
import { toolSheet } from '../src/ui/dialogs.js';
import { PHONE_TABS } from '../src/ui/phone-tools.js';

const dialogs = readFileSync(resolve(process.cwd(), 'src/styles/dialogs.css'), 'utf8');

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
  };
});

afterEach(() => {
  document.querySelectorAll('dialog').forEach((d) => d.remove());
  vi.unstubAllGlobals();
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

describe('landscape tool drawer styles', () => {
  const start = dialogs.indexOf('/* Landscape touch screens:');
  const block = dialogs.slice(start);
  const phoneAt = block.indexOf('/* Landscape phones:');
  const base = block.slice(0, phoneAt);
  const phone = block.slice(phoneAt);

  it('turns the tool sheet into a left drawer with a vertical tab rail on touch landscapes', () => {
    expect(start).toBeGreaterThan(-1);
    expect(phoneAt).toBeGreaterThan(0);
    expect(base).toMatch(/@media \(orientation: landscape\) and \(pointer: coarse\) and \(max-width: 1600px\)\s*\{/);
    // Full-height drawer pinned to the left, sized from the visible page height (works with the keyboard).
    expect(base).toMatch(
      /\.dialog\.sheet\.tool-sheet\[open\]\s*\{[^}]*position: fixed;[^}]*inset: env\(safe-area-inset-top, 0px\) auto auto env\(safe-area-inset-left, 0px\);[^}]*display: grid;[^}]*width: min\(840px,[^}]*height: calc\(var\(--app-h, 100dvh\) - env\(safe-area-inset-top, 0px\)\);[^}]*max-height: none;/,
    );
    expect(base).toMatch(/border-radius: 0 var\(--r-lg\) var\(--r-lg\) 0;/);
    expect(dialogs).not.toMatch(/calc\(100dvh/);

    // The same DOM becomes a grid: tabs run the full height on the left, and the
    // search, close button, recents and tool grid fill the right side.
    expect(base).toMatch(
      /grid-template-areas:\s*'tabs search close'\s*'tabs recent recent'\s*'tabs content content';/,
    );
    expect(base).toMatch(/\.dialog-head,[\s\S]*?\.dialog-body,[\s\S]*?\.dialog\.sheet\.tool-sheet\[open\] \.ts \{\s*display: contents;/);
    expect(base).toMatch(/\.dialog-title\s*\{[^}]*position: absolute;[^}]*clip-path: inset\(50%\);/);
    expect(base).toMatch(/\.dialog-x\s*\{[^}]*grid-area: close;[^}]*width: 44px;[^}]*height: 44px;/);
    expect(base).toMatch(/\.ts-search\s*\{[^}]*grid-area: search;/);
    expect(base).toMatch(/\.ts-tabs-wrap\s*\{[^}]*grid-area: tabs;[^}]*border-right: 1px solid var\(--border\);/);
    expect(base).toMatch(/\.ts-tabs-wrap::after,\s*[\s\S]*?\.ts-tabs-hint\s*\{\s*display: none;/);
    expect(base).toMatch(/\.ts-tabs\s*\{[^}]*flex-direction: column;[^}]*height: 100%;[^}]*overflow-y: auto;/);
    expect(base).toMatch(/\.ts-tabs\s*\{[^}]*touch-action: pan-y;/);
    expect(base).toMatch(/\.ts-tab\s*\{[^}]*flex-direction: column;[^}]*height: 56px;/);
    expect(base).toMatch(/\.ts-tab\[aria-selected='true'\]\s*\{[^}]*background: var\(--accent-soft\);[^}]*color: var\(--accent-text\);/);
    expect(base).toMatch(/\.ts-recent\s*\{[^}]*grid-area: recent;/);
    expect(base).toMatch(/\.ts-content\s*\{[^}]*grid-area: content;/);
    expect(base).toMatch(/\.tool-grid\s*\{[^}]*grid-template-columns: repeat\(auto-fill, minmax\(104px, 1fr\)\);/);
  });

  it('keeps the drawer inside the visible page while the on-screen keyboard is open', () => {
    expect(base).toMatch(
      /html\.keyboard-open \.dialog\.sheet\.tool-sheet\[open\]\s*\{[^}]*top: calc\(var\(--app-top, 0px\) \+ env\(safe-area-inset-top, 0px\)\);[^}]*bottom: auto;[^}]*height: calc\(var\(--app-h, 100dvh\) - env\(safe-area-inset-top, 0px\)\);/,
    );
  });

  it('tightens the phone drawer so seven columns of tools fit in a short landscape screen', () => {
    expect(phone).toMatch(/@media \(orientation: landscape\) and \(pointer: coarse\) and \(max-width: 1600px\) and \(max-height: 560px\)\s*\{/);
    expect(phone).toMatch(/\.dialog\.sheet\.tool-sheet\[open\]\s*\{[^}]*grid-template-columns: 86px minmax\(0, 1fr\) 46px;[^}]*width: min\(760px,/);
    expect(phone).toMatch(/\.ts-tab\s*\{[^}]*height: 46px;/);
    expect(phone).toMatch(/\.tool-grid\s*\{[^}]*grid-template-columns: repeat\(auto-fill, minmax\(84px, 1fr\)\);\s*gap: 6px;/);
    expect(phone).toMatch(/\.tool-tile\s*\{[^}]*min-height: 58px;/);
  });

  it('leaves the portrait bottom sheet and the tablet bottom-sheet sizing in place', () => {
    expect(dialogs).toMatch(/\.dialog:not\(\[open\]\)\s*\{\s*display: none;\s*\}/);
    expect(dialogs).toMatch(/\.dialog\.sheet\.tool-sheet\s*\{\s*max-height: min\(calc\(var\(--app-h, 100dvh\) \* 0\.88\), 680px\);/);
    expect(dialogs).toMatch(/Tablets: the phone bottom sheets[\s\S]*?\.dialog\.sheet\.tool-sheet\s*\{[^}]*width: min\(720px/);
    // The drawer only applies to landscape coarse pointers, not desktop windows.
    expect(base).not.toMatch(/pointer: fine/);
  });
});

describe('tool sheet tablist on landscape touch screens', () => {
  it('reports a vertical tablist, follows Up/Down as well as Left/Right, and updates on rotation', async () => {
    let landscape = true;
    vi.stubGlobal('matchMedia', (q) => ({
      matches: landscape && q === '(orientation: landscape) and (pointer: coarse) and (max-width: 1600px)',
      media: q,
      addEventListener() {},
      removeEventListener() {},
    }));
    const app = makeApp();
    const p = toolSheet(app, PHONE_TABS[0]);
    const dlg = document.querySelector('dialog.tool-sheet[open]');
    const strip = dlg.querySelector('.ts-tabs');
    const selected = () => dlg.querySelector('.ts-tab[aria-selected="true"]').textContent.trim();
    const press = (id, key) => dlg.querySelector(`#tstab-${id}`).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));

    expect(strip.getAttribute('aria-orientation')).toBe('vertical');
    expect(selected()).toBe('Home');

    // Down and Up walk the vertical rail; Left and Right still work too.
    press('home', 'ArrowDown');
    expect(selected()).toBe('Modify');
    press('modify', 'ArrowDown');
    expect(selected()).toBe('Insert');
    press('insert', 'ArrowUp');
    expect(selected()).toBe('Modify');
    press('modify', 'ArrowLeft');
    expect(selected()).toBe('Home');
    // Both ends wrap around.
    press('home', 'ArrowUp');
    expect(selected()).toBe('Output');
    press('output', 'ArrowDown');
    expect(selected()).toBe('Home');
    press('home', 'Enter');
    expect(selected()).toBe('Home');

    // Rotating upright brings back the horizontal tab strip, and turning sideways again restores the rail.
    landscape = false;
    window.dispatchEvent(new Event('resize'));
    expect(strip.getAttribute('aria-orientation')).toBe('horizontal');
    landscape = true;
    window.dispatchEvent(new Event('resize'));
    expect(strip.getAttribute('aria-orientation')).toBe('vertical');

    dlg.querySelector('.dialog-x').click();
    await p;
    expect(app.runs).toEqual([]);
  });
});
