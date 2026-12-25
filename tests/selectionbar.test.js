// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { SelectionBar } from '../src/ui/selectionbar.js';
import { CommandLine } from '../src/ui/commandline.js';
import { buildRegistry } from '../src/editor/commands/index.js';
import { App } from '../src/app.js';

function setup(ids = [1, 2]) {
  const runs = [];
  const docks = [];
  const doc = { selection: new Set(ids) };
  const editor = { busy: false, clearSelection: vi.fn() };
  const app = {
    doc,
    editor,
    run: vi.fn((name) => runs.push(name)),
    showDock: vi.fn((id) => docks.push(id)),
  };
  const bar = new SelectionBar(app);
  editor.clearSelection.mockImplementation(() => {
    doc.selection = new Set();
    bar.refresh();
  });
  document.body.append(bar.el);
  return { app, doc, editor, bar, runs, docks };
}

const labels = (bar) => [...bar.el.querySelectorAll('.selbar-btn')].map((b) => b.textContent);

describe('selection action bar', () => {
  it('shows the count and the actions while objects are selected, and hides when idle or busy', () => {
    const { doc, editor, bar } = setup();
    expect(bar.el.hidden).toBe(true);
    expect(bar.el.getAttribute('role')).toBe('toolbar');
    expect(bar.el.getAttribute('aria-label')).toBe('Selected objects');

    bar.refresh();
    expect(bar.el.hidden).toBe(false);
    expect(bar.countEl.textContent).toBe('2 selected');
    expect(labels(bar)).toEqual(['Move', 'Copy', 'Rotate', 'Scale', 'Delete', 'Properties']);
    expect(bar.buttons.get('deselect').textContent).toBe('Deselect');
    expect([...bar.el.querySelectorAll('[data-action]')].map((b) => b.dataset.action)).toEqual([
      'deselect',
      'MOVE',
      'COPY',
      'ROTATE',
      'SCALE',
      'ERASE',
      'properties',
    ]);

    doc.selection = new Set([7]);
    bar.refresh();
    expect(bar.el.hidden).toBe(false);
    expect(bar.countEl.textContent).toBe('1 selected');

    // A command in progress hides the bar; the selection comes back after it.
    editor.busy = true;
    bar.refresh();
    expect(bar.el.hidden).toBe(true);
    editor.busy = false;
    bar.refresh();
    expect(bar.el.hidden).toBe(false);

    doc.selection = new Set();
    bar.refresh();
    expect(bar.el.hidden).toBe(true);
  });

  it('runs the modify commands, opens Properties and deselects', () => {
    const { bar, editor, runs, docks } = setup();
    bar.refresh();
    for (const name of ['MOVE', 'COPY', 'ROTATE', 'SCALE', 'ERASE']) bar.buttons.get(name).click();
    expect(runs).toEqual(['MOVE', 'COPY', 'ROTATE', 'SCALE', 'ERASE']);
    bar.buttons.get('properties').click();
    expect(docks).toEqual(['properties']);
    bar.buttons.get('deselect').click();
    expect(editor.clearSelection).toHaveBeenCalledTimes(1);
    expect(bar.el.hidden).toBe(true);
  });

  it('waits for the editor to report the new selection after Deselect, instead of hiding on its own', () => {
    const { app, doc, bar } = setup();
    bar.refresh();
    app.editor.clearSelection = vi.fn(() => (doc.selection = new Set()));
    bar.buttons.get('deselect').click();
    // The app refreshes the bar through selectionChanged() after the editor clears the selection.
    expect(app.editor.clearSelection).toHaveBeenCalledTimes(1);
    expect(bar.el.hidden).toBe(false);
    bar.refresh();
    expect(bar.el.hidden).toBe(true);
  });
});

describe('selection bar in the command line', () => {
  function makeCommandLine() {
    const editor = { spaceSubmits: true, request: null, submit() {}, drawOverlay() {}, cancel() {} };
    const app = {
      editor,
      commands: buildRegistry(),
      focusCanvas() {},
      run() {},
    };
    const cl = new CommandLine(app);
    document.body.append(cl.el);
    return { cl, app };
  }

  it('sits above the command line inside the command line region, so the view insets include it', () => {
    const { cl } = makeCommandLine();
    const selbar = cl.el.querySelector('.selbar');
    expect(selbar).toBe(cl.selbar.el);
    expect(cl.line.contains(selbar)).toBe(false);
    expect(selbar.nextElementSibling).toBe(cl.line);
    expect(selbar.hidden).toBe(true);
    cl.el.remove();
  });

  it('rises the view insets and the UCS icon by the height of the selection bar', () => {
    const rect = (o) => ({ left: 0, right: 390, width: 390, top: 0, bottom: 0, height: 0, ...o });
    const makeApp = (barRect) => {
      const app = Object.create(App.prototype);
      app.shell = {
        canvasWrap: {
          getBoundingClientRect: () => rect({ top: 82, bottom: 787, height: 705 }),
          querySelector: () => null,
        },
        nav: { getBoundingClientRect: () => rect() },
      };
      app.cmdline = {
        line: { getBoundingClientRect: () => rect({ top: 743, bottom: 787, height: 44 }) },
        selbar: { el: { getBoundingClientRect: () => barRect } },
      };
      return app;
    };

    // A bar shown above the 44 px input line covers 85 px of the drawing area.
    const shown = makeApp(rect({ top: 658, bottom: 743, height: 85 }));
    expect(shown.viewInsets().bottom).toBe(787 - 658);
    expect(shown.ucsLift()).toBe(787 - 658 + 8);
    expect(shown.cmdlineTop(shown.cmdline.line.getBoundingClientRect())).toBe(658);

    // Hidden (a computer, the classic interface, or during a command) it has no box and changes nothing.
    const hidden = makeApp(rect());
    expect(hidden.viewInsets().bottom).toBe(787 - 743);
    expect(hidden.ucsLift()).toBe(787 - 743 + 8);
    expect(hidden.cmdlineTop(hidden.cmdline.line.getBoundingClientRect())).toBe(743);
  });

  it('appears when the app reports a selection and steps aside during a command', () => {
    const { cl, app } = makeCommandLine();
    const doc = { selection: new Set([1]) };
    const editor = { busy: false, clearSelection() {} };
    Object.assign(app, {
      doc,
      docs: [],
      editor,
      properties: { refresh() {} },
      ribbon: { refresh() {} },
      cmdline: cl,
      updateTitle() {},
      updateUndo() {},
    });
    app.shell = {
      canvasWrap: { classList: { toggle() {} } },
      phonebar: { classList: { toggle() {} } },
      doctabs: document.createElement('div'),
    };
    App.prototype.selectionChanged.call(app);
    expect(cl.selbar.el.hidden).toBe(false);
    expect(cl.selbar.countEl.textContent).toBe('1 selected');

    editor.busy = true;
    App.prototype.commandChanged.call(app, { name: 'MOVE' });
    expect(cl.selbar.el.hidden).toBe(true);

    doc.selection = new Set();
    editor.busy = false;
    App.prototype.commandChanged.call(app, null);
    expect(cl.selbar.el.hidden).toBe(true);

    doc.selection = new Set([1, 2]);
    App.prototype.selectionChanged.call(app);
    expect(cl.selbar.el.hidden).toBe(false);
    expect(cl.selbar.countEl.textContent).toBe('2 selected');
    cl.el.remove();
  });
});
