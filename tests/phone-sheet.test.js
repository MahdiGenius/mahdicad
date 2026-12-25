// @vitest-environment jsdom
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { buildRegistry } from '../src/editor/commands/index.js';
import { DEFAULT_SETTINGS } from '../src/editor/editor.js';
import { toolSheet } from '../src/ui/dialogs.js';
import {
  PHONE_TABS,
  loadRecentTools,
  withRecentTool,
  rememberRecentTool,
  loadPhoneTab,
  savePhoneTab,
  searchPhoneTools,
  phoneCatalog,
  MAX_RECENT_TOOLS,
} from '../src/ui/phone-tools.js';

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
  localStorage.clear();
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
const typeInSearch = (dlg, text) => {
  const input = dlg.querySelector('.ts-search-input');
  input.value = text;
  input.dispatchEvent(new Event('input', { bubbles: true }));
};
const tool = (cmd, args, label) => ({ cmd, args, label, icon: 'line', trace: `${label} — Home ▸ Draw ▸ ${label}`, tab: 'home' });

describe('phone tool sheet search', () => {
  it('searches every rail tab by English tool, command and option name', () => {
    const app = makeApp();
    const byOption = searchPhoneTools(app, 'circle 2-point');
    expect(byOption.length).toBeGreaterThan(0);
    const draw = byOption.find((s) => s.tabId === 'home' && s.panelTitle === 'Draw');
    expect(draw.title).toBe('Home ▸ Draw');
    const circle = draw.tiles.find((t) => t.label === 'Circle');
    expect(circle.cmd).toBe('CIRCLE');
    expect(circle.variants.map((v) => v.label)).toContain('2-Point');
    expect(circle.haystack).toBeUndefined();

    const dwg = searchPhoneTools(app, 'dwg').find((s) => s.title === 'Output ▸ Export');
    expect(dwg).toMatchObject({ tabId: 'output', tabLabel: 'Output', panelTitle: 'Export' });
    expect(dwg.tiles.map((t) => t.label)).toContain('DWG');

    // A tool also answers to its command name, even when the tile label differs (Linear is DIMLINEAR).
    const dim = searchPhoneTools(app, 'DIMLINEAR');
    expect(dim.some((s) => s.tiles.some((t) => t.label === 'Linear' && t.cmd === 'DIMLINEAR'))).toBe(true);

    const layer = searchPhoneTools(app, 'layer properties');
    expect(layer.some((s) => s.tiles.some((t) => t.label === 'Layer Properties'))).toBe(true);

    // Modify is a rail shortcut for Home’s Modify panel: its tools are listed once, under Home ▸ Modify.
    const trim = searchPhoneTools(app, 'trim');
    expect(trim.filter((s) => s.panelTitle === 'Modify').map((s) => s.title)).toEqual(['Home ▸ Modify']);
    expect(phoneCatalog(app).some((t) => t.tabId === 'modify')).toBe(false);

    expect(searchPhoneTools(app, 'zzzz-no-such-tool')).toEqual([]);
    expect(searchPhoneTools(app, '   ')).toEqual([]);
  });

  it('runs a tool found by search with its real ribbon path (Home ▸ Modify)', async () => {
    const app = makeApp();
    const p = toolSheet(app, PHONE_TABS[0]);
    const dlg = openSheet();
    typeInSearch(dlg, 'offset');
    expect([...dlg.querySelectorAll('.ts-panel-title')].map((x) => x.textContent)).toContain('Home ▸ Modify');
    tile(dlg, 'Offset').click();
    await p;
    expect(openSheet()).toBeNull();
    expect(app.runs).toEqual([{ cmd: 'OFFSET', args: undefined }]);
    expect(app.logs.at(-1)).toEqual({ text: 'Offset — Home ▸ Modify ▸ Offset', kind: 'muted' });
  });

  it('filters the sheet live, opens a split tool’s options, and restores the tab when cleared', async () => {
    const app = makeApp();
    const p = toolSheet(app, PHONE_TABS[0]);
    const dlg = openSheet();

    typeInSearch(dlg, '2-point');
    expect([...dlg.querySelectorAll('.ts-panel-title')].map((x) => x.textContent)).toContain('Home ▸ Draw');
    expect(tile(dlg, 'Line')).toBeUndefined();
    tile(dlg, 'Circle').click();
    expect(dlg.querySelector('.ts-options-path').textContent).toBe('Home ▸ Draw ▸ Circle');
    [...dlg.querySelectorAll('.ts-option')].find((b) => b.textContent.includes('2-Point')).click();
    await p;
    expect(openSheet()).toBeNull();
    expect(app.runs).toEqual([{ cmd: 'CIRCLE', args: { mode: '2p' } }]);
    expect(app.logs.at(-1)).toEqual({ text: 'Circle: 2-Point — Home ▸ Draw ▸ Circle ▸ 2-Point', kind: 'muted' });

    // Opening again and searching something unknown shows a helpful empty state.
    const p2 = toolSheet(app, PHONE_TABS[0]);
    const dlg2 = openSheet();
    typeInSearch(dlg2, 'zzzz');
    expect(dlg2.querySelector('.ts-empty').textContent).toContain('zzzz');
    expect(dlg2.querySelectorAll('.tool-tile').length).toBe(0);
    dlg2.querySelector('.ts-search-clear').click();
    expect(dlg2.querySelector('.ts-empty')).toBeNull();
    expect([...dlg2.querySelectorAll('.ts-panel-title')].map((x) => x.textContent)).toEqual([
      'Draw',
      'Modify',
      'Annotation',
      'Layers',
      'Block',
      'Properties',
      'Utilities',
      'Clipboard',
    ]);
    dlg2.querySelector('.dialog-x').click();
    await p2;
  });

  it('goes back from the options view to the search results', async () => {
    const app = makeApp();
    const p = toolSheet(app, PHONE_TABS[0]);
    const dlg = openSheet();
    typeInSearch(dlg, 'circle 2-point');
    tile(dlg, 'Circle').click();
    expect(dlg.querySelectorAll('.ts-option').length).toBe(5);
    dlg.querySelector('.ts-back').click();
    expect(dlg.querySelector('.ts-options-title')).toBeNull();
    expect(dlg.querySelector('.ts-search-input').value).toBe('circle 2-point');
    expect(tile(dlg, 'Circle')).toBeTruthy();
    dlg.querySelector('.dialog-x').click();
    await p;
    expect(app.runs).toEqual([]);
  });
});

describe('phone recent tools and last tab', () => {
  it('keeps a clean, newest-first list of recent tools, one entry per command and arguments', () => {
    expect(loadRecentTools()).toEqual([]);
    let list = withRecentTool([], tool('LINE', undefined, 'Line'));
    list = withRecentTool(list, tool('CIRCLE', { mode: '2p' }, 'Circle: 2-Point'));
    list = withRecentTool(list, tool('LINE', undefined, 'Line'));
    expect(list.map((r) => r.cmd)).toEqual(['LINE', 'CIRCLE']);
    // A different option of the same command is its own recent tool.
    list = withRecentTool(list, tool('CIRCLE', { mode: '3p' }, 'Circle: 3-Point'));
    expect(list.map((r) => r.label)).toEqual(['Circle: 3-Point', 'Line', 'Circle: 2-Point']);
    // Invalid entries are ignored rather than stored.
    expect(withRecentTool(list, { cmd: 7 })).toBe(list);
    expect(withRecentTool(list, null)).toBe(list);

    for (let i = 0; i < 12; i++) rememberRecentTool(tool(`CMD${i}`, undefined, `Tool ${i}`));
    const stored = loadRecentTools();
    expect(stored.length).toBe(MAX_RECENT_TOOLS);
    expect(stored.map((r) => r.cmd)).toEqual(['CMD11', 'CMD10', 'CMD9', 'CMD8', 'CMD7', 'CMD6', 'CMD5', 'CMD4']);

    localStorage.setItem('cad.phone.recent', '{broken');
    expect(loadRecentTools()).toEqual([]);
    localStorage.setItem('cad.phone.recent', JSON.stringify([{ cmd: 'LINE' }, { cmd: 'ARC', trace: 'Arc — Home ▸ Draw ▸ Arc', label: 'Arc', args: { a: 1 }, tab: 'home' }]));
    expect(loadRecentTools()).toEqual([{ cmd: 'ARC', args: { a: 1 }, label: 'Arc', icon: 'tool', trace: 'Arc — Home ▸ Draw ▸ Arc', tab: 'home' }]);
  });

  it('remembers the last opened tab and ignores unknown or damaged values', () => {
    expect(loadPhoneTab()).toBeNull();
    savePhoneTab('modify');
    expect(loadPhoneTab()).toBe('modify');
    savePhoneTab('view');
    expect(loadPhoneTab()).toBe('view');
    savePhoneTab('manage');
    expect(loadPhoneTab()).toBe('view');
    localStorage.setItem('cad.phone.tab', 'weird');
    expect(loadPhoneTab()).toBeNull();
  });

  it('shows picked tools in a Recent row and runs them again with one tap', async () => {
    const app = makeApp();
    const p = toolSheet(app, PHONE_TABS[0]);
    let dlg = openSheet();
    expect(dlg.querySelector('.ts-recent').hidden).toBe(true);
    tile(dlg, 'Line').click();
    await p;

    const p2 = toolSheet(app, PHONE_TABS[0]);
    dlg = openSheet();
    const recentBar = dlg.querySelector('.ts-recent');
    expect(recentBar.hidden).toBe(false);
    const chip = [...dlg.querySelectorAll('.ts-recent-chip')].find((b) => b.textContent.includes('Line'));
    expect(chip).toBeTruthy();
    expect(chip.title).toBe('Line — Home ▸ Draw ▸ Line');
    // Searching hides the Recent row; clearing brings it back.
    typeInSearch(dlg, 'line');
    expect(recentBar.hidden).toBe(true);
    typeInSearch(dlg, '');
    expect(recentBar.hidden).toBe(false);
    chip.click();
    await p2;
    expect(openSheet()).toBeNull();
    expect(app.runs).toEqual([
      { cmd: 'LINE', args: undefined },
      { cmd: 'LINE', args: undefined },
    ]);
    expect(app.logs.at(-1)).toEqual({ text: 'Line — Home ▸ Draw ▸ Line', kind: 'muted' });
    expect(loadRecentTools()[0]).toMatchObject({ cmd: 'LINE', label: 'Line', tab: 'home' });
  });

  it('opens on the last tab used when no tab is asked for', async () => {
    const app = makeApp();
    const p = toolSheet(app, PHONE_TABS[0]);
    const dlg = openSheet();
    tabBtn(dlg, 'View').click();
    expect(dlg.querySelector('.ts-tab[aria-selected="true"]').textContent.trim()).toBe('View');
    expect(loadPhoneTab()).toBe('view');
    dlg.querySelector('.dialog-x').click();
    await p;

    const p2 = toolSheet(app);
    const dlg2 = openSheet();
    expect(dlg2.querySelector('.ts-tab[aria-selected="true"]').textContent.trim()).toBe('View');
    expect([...dlg2.querySelectorAll('.ts-panel-title')].map((x) => x.textContent)).toEqual(['Navigate', 'Palettes', 'Display', 'Interface']);
    dlg2.querySelector('.dialog-x').click();
    await p2;
  });

  it('offers every tool in the catalog with its ribbon tab and panel', () => {
    const app = makeApp();
    const catalog = phoneCatalog(app);
    expect(catalog.length).toBeGreaterThan(50);
    expect(catalog.every((t) => t.tabId && t.tabLabel && t.panelTitle && typeof t.haystack === 'string')).toBe(true);
  });
});
