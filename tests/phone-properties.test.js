// @vitest-environment jsdom
/**
 * Properties must not open by itself when an object is selected with a quick
 * second tap on a phone's touch shell; it opens from the selection bar's
 * Properties button, from a mouse double-click, or on the classic interface.
 */
import { describe, it, expect, vi } from 'vitest';
import { App } from '../src/app.js';
import { SelectionBar } from '../src/ui/selectionbar.js';

function setup({ phone = true, cadUi = false, entity = { id: 1, type: 'line' } } = {}) {
  const drawing = { get: vi.fn((id) => (id === 1 ? entity : null)) };
  const app = {
    doc: { drawing, selection: new Set() },
    editor: {
      busy: false,
      setSelection: vi.fn(),
      run: vi.fn(),
      clearSelection: vi.fn(),
      renderer: { setHidden: vi.fn(), setPreview: vi.fn() },
    },
    isPhoneShell: () => phone,
    cadUi,
    showDock: vi.fn(),
    run: vi.fn(),
  };
  return app;
}

describe('Properties on the phone touch shell', () => {
  it('selects an object on a touch double-tap without opening Properties', () => {
    const app = setup();
    App.prototype.editEntity.call(app, 1, 'touch');
    expect(app.editor.setSelection).toHaveBeenCalledWith([1]);
    expect(app.showDock).not.toHaveBeenCalled();
    expect(app.editor.run).not.toHaveBeenCalled();

    // The selection bar still offers Properties right beside Delete.
    app.doc.selection = new Set([1]);
    const bar = new SelectionBar(app);
    bar.refresh();
    expect(bar.el.hidden).toBe(false);
    bar.buttons.get('properties').click();
    expect(app.showDock).toHaveBeenCalledWith('properties');
  });

  it('opens Properties on a mouse double-click and on the classic AutoCAD interface', () => {
    const desktop = setup({ phone: false });
    App.prototype.editEntity.call(desktop, 1, 'mouse');
    expect(desktop.showDock).toHaveBeenCalledWith('properties');
    expect(desktop.editor.setSelection).toHaveBeenCalledWith([1]);

    // Older callers without a source count as a mouse.
    const plain = setup({ phone: false });
    App.prototype.editEntity.call(plain, 1);
    expect(plain.showDock).toHaveBeenCalledWith('properties');

    // Touch with the classic interface keeps the desktop behaviour.
    const classic = setup({ phone: true, cadUi: true });
    App.prototype.editEntity.call(classic, 1, 'touch');
    expect(classic.showDock).toHaveBeenCalledWith('properties');

    // A touch on a computer-sized window (narrow desktop window) also opens it.
    const narrow = setup({ phone: true });
    App.prototype.editEntity.call(narrow, 1, 'mouse');
    expect(narrow.showDock).toHaveBeenCalledWith('properties');
  });

  it('still edits text, mtext and leaders in place', () => {
    for (const entity of [
      { id: 1, type: 'text', value: 'Hi' },
      { id: 1, type: 'mtext', value: 'Hi' },
      { id: 1, type: 'leader', text: 'Hi' },
    ]) {
      const app = setup({ entity });
      App.prototype.editEntity.call(app, 1, 'touch');
      expect(app.editor.run).toHaveBeenCalledTimes(1);
      expect(app.editor.run.mock.calls[0][0]).toMatchObject({ name: 'TEXTEDIT' });
      expect(app.editor.setSelection).not.toHaveBeenCalled();
      expect(app.showDock).not.toHaveBeenCalled();
    }
  });
});
