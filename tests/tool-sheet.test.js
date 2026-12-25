// @vitest-environment jsdom
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { buildRegistry } from '../src/editor/commands/index.js';
import { DEFAULT_SETTINGS } from '../src/editor/editor.js';
import { toolSheet } from '../src/ui/dialogs.js';
import { PHONE_TABS } from '../src/ui/phone-tools.js';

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
});

function makeApp() {
  const settings = { ...DEFAULT_SETTINGS, showUcs: true, showCmdLine: true };
  const app = {
    commands: buildRegistry(),
    settings,
    themePref: 'dark',
    runs: [],
    logs: [],
    run(cmd, args) {
      app.runs.push({ cmd, args });
    },
    toggleSetting(key) {
      settings[key] = !settings[key];
      app.logs.push({ text: `${key} ${settings[key] ? 'on' : 'off'}`, kind: 'muted' });
    },
    setTheme(pref) {
      app.themePref = pref;
    },
    cmdline: {
      log(text, kind) {
        app.logs.push({ text, kind });
      },
    },
  };
  return app;
}

const openSheet = () => document.querySelector('dialog.tool-sheet[open]');
const tile = (dlg, label) => [...dlg.querySelectorAll('.tool-tile')].find((b) => b.querySelector('.tool-tile-label')?.textContent === label);
const tabBtn = (dlg, label) => [...dlg.querySelectorAll('.ts-tab')].find((b) => b.textContent.trim() === label);

describe('phone tool sheet', () => {
  it('shows AutoCAD’s ribbon tabs and panels, and runs a tile with its ribbon path', async () => {
    const app = makeApp();
    const p = toolSheet(app, PHONE_TABS[0]);
    const dlg = openSheet();
    expect(dlg.querySelector('.dialog-title').textContent).toBe('AutoCAD tools');
    expect([...dlg.querySelectorAll('.ts-tab')].map((b) => b.textContent.trim())).toEqual(['Home', 'Modify', 'Insert', 'Annotate', 'View', 'Output']);
    expect(dlg.querySelector('.ts-tab[aria-selected="true"]').textContent.trim()).toBe('Home');
    expect([...dlg.querySelectorAll('.ts-panel-title')].map((x) => x.textContent)).toEqual(['Draw', 'Modify', 'Annotation', 'Layers', 'Block', 'Properties', 'Utilities', 'Clipboard']);

    tile(dlg, 'Line').click();
    await p;
    expect(openSheet()).toBeNull();
    expect(app.runs).toEqual([{ cmd: 'LINE', args: undefined }]);
    expect(app.logs).toEqual([{ text: 'Line — Home ▸ Draw ▸ Line', kind: 'muted' }]);
  });

  it('opens a split tool’s options, goes back, and runs the chosen option', async () => {
    const app = makeApp();
    const p = toolSheet(app, PHONE_TABS[0]);
    const dlg = openSheet();

    tile(dlg, 'Circle').click();
    const opts = [...dlg.querySelectorAll('.ts-option')];
    expect(opts.map((b) => b.querySelector('.ts-option-label').textContent)).toEqual(['Center, Radius', 'Center, Diameter', '2-Point', '3-Point', 'Tan, Tan, Radius']);
    expect(dlg.querySelector('.ts-options-title').textContent).toBe('Circle');
    expect(dlg.querySelector('.ts-options-path').textContent).toBe('Home ▸ Draw ▸ Circle');

    dlg.querySelector('.ts-back').click();
    expect(dlg.querySelectorAll('.ts-option').length).toBe(0);
    expect(dlg.querySelectorAll('.ts-panel').length).toBe(8);

    tile(dlg, 'Circle').click();
    [...dlg.querySelectorAll('.ts-option')].find((b) => b.textContent.includes('2-Point')).click();
    await p;
    expect(openSheet()).toBeNull();
    expect(app.runs).toEqual([{ cmd: 'CIRCLE', args: { mode: '2p' } }]);
    expect(app.logs.at(-1)).toEqual({ text: 'Circle: 2-Point — Home ▸ Draw ▸ Circle ▸ 2-Point', kind: 'muted' });
  });

  it('opens the Modify sheet from the rail and traces Home ▸ Modify', async () => {
    const app = makeApp();
    const p = toolSheet(app, PHONE_TABS.find((t) => t.id === 'modify'));
    const dlg = openSheet();
    expect(dlg.querySelector('.ts-tab[aria-selected="true"]').textContent.trim()).toBe('Modify');
    expect([...dlg.querySelectorAll('.ts-panel-title')].map((x) => x.textContent)).toEqual(['Modify']);
    expect(tile(dlg, 'Line')).toBeUndefined();
    expect(tile(dlg, 'Move')).toBeTruthy();

    // A split tool opens its options with the real ribbon path and goes back to the Modify sheet.
    tile(dlg, 'Trim').click();
    expect(dlg.querySelector('.ts-options-title').textContent).toBe('Trim');
    expect(dlg.querySelector('.ts-options-path').textContent).toBe('Home ▸ Modify ▸ Trim');
    expect(dlg.querySelector('.ts-back').getAttribute('aria-label')).toBe('Back to Modify');
    [...dlg.querySelectorAll('.ts-option')].find((b) => b.textContent.includes('Extend')).click();
    await p;
    expect(openSheet()).toBeNull();
    expect(app.runs).toEqual([{ cmd: 'EXTEND', args: undefined }]);
    expect(app.logs.at(-1)).toEqual({ text: 'Trim: Extend — Home ▸ Modify ▸ Trim ▸ Extend', kind: 'muted' });

    const p2 = toolSheet(app, PHONE_TABS.find((t) => t.id === 'modify'));
    const dlg2 = openSheet();
    tile(dlg2, 'Move').click();
    await p2;
    expect(app.runs.at(-1)).toEqual({ cmd: 'MOVE', args: undefined });
    expect(app.logs.at(-1)).toEqual({ text: 'Move — Home ▸ Modify ▸ Move', kind: 'muted' });
  });

  it('switches ribbon tabs inside the sheet', async () => {
    const app = makeApp();
    const p = toolSheet(app, PHONE_TABS[0]);
    const dlg = openSheet();

    tabBtn(dlg, 'Insert').click();
    expect(dlg.querySelector('.ts-tab[aria-selected="true"]').textContent.trim()).toBe('Insert');
    expect([...dlg.querySelectorAll('.ts-panel-title')].map((x) => x.textContent)).toEqual(['Block', 'Import']);
    expect(tile(dlg, 'Create Block')).toBeTruthy();

    tabBtn(dlg, 'Output').click();
    expect([...dlg.querySelectorAll('.ts-panel-title')].map((x) => x.textContent)).toEqual(['Plot', 'Export']);
    expect(tile(dlg, 'DWG')).toBeTruthy();

    dlg.querySelector('.dialog-x').click();
    await p;
    expect(app.runs).toEqual([]);
  });

  it('flips display toggles and picks a theme without closing the sheet', async () => {
    const app = makeApp();
    const p = toolSheet(app, PHONE_TABS[0]);
    const dlg = openSheet();

    tabBtn(dlg, 'View').click();
    expect([...dlg.querySelectorAll('.ts-panel-title')].map((x) => x.textContent)).toEqual(['Navigate', 'Palettes', 'Display', 'Interface']);

    const grid = tile(dlg, 'Grid');
    expect(grid.getAttribute('aria-pressed')).toBe('true');
    expect(grid.querySelector('.tool-tile-sub').textContent).toBe('On');
    grid.click();
    expect(app.settings.grid).toBe(false);
    expect(grid.getAttribute('aria-pressed')).toBe('false');
    expect(grid.querySelector('.tool-tile-sub').textContent).toBe('Off');
    expect(openSheet()).toBe(dlg);

    const light = tile(dlg, 'Light');
    expect(light.getAttribute('aria-checked')).toBe('false');
    light.click();
    expect(app.themePref).toBe('light');
    expect(light.getAttribute('aria-checked')).toBe('true');
    expect(tile(dlg, 'Dark').getAttribute('aria-checked')).toBe('false');

    dlg.querySelector('.dialog-x').click();
    await p;
    expect(app.runs).toEqual([]);
  });
});
