// @vitest-environment jsdom
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';

const toasts = [];
vi.mock('../src/ui/dialog.js', async (orig) => ({
  ...(await orig()),
  toast: vi.fn((message, opts = {}) => {
    toasts.push({ message, ...opts });
    return { remove() {} };
  }),
}));

const { libraryDialog } = await import('../src/ui/dialogs.js');

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
  };
});

const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => {
  await tick();
  await tick();
};

beforeEach(() => {
  toasts.length = 0;
});

afterEach(() => {
  document.querySelectorAll('dialog').forEach((d) => d.remove());
  document.body.replaceChildren();
});

const DAY = Date.UTC(2026, 0, 5, 10, 30);

function makeApp(initial = [], opts = {}) {
  let list = initial.map((e) => ({ ...e }));
  const app = {
    doc: opts.doc === undefined ? { name: 'Drawing1', file: null } : opts.doc,
    isPhoneShell: () => !!opts.phone,
    async myDrawings() {
      if (opts.unreadable) return null;
      if (opts.throws) throw new Error('storage broke');
      return list.map((e) => ({ ...e }));
    },
    openLibraryEntry: vi.fn(async (e) => (opts.openResult === undefined ? { name: e.name } : opts.openResult)),
    saveToLibrary: vi.fn(async (doc, name, { id = null } = {}) => {
      const prev = id ? list.find((e) => e.id === id) : null;
      const entry = { id: prev?.id ?? `new-${list.length + 1}`, name, created: prev?.created ?? DAY, updatedAt: DAY, size: 128, data: new Blob(['x']) };
      list = [...list.filter((e) => e.id !== entry.id), entry];
      return entry;
    }),
    renameLibraryEntry: vi.fn(async (id, name) => {
      const e = list.find((x) => x.id === id);
      if (!e) return null;
      e.name = name;
      return e;
    }),
    deleteLibraryEntry: vi.fn(async (id) => {
      const before = list.length;
      list = list.filter((x) => x.id !== id);
      return list.length !== before;
    }),
    shareLibraryEntry: vi.fn(async () => (opts.shareResult === undefined ? { method: 'share' } : opts.shareResult)),
    exportLibraryEntry: vi.fn(async (e) => (opts.exportResult === undefined ? { name: `${e.name}.cad`, downloaded: true } : opts.exportResult)),
  };
  return app;
}

const openDialogs = () => [...document.querySelectorAll('dialog[open]')];
const topDialog = () => openDialogs().at(-1);
const buttonByText = (dlg, label) => [...dlg.querySelectorAll('button')].find((b) => b.textContent.trim() === label);
const submitPrompt = async (value, okLabel) => {
  const prompt = topDialog();
  const input = prompt.querySelector('input');
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  buttonByText(prompt, okLabel).click();
  await settle();
};

describe('My drawings dialog', () => {
  it('lists saved drawings with their date and size, and the controls for each', async () => {
    const app = makeApp([
      { id: 'a', name: 'Old plan', updatedAt: DAY, size: 512 },
      { id: 'b', name: 'House', updatedAt: DAY + 1000, size: 2 * 1024 * 1024 },
    ]);
    const done = libraryDialog(app);
    const dlg = topDialog();
    expect(dlg.querySelector('.dialog-title').textContent).toBe('My drawings');
    expect(dlg.querySelector('.lib-empty').textContent).toBe('Loading...');
    await settle();

    const items = [...dlg.querySelectorAll('.lib-item')];
    expect(items).toHaveLength(2);
    expect(items.map((i) => i.querySelector('.file-name').textContent)).toEqual(['Old plan', 'House']);
    expect(items[0].querySelector('.file-meta').textContent).toContain('512 B');
    expect(items[1].querySelector('.file-meta').textContent).toContain('2.0 MB');
    expect(items[0].querySelector('.lib-open').getAttribute('aria-label')).toBe('Open Old plan');
    expect([...items[0].querySelectorAll('.lib-act')].map((b) => b.getAttribute('aria-label'))).toEqual([
      'Share Old plan',
      'Export Old plan to a file',
      'Rename Old plan',
      'Delete Old plan',
    ]);
    expect(dlg.querySelector('.lib-save')).toBeTruthy();
    expect(dlg.querySelector('.lib-list').getAttribute('aria-busy')).toBe('false');

    dlg.querySelector('.dialog-x').click();
    await done;
    expect(openDialogs()).toHaveLength(0);
  });

  it('explains the empty list, and when drawings cannot be read', async () => {
    let app = makeApp([]);
    let done = libraryDialog(app);
    await settle();
    let dlg = topDialog();
    expect(dlg.querySelector('.lib-empty').textContent).toContain('No drawings in My drawings yet');
    expect(dlg.querySelector('.lib-empty').textContent).toContain('Save this drawing');
    dlg.querySelector('.dialog-x').click();
    await done;

    app = makeApp([], { doc: null });
    done = libraryDialog(app);
    await settle();
    dlg = topDialog();
    expect(dlg.querySelector('.lib-save')).toBeNull();
    expect(dlg.querySelector('.lib-empty').textContent).toContain('Open or create a drawing');
    dlg.querySelector('.dialog-x').click();
    await done;

    for (const trouble of [{ unreadable: true }, { throws: true }]) {
      app = makeApp([{ id: 'a', name: 'Old plan', updatedAt: DAY, size: 10 }], trouble);
      done = libraryDialog(app);
      await settle();
      dlg = topDialog();
      expect(dlg.querySelectorAll('.lib-item')).toHaveLength(0);
      expect(dlg.querySelector('.lib-empty').textContent).toContain('cannot be read');
      dlg.querySelector('.dialog-x').click();
      await done;
    }
  });

  it('opens as a bottom sheet on the phone touch layout and as a dialog on the computer', async () => {
    const app = makeApp([], { phone: true });
    const done = libraryDialog(app);
    expect(topDialog().classList.contains('sheet')).toBe(true);
    expect(topDialog().classList.contains('size-sheet')).toBe(true);
    expect(topDialog().classList.contains('library-dlg')).toBe(true);
    topDialog().querySelector('.dialog-x').click();
    await done;

    const app2 = makeApp([], { phone: false });
    const done2 = libraryDialog(app2);
    expect(topDialog().classList.contains('sheet')).toBe(false);
    expect(topDialog().classList.contains('size-md')).toBe(true);
    topDialog().querySelector('.dialog-x').click();
    await done2;
  });

  it('opens a drawing on a tap and closes, and stays open when the drawing cannot be opened', async () => {
    const app = makeApp([{ id: 'a', name: 'Old plan', updatedAt: DAY, size: 512 }]);
    let done = libraryDialog(app);
    await settle();
    topDialog().querySelector('.lib-open').click();
    await done;
    expect(app.openLibraryEntry).toHaveBeenCalledWith(expect.objectContaining({ id: 'a', name: 'Old plan' }));
    expect(openDialogs()).toHaveLength(0);

    const failing = makeApp([{ id: 'b', name: 'Broken', updatedAt: DAY, size: 10 }], { openResult: null });
    done = libraryDialog(failing);
    await settle();
    topDialog().querySelector('.lib-open').click();
    await settle();
    expect(failing.openLibraryEntry).toHaveBeenCalledTimes(1);
    expect(openDialogs()).toHaveLength(1);
    topDialog().querySelector('.dialog-x').click();
    await done;
  });

  it('shares and exports a drawing, with a note for each outcome', async () => {
    const entry = { id: 'a', name: 'Old plan', updatedAt: DAY, size: 512 };
    const app = makeApp([entry]);
    const done = libraryDialog(app);
    await settle();
    const shareBtn = () => topDialog().querySelector('[aria-label="Share Old plan"]');
    const exportBtn = () => topDialog().querySelector('[aria-label="Export Old plan to a file"]');

    shareBtn().click();
    await settle();
    expect(app.shareLibraryEntry).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }));
    expect(toasts.at(-1)).toMatchObject({ message: 'Shared Old plan', kind: 'success' });

    app.shareLibraryEntry.mockResolvedValueOnce({ method: 'download', name: 'Old plan.cad' });
    shareBtn().click();
    await settle();
    expect(toasts.at(-1)).toMatchObject({
      message: 'Downloaded Old plan.cad. Send it with any app.',
      kind: 'success',
    });

    // Cancelling the share sheet is quiet.
    app.shareLibraryEntry.mockResolvedValueOnce(null);
    const count = toasts.length;
    shareBtn().click();
    await settle();
    expect(toasts).toHaveLength(count);

    exportBtn().click();
    await settle();
    expect(app.exportLibraryEntry).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }));
    expect(toasts.at(-1)).toMatchObject({
      message: 'Downloaded Old plan.cad. Find it in your downloads folder.',
      kind: 'success',
    });

    app.exportLibraryEntry.mockResolvedValueOnce({ name: 'Old plan.cad' });
    exportBtn().click();
    await settle();
    expect(toasts.at(-1)).toMatchObject({ message: 'Saved Old plan.cad', kind: 'success' });

    topDialog().querySelector('.dialog-x').click();
    await done;
  });

  it('renames an entry, checking the new name first and dropping a drawing extension', async () => {
    const app = makeApp([{ id: 'a', name: 'Old plan', updatedAt: DAY, size: 512 }]);
    const done = libraryDialog(app);
    await settle();
    topDialog().querySelector('[aria-label="Rename Old plan"]').click();
    expect(openDialogs()).toHaveLength(2);
    const prompt = topDialog();
    expect(prompt.querySelector('.dialog-title').textContent).toBe('Rename drawing');
    expect(prompt.querySelector('input').value).toBe('Old plan');

    // An empty name is refused in the prompt without touching the drawing.
    await submitPrompt('   ', 'Rename');
    expect(openDialogs()).toHaveLength(2);
    expect(topDialog().querySelector('.field-error').textContent).toBe('Enter a name for the drawing.');
    expect(app.renameLibraryEntry).not.toHaveBeenCalled();

    // Names with path or wildcard characters are refused too.
    await submitPrompt('a/b', 'Rename');
    expect(topDialog().querySelector('.field-error').textContent).toContain('cannot contain');
    expect(app.renameLibraryEntry).not.toHaveBeenCalled();

    await submitPrompt('House.cad', 'Rename');
    expect(app.renameLibraryEntry).toHaveBeenCalledWith('a', 'House');
    expect(openDialogs()).toHaveLength(1);
    expect(topDialog().querySelector('.file-name').textContent).toBe('House');

    topDialog().querySelector('.dialog-x').click();
    await done;
  });

  it('deletes an entry only after confirmation', async () => {
    const app = makeApp([{ id: 'a', name: 'Old plan', updatedAt: DAY, size: 512 }]);
    const done = libraryDialog(app);
    await settle();
    const deleteBtn = () => topDialog().querySelector('[aria-label="Delete Old plan"]');

    deleteBtn().click();
    expect(openDialogs()).toHaveLength(2);
    const confirm = topDialog();
    expect(confirm.querySelector('.dialog-title').textContent).toBe('Delete drawing?');
    expect(confirm.querySelector('.dialog-text').textContent).toContain('"Old plan"');
    buttonByText(confirm, 'Cancel').click();
    await settle();
    expect(app.deleteLibraryEntry).not.toHaveBeenCalled();
    expect(topDialog().querySelectorAll('.lib-item')).toHaveLength(1);

    deleteBtn().click();
    const again = topDialog();
    buttonByText(again, 'Delete').click();
    await settle();
    expect(app.deleteLibraryEntry).toHaveBeenCalledWith('a');
    expect(openDialogs()).toHaveLength(1);
    expect(topDialog().querySelectorAll('.lib-item')).toHaveLength(0);
    expect(topDialog().querySelector('.lib-empty').textContent).toContain('No drawings in My drawings yet');

    topDialog().querySelector('.dialog-x').click();
    await done;
  });

  it('saves the open drawing, dropping an extension and asking before replacing another drawing', async () => {
    const doc = { name: 'Drawing1', file: null };
    const app = makeApp([{ id: 'x', name: 'Plan', updatedAt: DAY, size: 512 }], { doc });
    const done = libraryDialog(app);
    await settle();
    topDialog().querySelector('.lib-save').click();
    expect(openDialogs()).toHaveLength(2);
    const prompt = topDialog();
    expect(prompt.querySelector('.dialog-title').textContent).toBe('Save in My drawings');
    expect(prompt.querySelector('input').value).toBe('Drawing1');

    // A different name saves a new entry.
    await submitPrompt('Sketch.dwg', 'Save');
    expect(app.saveToLibrary).toHaveBeenLastCalledWith(doc, 'Sketch', { id: null });
    expect([...topDialog().querySelectorAll('.file-name')].map((n) => n.textContent)).toEqual(['Plan', 'Sketch']);

    // A name already in the list asks before replacing it.
    topDialog().querySelector('.lib-save').click();
    await submitPrompt('plan', 'Save');
    expect(openDialogs()).toHaveLength(2);
    const replace = topDialog();
    expect(replace.querySelector('.dialog-title').textContent).toBe('Replace drawing?');
    expect(replace.querySelector('.dialog-text').textContent).toContain('"Plan"');
    buttonByText(replace, 'Cancel').click();
    await settle();
    expect(app.saveToLibrary).toHaveBeenCalledTimes(1);
    expect(openDialogs()).toHaveLength(1);

    topDialog().querySelector('.lib-save').click();
    await submitPrompt('plan', 'Save');
    buttonByText(topDialog(), 'Replace').click();
    await settle();
    expect(app.saveToLibrary).toHaveBeenLastCalledWith(doc, 'plan', { id: 'x' });
    expect(openDialogs()).toHaveLength(1);
    expect([...topDialog().querySelectorAll('.file-name')].map((n) => n.textContent)).toEqual(['Sketch', 'plan']);

    topDialog().querySelector('.dialog-x').click();
    await done;
  });

  it('saves a drawing from My drawings back to its own entry without asking to replace', async () => {
    const doc = { name: 'Plan', file: { source: 'library', libraryId: 'x', kind: 'native', name: 'Plan.cad', path: null } };
    const app = makeApp([{ id: 'x', name: 'Plan', updatedAt: DAY, size: 512 }], { doc });
    const done = libraryDialog(app);
    await settle();
    topDialog().querySelector('.lib-save').click();
    await submitPrompt('Plan', 'Save');
    expect(openDialogs()).toHaveLength(1);
    expect(app.saveToLibrary).toHaveBeenCalledWith(doc, 'Plan', { id: 'x' });
    topDialog().querySelector('.dialog-x').click();
    await done;
  });
});
