// @vitest-environment jsdom
/**
 * Package 6 — phone comfort: a larger drawing area (no tab row for one
 * drawing, a collapsible navigation bar), a compact single-row selection bar
 * without a grip flood for multiple objects, a grouped application menu with
 * the shortcuts hidden on touch, a Save button in the phone title bar, and
 * finger-sized 44 px touch targets.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { App } from '../src/app.js';
import { APP_NAME } from '../src/brand.js';
import { buildShell } from '../src/ui/shell.js';
import { closeMenus } from '../src/ui/menu.js';
import { SelectionBar } from '../src/ui/selectionbar.js';
import { Editor } from '../src/editor/editor.js';

const css = (name) => readFileSync(resolve(process.cwd(), 'src/styles', name), 'utf8');
const tick = () => new Promise((r) => setTimeout(r, 0));

/** CSS source with whitespace collapsed, for resilient rule checks. */
const compact = (text) => text.replace(/\s+/g, ' ');

beforeEach(() => {
  document.body.replaceChildren();
});

afterEach(() => {
  closeMenus();
  document.body.replaceChildren();
  document.documentElement.classList.remove('cad-ui');
  document.title = '';
  vi.restoreAllMocks();
});

function shellApp() {
  return {
    commands: { get: (cmd) => ({ name: cmd, label: cmd, aliases: [] }) },
    run: vi.fn(),
    editor: { zoomExtents: vi.fn(), zoomBy: vi.fn() },
  };
}

describe('touch shell navigation bar', () => {
  it('starts folded into one toggle button that opens the tool list', () => {
    const app = shellApp();
    const shell = buildShell(app);
    const nav = shell.nav;
    const toggle = nav.querySelector('.nav-toggle');
    expect(nav.firstElementChild).toBe(toggle);
    expect(toggle.getAttribute('aria-label')).toBe('Navigation tools');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(nav.classList.contains('open')).toBe(false);

    toggle.click();
    expect(nav.classList.contains('open')).toBe(true);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');

    toggle.click();
    expect(nav.classList.contains('open')).toBe(false);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
  });

  it('folds back after choosing a tool, while still running that tool', () => {
    const app = shellApp();
    const shell = buildShell(app);
    app.shell = shell;
    app.collapseViewNav = () => App.prototype.collapseViewNav.call(app);
    const nav = shell.nav;
    const toggle = nav.querySelector('.nav-toggle');
    const tool = (label) => [...nav.querySelectorAll('.nav-btn')].find((b) => b.getAttribute('aria-label') === label);

    toggle.click();
    expect(nav.classList.contains('open')).toBe(true);
    tool('Zoom extents').click();
    expect(app.editor.zoomExtents).toHaveBeenCalledTimes(1);
    expect(nav.classList.contains('open')).toBe(false);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');

    toggle.click();
    tool('Pan').click();
    expect(app.run).toHaveBeenCalledWith('PAN');
    expect(nav.classList.contains('open')).toBe(false);
  });

  it('collected view navigation stays folded when the classic interface is chosen', () => {
    const shell = buildShell(shellApp());
    const nav = shell.nav;
    const toggle = nav.querySelector('.nav-toggle');
    toggle.click();
    expect(nav.classList.contains('open')).toBe(true);
    App.prototype.collapseViewNav.call({ shell: { nav } });
    expect(nav.classList.contains('open')).toBe(false);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    // Calling it without a shell, or when already folded, is harmless.
    expect(() => App.prototype.collapseViewNav.call({})).not.toThrow();
    expect(() => App.prototype.collapseViewNav.call({ shell: { nav } })).not.toThrow();
  });

  it('keeps the bar foldable and 44 px only on the touch shell', () => {
    const chrome = compact(css('chrome.css'));
    // Hidden on the desktop unless the touch shell shows it.
    expect(chrome).toMatch(/\.viewnav \.nav-toggle \{ display: none;/);
    expect(chrome).toMatch(/html:not\(\.cad-ui\) \.viewnav \.nav-toggle \{ display: inline-flex; \}/);
    expect(chrome).toMatch(/html:not\(\.cad-ui\) \.viewnav:not\(\.open\) \.nav-btn \{ display: none; \}/);
    expect(chrome).toMatch(/html:not\(\.cad-ui\) \.viewnav \{[^}]*max-height: calc\(100% - 16px\);[^}]*overflow-y: auto;/);
    expect(chrome).toMatch(/\.nav-btn, \.viewnav \.nav-toggle \{ width: 44px; height: 44px; \}/);
    // Desktop keeps the full bar and the classic interface keeps its own sizing.
    expect(chrome).toMatch(/html\.cad-ui \.viewnav \.nav-btn \{[^}]*width: 36px; height: 36px;/);
  });
});

describe('single drawing hides the phone tab row', () => {
  it('hides .docbar.single on the touch shell, but not on the classic interface', () => {
    const chrome = compact(css('chrome.css'));
    expect(chrome).toMatch(/html:not\(\.cad-ui\) \.docbar\.single \{ display: none; \}/);
    // The existing single-drawing state and landscape phone rule stay in place.
    expect(chrome).toMatch(/\.app-root > \.docbar\.single \{ display: none; \}/);
    expect(chrome).not.toMatch(/html\.cad-ui \.docbar\.single/);
  });
});

describe('phone title bar Save button', () => {
  it('sits beside the layer chip and More, and runs SAVE when tapped', () => {
    const app = shellApp();
    const shell = buildShell(app);
    const save = shell.saveBtn;
    expect(save.tagName).toBe('BUTTON');
    expect(save.classList.contains('only-phone')).toBe(true);
    expect(save.getAttribute('aria-label')).toBe('Save');
    expect(save.querySelector('svg')).toBeTruthy();
    const right = shell.titlebar.querySelector('.tb-right');
    const order = [...right.children];
    expect(order.indexOf(shell.layerChip)).toBeLessThan(order.indexOf(save));
    expect(order[order.length - 1]).toBe(right.querySelector('[aria-label="More"]'));
    save.click();
    expect(app.run).toHaveBeenCalledWith('SAVE');
  });

  it('lights up while the drawing has unsaved edits and is off with no drawing', () => {
    const title = document.createElement('div');
    const save = document.createElement('button');
    const app = { shell: { title, saveBtn: save }, doc: null };

    App.prototype.updateTitle.call(app);
    expect(title.textContent).toBe(APP_NAME);
    expect(document.title).toBe(APP_NAME);
    expect(save.disabled).toBe(true);
    expect(save.classList.contains('dirty')).toBe(false);
    expect(save.dataset.dirty).toBe('false');

    app.doc = { name: 'Drawing1', drawing: { modified: true } };
    App.prototype.updateTitle.call(app);
    expect(title.querySelector('.title-name')?.textContent).toBe('Drawing1');
    expect(title.querySelector('.title-mod')?.textContent).toBe('Edited');
    expect(document.title).toBe(`* Drawing1 - ${APP_NAME}`);
    expect(save.disabled).toBe(false);
    expect(save.classList.contains('dirty')).toBe(true);
    expect(save.dataset.dirty).toBe('true');
    expect(save.dataset.tip).toBe('Save changes');

    app.doc.drawing.modified = false;
    App.prototype.updateTitle.call(app);
    expect(title.querySelector('.title-mod')).toBeNull();
    expect(title.querySelector('.title-name')?.textContent).toBe('Drawing1');
    expect(save.classList.contains('dirty')).toBe(false);
    expect(save.dataset.dirty).toBe('false');
    expect(save.dataset.tip).toBe('Save');
  });

  it('still updates the title when a minimal app has no Save button', () => {
    const title = document.createElement('div');
    const app = { shell: { title }, doc: { name: 'A', drawing: { modified: false } } };
    expect(() => App.prototype.updateTitle.call(app)).not.toThrow();
    expect(title.textContent).toBe('A');
  });
});

describe('grouped application menu', () => {
  const menuApp = () => ({
    settings: {},
    installPrompt: null,
    cadUi: false,
    isPhoneShell: () => true,
    run: vi.fn(),
    openSample: vi.fn(),
    shortcuts: vi.fn(),
    help: vi.fn(),
    closeDrawing: vi.fn(),
    install: vi.fn(),
    setCadUi: vi.fn(),
  });

  it('groups the items under section headings, keeping My drawings and AutoCAD interface as menu items', async () => {
    const app = menuApp();
    App.prototype.appMenu.call(app, document.body);
    await tick();
    const menu = document.querySelector('.menu');
    expect(menu).toBeTruthy();
    const structure = [...menu.children].map((el) => {
      if (el.classList.contains('menu-header')) return `# ${el.textContent}`;
      if (el.classList.contains('menu-sep')) return '---';
      return el.querySelector('.menu-label')?.textContent;
    });
    expect(structure).toEqual([
      '# File',
      'New',
      'Open...',
      'Save',
      'Save as...',
      'My drawings...',
      'Open sample drawing',
      '---',
      '# Import & export',
      'Import DXF or DWG...',
      'Export...',
      'Plot...',
      '---',
      '# Settings & app',
      'Drawing units...',
      'Purge unused...',
      'Settings...',
      'AutoCAD interface',
      '---',
      '# Help',
      'Keyboard shortcuts',
      'Help',
      'Source code on GitHub',
      '---',
      'Close drawing',
    ]);
    // My drawings... stays a top-level item that runs the MYDRAWINGS command.
    const library = [...menu.querySelectorAll('.menu-item')].find((b) => b.textContent.includes('My drawings'));
    expect(library).toBeTruthy();
    library.click();
    expect(app.run).toHaveBeenCalledWith('MYDRAWINGS');
  });

  it('runs the interface switch and leaves the shortcut text on the items for computers', async () => {
    const app = menuApp();
    App.prototype.appMenu.call(app, document.body);
    await tick();
    const menu = document.querySelector('.menu');
    expect(menu.querySelectorAll('.menu-kbd').length).toBeGreaterThan(0);
    const item = [...menu.querySelectorAll('.menu-item')].find((b) => b.textContent.includes('AutoCAD interface'));
    expect(item.getAttribute('aria-checked')).toBe('false');
    item.click();
    expect(app.setCadUi).toHaveBeenCalledWith(true);
  });

  it('hides the keyboard shortcuts and tightens the headings on touch screens', () => {
    const panels = compact(css('panels.css'));
    expect(panels).toMatch(/\.menu-header \{[^}]*font-size: 10px;[^}]*text-transform: uppercase;/);
    expect(panels).toMatch(/@media \(pointer: coarse\) \{ \.menu-item \{ height: 40px; \}[\s\S]*?\.menu-kbd \{ display: none; \}/);
  });
});

describe('multi-selection on the touch shell', () => {
  const entities = {
    a: { id: 'a', type: 'line', layer: '0', x1: 0, y1: 0, x2: 10, y2: 0 },
    b: { id: 'b', type: 'line', layer: '0', x1: 0, y1: 5, x2: 10, y2: 5 },
  };
  const context = (app, ids = ['a', 'b']) => ({
    doc: {},
    selection: new Set(ids),
    active: null,
    drawing: { get: (id) => entities[id], layerEditable: () => true },
    app,
    grips: [],
  });

  it('shows grips for one selected object but not for several', () => {
    const ctx = context({ isPhoneShell: () => true, cadUi: false });
    Editor.prototype.refreshGrips.call(ctx);
    expect(ctx.grips).toEqual([]);

    ctx.selection = new Set(['a']);
    Editor.prototype.refreshGrips.call(ctx);
    expect(ctx.grips.length).toBe(3);
  });

  it('keeps grips for multiple objects on the classic interface and on desktop', () => {
    const ctx = context({ isPhoneShell: () => true, cadUi: true });
    Editor.prototype.refreshGrips.call(ctx);
    expect(ctx.grips.length).toBe(6);

    ctx.app = { isPhoneShell: () => false, cadUi: false };
    Editor.prototype.refreshGrips.call(ctx);
    expect(ctx.grips.length).toBe(6);

    // An app without the phone-layout helper (older hosts, plain tests) keeps them too.
    ctx.app = {};
    Editor.prototype.refreshGrips.call(ctx);
    expect(ctx.grips.length).toBe(6);
  });
});

describe('compact selection bar', () => {
  it('keeps every button named for assistive tech when phone labels are hidden', () => {
    const app = {
      doc: { selection: new Set([1, 2]) },
      editor: { busy: false, clearSelection: vi.fn() },
      run: vi.fn(),
      showDock: vi.fn(),
    };
    const bar = new SelectionBar(app);
    bar.refresh();
    expect(bar.el.hidden).toBe(false);
    expect(bar.buttons.get('deselect').getAttribute('aria-label')).toBe('Deselect');
    for (const b of bar.el.querySelectorAll('.selbar-btn')) {
      expect(b.getAttribute('aria-label')).toBe(b.textContent);
    }
    expect([...bar.el.querySelectorAll('.selbar-btn')].map((b) => b.getAttribute('aria-label'))).toEqual([
      'Move',
      'Copy',
      'Rotate',
      'Scale',
      'Delete',
      'Properties',
    ]);
  });

  it('lays the touch actions out in one compact row of 44 px buttons', () => {
    const chrome = compact(css('chrome.css'));
    // One row on the touch shell (portrait phones hide the text, keep the icons).
    expect(chrome).toMatch(/\.selbar:not\(\[hidden\]\) \{ display: flex; flex-direction: row; align-items: center;/);
    expect(chrome).toMatch(/\.selbar-btn \{[^}]*min-width: 44px; min-height: 44px;/);
    expect(chrome).toMatch(/\.selbar-deselect \{ min-height: 44px;/);
    expect(chrome).toMatch(/\.selbar-count \{ flex: none; width: 40px; font-size: 10px;/);
    expect(chrome).toMatch(/\.selbar-deselect span, \.selbar-btn span \{ display: none; \}/);
    // Landscape phones bring the text labels back beside the icons.
    expect(chrome).toMatch(/\.selbar-deselect span, \.selbar-btn span \{ display: inline; \}/);
  });
});

describe('44 px touch targets', () => {
  const chrome = compact(css('chrome.css'));
  const rules = {
    'app button': /\.app-btn \{ min-width: 44px; height: 44px;/,
    'undo and redo': /\.qat-btn \{ width: 44px; height: 44px; \}/,
    'layer chip': /\.layer-chip \{ height: 44px;/,
    'title-bar icon buttons (Save, More)': /\.tb-right \.icon-btn\.only-phone \{ width: 44px; height: 44px; \}/,
    'command line buttons': /\.cmd-btn \{ width: 44px; height: 44px; \}/,
    'navigation buttons and toggle': /\.nav-btn, \.viewnav \.nav-toggle \{ width: 44px; height: 44px; \}/,
    'selection actions': /\.selbar-btn \{[^}]*min-width: 44px; min-height: 44px;/,
    'deselect': /\.selbar-btn \{[^}]*flex-direction: row;/,
  };
  for (const [what, pattern] of Object.entries(rules)) {
    it(`${what} are 44 px on the touch shell`, () => {
      expect(chrome).toMatch(pattern);
    });
  }

  it('keeps the narrow-phone layer chip compact so the drawing name fits', () => {
    expect(chrome).toMatch(/@media \(max-width: 430px\) \{ html:not\(\.cad-ui\) \.titlebar \{ gap: 2px; padding: 0 3px; \} html:not\(\.cad-ui\) \.tb-left, html:not\(\.cad-ui\) \.tb-right \{ gap: 1px; \} html:not\(\.cad-ui\) \.layer-chip \{ justify-content: center;[^}]*width: 44px; max-width: 44px; padding: 0; \} html:not\(\.cad-ui\) \.layer-chip-name \{ display: none; \}/);
  });

  it('gives landscape phones a title bar that holds the 44 px buttons', () => {
    expect(chrome).toMatch(/@media \(orientation: landscape\) and \(max-height: 560px\) and \(pointer: coarse\) \{ \.app-root \{ --titlebar-h: 46px;/);
  });
});
