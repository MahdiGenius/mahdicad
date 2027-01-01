/**
 * Application controller: open drawings, the active view, panels, files,
 * settings, theme and keyboard shortcuts.
 */
import { h, clear, MOD } from './ui/dom.js';
import { icon } from './ui/icons.js';
import { showMenu, closeMenus } from './ui/menu.js';
import { toast, unsavedDialog, promptDialog, openDialog } from './ui/dialog.js';
import { installTooltips } from './ui/tooltip.js';
import { buildShell, renderDocTabs } from './ui/shell.js';
import { PHONE_TABS, PHONE_MEDIA } from './ui/phone-tools.js';
import { APP_NAME, REPO_URL } from './brand.js';
import { Ribbon } from './ui/ribbon.js';
import { CommandLine } from './ui/commandline.js';
import { StatusBar } from './ui/statusbar.js';
import { showLayerMenu } from './ui/combos.js';
import { pushBack, installBack } from './ui/back.js';
import { watchInstall, offerInstall, installKind, isStandalone, scheduleInstallReminder } from './ui/install.js';
import { loadArabicFont, loadLatinFont } from './core/text/arabic-font.js';
import { loadHarfBuzz } from './core/text/shaping.js';
import { bindViewportHeight } from './ui/viewport.js';
import { haptic } from './ui/haptics.js';
import { colorCss } from './core/colors.js';
import { PropertiesPalette } from './ui/properties.js';
import { LayerManager } from './ui/layers.js';
import { BlockLibrary } from './ui/blocks.js';
import { TextEditor, preloadEditorFonts } from './ui/textedit.js';
import { hatchTab } from './ui/hatchtab.js';
import * as dialogs from './ui/dialogs.js';
import { Drawing } from './core/drawing.js';
import { tableKey } from './core/schema.js';
import { sampleDrawing } from './core/sample.js';
import { SpatialIndex } from './core/spatial.js';
import { STANDARD_LINETYPES } from './core/linetypes.js';
import { Camera } from './render/camera.js';
import { Renderer } from './render/renderer.js';
import { Overlay } from './editor/overlay.js';
import { Editor, DEFAULT_SETTINGS, CancelError } from './editor/editor.js';
import { buildRegistry } from './editor/commands/index.js';
import { textFrameEntity, boxFrameEntity, leaderTextLayout, textColorCss } from './editor/commands/annotate.js';
import { layoutText, layoutMText } from './core/text/layout.js';
import { encodeDrawing, decodeDrawing, fileKind, kindExt, baseName, VERSION as NATIVE_VERSION } from './io/native.js';
import { importDxf, exportDxf, exportDwg } from './io/dxf-client.js';
import * as storage from './io/storage.js';
import { takeSharedFiles } from './io/share.js';

const SETTINGS_KEY = 'cad.settings';
const THEME_KEY = 'cad.theme';
const INTERFACE_KEY = 'cad.interface';
const DOCK_KEY = 'cad.dock';
const AUTOSAVE_MS = 1500;
const SETTING_DEFAULTS = { ...DEFAULT_SETTINGS, showUcs: true, showCmdLine: true, trackpadPan: true };

let docSeq = 0;

class Doc {
  constructor(drawing, name) {
    this.id = `d${Date.now().toString(36)}${(++docSeq).toString(36)}`;
    this.drawing = drawing;
    this.index = new SpatialIndex(drawing);
    this.name = name;
    this.view = null;
    // A zoom extents is waiting for the canvas or for this drawing to be active.
    this.fitPending = false;
    this.viewStack = [];
    this.selection = new Set();
    this.file = null;
  }
}

export class App {
  constructor(root) {
    this.root = root;
    this.docs = [];
    this.doc = null;
    this.commands = buildRegistry();
    this.settings = { ...SETTING_DEFAULTS, ...usableSettings(loadJSON(SETTINGS_KEY, {})) };
    this.themePref = loadTheme();
    // Classic AutoCAD chrome (ribbon, status bar, ViewCube) on phones and tablets, instead of the tabbed touch sheets.
    this.cadUi = loadCadUi();
    document.documentElement.classList.toggle('cad-ui', this.cadUi);
    this.clipboard = null;
    this._autosaveTimers = new Map();
    this._autosaving = new Set();
    // Catch the browser's install prompt early, before the first drawing is restored.
    watchInstall(this);
  }

  // Boot ------------------------------------------------------------------------

  async start() {
    // The URL this page was opened with; the launch queue reports it again on a fresh launch.
    this._openedWith = location.href;
    const shell = buildShell(this);
    this.shell = shell;
    this.root.append(shell.root);
    installTooltips(document);

    this.ribbon = new Ribbon(this);
    shell.root.querySelector('.ribbon-slot').replaceWith(this.ribbon.el);
    this.cmdline = new CommandLine(this);
    shell.canvasWrap.append(this.cmdline.el);
    this.status = new StatusBar(this);
    shell.root.querySelector('.status-slot').replaceWith(this.status.el);
    this.properties = new PropertiesPalette(this);
    this.layers = new LayerManager(this);
    this.blocks = new BlockLibrary(this);
    this.textEditor = new TextEditor(this);

    this.camera = new Camera();
    try {
      this.renderer = new Renderer(shell.glCanvas, this.camera);
      this.renderer.onWarning = (w) => {
        if (w !== 'hatch-dense') return;
        this.cmdline?.log(
          'A hatch pattern is too dense to draw line by line, so it is shown as a tint. Increase its pattern scale to see the lines.',
          'muted',
        );
      };
    } catch (err) {
      this.fatal('This app needs WebGL2, which this browser or device does not provide. Try a current version of Chrome, Edge, Firefox or Safari.', err);
      return;
    }
    this.overlay = new Overlay(shell.overlay);
    this.editor = new Editor({
      el: shell.overlay,
      renderer: this.renderer,
      camera: this.camera,
      overlay: this.overlay,
      commands: this.commands,
      settings: this.settings,
      app: this,
      ui: this.editorUI(),
    });
    this.editor.editText = (opts) => this.editText(opts);
    this.settings = this.editor.settings;

    this.applyTheme();
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => this.applyTheme());
    this.observeSize();
    // On phones the on-screen keyboard shrinks the visible page (iOS Safari reports it through visualViewport).
    this._unbindViewport = bindViewportHeight();
    this.bindKeys();
    installBack();
    this.bindDrop();
    this.bindDock();
    this.renderPhonebar();
    this.applySettings();

    // Only one tab restores and records the session; others start fresh.
    this.ownsSession = await storage.acquireSessionLock();
    // An installed app is a deliberate place to keep drawings: ask the browser not to evict them.
    if (isStandalone()) this.protectStorage();
    if (this.ownsSession) await this.restoreSession();
    // Launch shortcuts and files shared from other apps arrive as query parameters:
    //   ?new=1      start a blank drawing (app shortcut)
    //   ?open=1     ask for a file to open (app shortcut)
    //   ?library=1  open My drawings (app shortcut)
    //   ?shared=ID  a file shared to MahdiCAD from another app (service worker)
    //   ?sample     the built-in sample drawing
    const params = new URLSearchParams(location.search);
    const launch = {
      sample: params.has('sample'),
      fresh: params.has('new'),
      open: params.has('open'),
      library: params.has('library'),
      shared: params.get('shared'),
    };
    const fromLaunch = !!(launch.sample || launch.fresh || launch.open || launch.library || launch.shared);
    if (fromLaunch) {
      // Open each once, not again on every reload.
      for (const k of ['sample', 'new', 'open', 'library', 'shared']) params.delete(k);
      history.replaceState(null, '', `${location.pathname}${params.size ? `?${params}` : ''}${location.hash}`);
    }
    if (launch.sample) this.openSample();
    if (launch.fresh) this.newDrawing();
    if (!this.docs.length) this.newDrawing();
    if (launch.library) this.myDrawingsDialog();
    if (launch.open) this.openFilePrompt();
    if (launch.shared) await this.openShared(launch.shared);
    // Reopen the palettes from last time (desktop chrome only; on the touch layout they open as sheets).
    if (this.dockActive && this.dockOpen.has(this.dockActive) && innerWidth >= 1024 && (this.cadUi || !this.isPhoneShell())) this.showDock(this.dockActive);

    this.handleLaunchItems();
    window.addEventListener('beforeunload', (e) => {
      // A recovery copy still being written may not finish before unload.
      const pending = this._autosaveTimers.size > 0 || this._autosaving.size > 0;
      this.flushAutosave();
      // Without working recovery copies, unsaved work would be lost.
      if (this.docs.some((d) => d.drawing.modified) && (pending || !this.ownsSession || this.recoveryFailed)) {
        e.preventDefault();
        e.returnValue = '';
      }
    });
    // Mobile browsers often skip beforeunload; save recovery copies when hidden.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'hidden') return;
      this.flushAutosave();
    });
    window.addEventListener('pagehide', () => {
      this.flushAutosave();
    });
    // Phones and tablets have the tabbed tool bar instead of the ribbon, and usually no F1 key.
    const phone = this.isPhoneShell();
    this.cmdline.log(phone ? 'Ready. Pick a tool or type a command.' : 'Ready. Type a command, or pick a tool from the ribbon. Press F1 for help.', 'muted');
    if (!this.ownsSession) toast('The app is also open in another tab. Drawings in this tab are not kept for recovery, so save your work.', { timeout: 9000 });
    // A quiet, occasional reminder to install the app (never in the installed app).
    scheduleInstallReminder(this);
    // Arabic and Latin text are set in real outline fonts (complete Amiri and
    // Arimo, bundled offline); until they arrive layout uses the stroke glyphs,
    // then redraws. The in-place editor uses the same files as web fonts so
    // its letters and advances match the canvas.
    const rebuildText = () => {
      this.renderer?.rebuildAll();
      this.editor?.drawOverlay();
    };
    loadArabicFont(rebuildText);
    loadLatinFont(rebuildText);
    // HarfBuzz shapes the canvas text with the same OpenType engine as the
    // browser's editor; it loads in parallel and redraws when ready.
    loadHarfBuzz(rebuildText);
    preloadEditorFonts();
  }

  fatal(message, err) {
    console.error(err);
    clear(this.shell.canvasWrap).append(h('div.fatal', { role: 'alert' }, icon('warning', 28), h('p', message)));
  }

  editorUI() {
    return {
      prompt: (text, options, def) => this.cmdline.prompt(text, options, def),
      log: (text, kind) => this.cmdline.log(text, kind),
      coords: (x, y, base) => this.status.setCoords(x, y, base),
      input: () => this.cmdline.value(),
      setInput: (v) => this.cmdline.setValue(v),
      contextMenu: (x, y, items) => this.contextMenu(x, y, items),
      toast: (msg) => toast(msg),
      selectionChanged: () => this.selectionChanged(),
      viewChanged: () => this.viewChanged(),
      viewInsets: () => this.viewInsets(),
      locatorInsets: () => this.locatorInsets(),
      ucsLift: () => this.ucsLift(),
      commandChanged: (def) => this.commandChanged(def),
      editEntity: (id, source) => this.editEntity(id, source),
      chooseBlock: () => this.blocks.choose(),
      showHatchPanel: (st, onChange) => this.showHatchTab(st, onChange),
      haptic: (kind) => haptic(kind),
    };
  }

  // Documents -------------------------------------------------------------------

  nextName() {
    let i = 1;
    const names = new Set(this.docs.map((d) => d.name));
    while (names.has(`Drawing${i}`)) i++;
    return `Drawing${i}`;
  }

  addDoc(drawing, name, file = null, id = null) {
    // Not beside an imported DASHED: names ignore case.
    for (const lt of STANDARD_LINETYPES) if (!tableKey(drawing.linetypes, lt.name)) drawing.linetypes.set(lt.name, { ...lt });
    const doc = new Doc(drawing, name);
    if (id) doc.id = id;
    doc.file = file;
    drawing.on((change) => this.onChange(doc, change));
    this.docs.push(doc);
    this.activate(doc, true);
    this.saveSession();
    return doc;
  }

  newDrawing() {
    const doc = this.addDoc(new Drawing(), this.nextName());
    this.whenSized(() => {
      if (this.doc !== doc) return;
      // An empty A4-landscape-sized area in millimetres.
      doc.fitPending = false;
      this.camera.fit(-10, -10, 290, 200);
      this.editor.viewChanged();
      doc.view = this.camera.state;
    });
    return doc;
  }

  activate(doc, fresh = false) {
    if (this.doc === doc && !fresh) return;
    if (this.doc) this.doc.view = this.camera.state;
    if (this.editor.busy) this.editor.cancelAll();
    this.doc = doc;
    this.renderer.setDrawing(doc.drawing);
    // One drawing hides the tab row on the touch shell: apply that before the fit is
    // measured, so the opening view fills the drawing area the canvas really has.
    this.shell?.doctabs?.parentElement?.classList.toggle('single', this.docs.length < 2);
    if (doc.view && !doc.fitPending) this.camera.state = doc.view;
    else this.zoomExtentsSoon(doc);
    this.editor.attach(doc);
    this.shell.emptyState.hidden = true;
    this.cmdline?.selbar?.refresh();
    this.refreshAll();
    this.saveSession();
  }

  /**
   * Zoom doc to its extents once the canvas is sized. Waits until doc is
   * active, and is cancelled by a view set meanwhile (fitPending = false).
   */
  zoomExtentsSoon(doc = this.doc) {
    if (!doc) return;
    doc.fitPending = true;
    this.whenSized(() => {
      if (!doc.fitPending || this.doc !== doc) return;
      doc.fitPending = false;
      this.editor.zoomExtents();
      doc.view = this.camera.state;
    });
  }

  /** Run fn once the canvas has its real size (immediately if it already has). */
  whenSized(fn) {
    if (this.camera.width > 1 && this._sized) requestAnimationFrame(fn);
    else (this._afterSize ||= []).push(fn);
  }

  onChange(doc, change) {
    doc.index.applyChange(change);
    if (doc === this.doc) {
      this.renderer.applyChange(change);
      // Drop deleted objects from the selection, and objects that can no
      // longer be edited (their layer was locked, frozen or turned off).
      let dropped = false;
      const d = doc.drawing;
      const check = change.tableNames.has('layers') ? [...doc.selection] : change.ids;
      for (const id of check) {
        if (!doc.selection.has(id)) continue;
        const e = d.entities.get(id);
        if (!e || !d.layerEditable(e.layer)) {
          doc.selection.delete(id);
          dropped = true;
        }
      }
      if (dropped) {
        this.renderer.setSelection(doc.selection);
        this.cmdline?.selbar?.refresh();
      }
      this.editor.refreshGrips();
      this.editor.drawOverlay();
      this.scheduleRefresh(change);
    }
    this.scheduleAutosave(doc);
  }

  scheduleRefresh(change) {
    this._pendingTables = this._pendingTables || !!(change?.tables || change?.header || change?.blocks?.size);
    if (this._refreshRaf) return;
    this._refreshRaf = requestAnimationFrame(() => {
      this._refreshRaf = 0;
      const tables = this._pendingTables;
      this._pendingTables = false;
      this.properties.refresh();
      this.ribbon.refresh();
      this.updateTitle();
      this.updateLayerChip();
      renderDocTabs(this, this.shell.doctabs);
      this.updateUndo();
      if (tables || this.layers.el.isConnected) this.layers.refresh();
      if (tables) this.blocks.refresh();
      this.status.refresh();
    });
  }

  refreshAll() {
    this._pendingTables = true;
    this.scheduleRefresh();
  }

  updateTitle() {
    const d = this.doc;
    if (!d) {
      this.shell.title.textContent = APP_NAME;
      document.title = APP_NAME;
    } else {
      clear(this.shell.title).append(h('span.title-name', d.name));
      if (d.drawing.modified) this.shell.title.append(h('span.title-mod', 'Edited'));
      document.title = `${d.drawing.modified ? '* ' : ''}${d.name} - ${APP_NAME}`;
    }
    // The phone title bar Save button lights up while the drawing has unsaved edits.
    const save = this.shell?.saveBtn;
    if (save) {
      const dirty = !!d?.drawing.modified;
      save.disabled = !d;
      save.classList.toggle('dirty', dirty);
      save.dataset.dirty = String(dirty);
      save.dataset.tip = dirty ? 'Save changes' : 'Save';
    }
  }

  updateUndo() {
    const d = this.doc?.drawing;
    const u = this.shell.undoBtn,
      r = this.shell.redoBtn;
    u.disabled = !d?.canUndo;
    r.disabled = !d?.canRedo;
    u.dataset.tip = d?.undoLabel ? `Undo ${d.undoLabel}` : 'Undo';
    r.dataset.tip = d?.redoLabel ? `Redo ${d.redoLabel}` : 'Redo';
  }

  selectionChanged() {
    this.properties.refresh();
    this.ribbon.refresh();
    this.cmdline?.selbar?.refresh();
  }

  viewChanged() {
    if (this.doc) this.doc.view = this.camera.state;
    clearTimeout(this._viewSave);
    this._viewSave = setTimeout(() => this.properties.refresh(), 200);
  }

  commandChanged(def) {
    this.shell.canvasWrap.classList.toggle('in-command', !!def);
    this.shell.phonebar.classList.toggle('in-command', !!def);
    // The selection actions step aside while a command runs and come back with it.
    this.cmdline?.selbar?.refresh();
    // A finished command's steps were just grouped (or dropped as no change):
    // only the edited mark, the undo button and the recovery copy can be stale.
    if (!def && this.doc) {
      this.updateTitle();
      renderDocTabs(this, this.shell.doctabs);
      this.updateUndo();
      if (this.doc._recModified && !this.doc.drawing.modified) this.scheduleAutosave(this.doc);
    }
  }

  async closeDrawing(arg) {
    const doc = arg instanceof Doc ? arg : this.doc;
    if (!doc || doc._closing) return;
    if (doc.drawing.modified) {
      // Guard only the prompt: a save started meanwhile must not open a second one.
      doc._closing = true;
      let r;
      try {
        r = await unsavedDialog(doc.name);
      } finally {
        doc._closing = false;
      }
      if (r === null) return;
      if (r === 'save' && !(await this.save(doc))) return;
    }
    const i = this.docs.indexOf(doc);
    // Already closed while the prompt or save was pending.
    if (i < 0) return;
    this.docs.splice(i, 1);
    clearTimeout(this._autosaveTimers.get(doc.id));
    this._autosaveTimers.delete(doc.id);
    storage.recovery.delete(doc.id);
    if (this.doc === doc) {
      this.doc = null;
      const next = this.docs[Math.min(i, this.docs.length - 1)];
      if (next) this.activate(next);
      else this.showStart();
    }
    renderDocTabs(this, this.shell.doctabs);
    this.saveSession();
  }

  async closeOthers(keep) {
    for (const d of [...this.docs]) if (d !== keep) await this.closeDrawing(d);
  }

  showStart() {
    this.editor.detach();
    this.renderer.setDrawing(new Drawing());
    // Palettes have nothing to show without a drawing.
    for (const id of [...this.dockOpen]) this.closeDock(id);
    const es = this.shell.emptyState;
    es.hidden = false;
    clear(es).append(
      h(
        'div.start',
        h('h2', 'No drawing open'),
        h(
          'div.start-actions',
          h('button.btn.primary', { type: 'button', onClick: () => this.newDrawing() }, icon('file-plus', 16), 'New drawing'),
          h('button.btn', { type: 'button', onClick: () => this.open() }, icon('folder-open', 16), 'Open'),
          h('button.btn', { type: 'button', onClick: () => this.myDrawingsDialog() }, icon('folder', 16), 'My drawings'),
          h('button.btn', { type: 'button', onClick: () => this.openSample() }, icon('file-text', 16), 'Sample drawing'),
        ),
      ),
    );
    this.cmdline?.selbar?.refresh();
    this.updateTitle();
  }

  /** Open the built-in sample drawing in a new tab. */
  openSample() {
    const doc = this.addDoc(sampleDrawing(), 'Sample plate');
    this.zoomExtentsSoon(doc);
    return doc;
  }

  // Autosave and session ----------------------------------------------------------

  scheduleAutosave(doc) {
    clearTimeout(this._autosaveTimers.get(doc.id));
    this._autosaveTimers.set(
      doc.id,
      setTimeout(() => {
        this._autosaveTimers.delete(doc.id);
        this.autosave(doc);
      }, AUTOSAVE_MS),
    );
  }

  /**
   * Write a recovery copy. Copies of one drawing are written one at a time:
   * two at once could finish in either order and leave the older one stored.
   * Asked again meanwhile, one more copy follows the one being written.
   */
  autosave(doc) {
    if (doc._autosaveNext) return doc._autosaveNext;
    let p;
    if (doc._autosaveRun) {
      p = doc._autosaveNext = doc._autosaveRun.then(() => {
        doc._autosaveNext = null;
        return this._autosave(doc);
      });
    } else p = this._autosave(doc);
    doc._autosaveRun = p;
    this._autosaving.add(p);
    p.finally(() => {
      this._autosaving.delete(p);
      if (doc._autosaveRun === p) doc._autosaveRun = null;
    });
    return p;
  }

  async _autosave(doc) {
    if (!this.ownsSession || !this.docs.includes(doc)) return;
    // Read the flag with the data: edits made while encoding belong to the next copy.
    const modified = doc.drawing.modified;
    try {
      const blob = await encodeDrawing(doc.drawing);
      const ok = await storage.recovery.put({
        id: doc.id,
        name: doc.name,
        file: doc.file
          ? {
              source: doc.file.source,
              path: doc.file.path,
              kind: doc.file.kind,
              name: doc.file.name,
              handle: doc.file.handle,
              libraryId: doc.file.libraryId,
              dropped: doc.file.dropped,
            }
          : null,
        data: blob,
        view: doc.view,
        modified,
        savedAt: Date.now(),
      });
      if (!ok) throw new Error('Recovery storage is not available');
      this.recoveryFailed = false;
      // Real work has been done: keep the browser from clearing its recovery copies when space runs low.
      if (modified) this.protectStorage();
      doc._recModified = modified;
      // Saved again without a change while encoding (a command that changed nothing).
      if (modified && !doc.drawing.modified && !this._autosaveTimers.has(doc.id)) this.scheduleAutosave(doc);
    } catch (err) {
      console.warn('Autosave failed', err);
      if (!this.recoveryFailed) toast('Drawings cannot be kept in this browser for recovery (storage is unavailable or full). Save your work to a file.', { kind: 'error', timeout: 9000 });
      this.recoveryFailed = true;
    }
  }

  /** Write pending recovery copies now; resolves when every copy in progress is written. */
  flushAutosave() {
    for (const [id, t] of this._autosaveTimers) {
      clearTimeout(t);
      const doc = this.docs.find((d) => d.id === id);
      if (doc) this.autosave(doc);
    }
    this._autosaveTimers.clear();
    return Promise.all([...this._autosaving]);
  }

  /**
   * Ask the browser to keep this app's drawings (recovery copies and My drawings)
   * when the device runs low on space. Asked once per visit, when there is work to keep.
   */
  protectStorage() {
    if (this._persistAsked) return;
    this._persistAsked = true;
    try {
      Promise.resolve(storage.requestPersistence?.()).catch(() => {});
    } catch {
      /* storage API unavailable */
    }
  }

  saveSession() {
    if (!this.ownsSession) return;
    clearTimeout(this._sessionTimer);
    this._sessionTimer = setTimeout(() => {
      this.writeSession();
      // Make sure every open drawing has a recovery copy.
      for (const d of this.docs) if (!d._recorded) {
        d._recorded = true;
        this.autosave(d);
      }
    }, 300);
  }

  async writeSession() {
    if (this._sessionUnread) {
      // The drawings of last time were not restored because they could not be
      // read. Keep them listed, or the next start would delete their copies.
      const last = await storage.recovery.getSession();
      if (last === null) return;
      this._sessionUnread = false;
      this._sessionKept = Array.isArray(last?.docs) ? last.docs : [];
    }
    const docs = this.docs.map((d) => d.id);
    const kept = (this._sessionKept || []).filter((id) => !docs.includes(id));
    storage.recovery.setSession({ docs: [...kept, ...docs], active: this.doc?.id ?? null });
  }

  async restoreSession() {
    const session = await storage.recovery.getSession();
    const all = session === null ? null : session?.docs?.length ? await storage.recovery.all() : [];
    if (all === null) {
      this._sessionUnread = true;
      // Without a session it is not known whether there were any (storage may just be off).
      if (session) toast('The drawings of your last visit could not be read from this browser. They are kept: reload the page to try again.', { kind: 'error', timeout: 9000 });
      return;
    }
    if (!session || !session.docs?.length) return;
    const byId = new Map(all.map((r) => [r.id, r]));
    let active = null;
    const damaged = [];
    for (const id of session.docs) {
      const r = byId.get(id);
      if (!r) continue;
      try {
        const data = await decodeDrawing(await r.data.arrayBuffer());
        const drawing = new Drawing(data);
        if (r.modified) drawing.savedRevision = -1;
        const doc = this.addDoc(drawing, r.name, r.file, r.id);
        if (r.view) {
          // The saved view wins over the zoom extents queued when it was added.
          doc.view = r.view;
          doc.fitPending = false;
          this.camera.state = r.view;
        }
        if (id === session.active) active = doc;
      } catch (err) {
        console.warn('Could not restore a drawing', err);
        damaged.push(r.file?.name || r.name || 'Untitled');
      }
    }
    if (damaged.length) {
      const what = damaged.length === 1 ? `"${damaged[0]}"` : `${damaged.length} drawings`;
      toast(`${what} could not be recovered because the copy kept in this browser is damaged.`, { kind: 'error', timeout: 9000 });
    }
    // Clean up recovery records that no longer belong to a tab.
    for (const r of all) if (!session.docs.includes(r.id)) storage.recovery.delete(r.id);
    if (active) this.activate(active);
    else if (this.docs.length) this.activate(this.docs.at(-1));
  }

  // Files -----------------------------------------------------------------------------

  async open() {
    await this.importFile();
  }

  /**
   * Open file contents as a drawing. Opening a file that is already being
   * opened (a launch and a drop of the same file) waits for that one.
   */
  openBuffer(buffer, name, file) {
    const key = file?.path;
    const opening = (this._opening ??= new Map());
    if (key && opening.has(key)) return opening.get(key);
    const p = this._openBuffer(buffer, name, file);
    if (key) {
      opening.set(key, p);
      p.finally(() => opening.delete(key));
    }
    return p;
  }

  async _openBuffer(buffer, name, file) {
    const kind = fileKind(name);
    if (!kind) {
      toast('Choose a .dwg or .dxf file.', { kind: 'error' });
      return null;
    }
    const existing = file.libraryId
      ? this.docs.find((d) => d.file?.source === 'library' && d.file.libraryId === file.libraryId)
      : file.path
        ? this.docs.find((d) => d.file?.path === file.path)
        : await this.docWithHandle(file.handle);
    if (existing) {
      this.activate(existing);
      return existing;
    }
    const busy = toast(`Opening ${name}...`, { timeout: 0 });
    try {
      let drawing;
      let dropped;
      if (kind === 'native') {
        const data = await decodeDrawing(buffer);
        drawing = new Drawing(data);
        if (data.version > NATIVE_VERSION) {
          // What this version does not know is not kept; Save writes a new DWG file and leaves this one as it is.
          dropped = 'content from a newer version of the app';
          this.cmdline.log(`${name} was saved with a newer version of the app. Parts of it may be missing here.`, 'muted');
        }
      } else {
        const res = await importDxf(buffer);
        drawing = new Drawing(res.drawing);
        const skipped = Object.entries(res.stats?.skipped || {});
        if (skipped.length) {
          // Saving over the original file would remove these.
          dropped = skipped.map(([t, n]) => `${n} ${t}`).join(', ');
          this.cmdline.log(`Some objects were not imported: ${dropped}.`, 'muted');
        }
        for (const w of (res.warnings || []).slice(0, 5)) this.cmdline.log(w, 'muted');
        if (res.release) this.cmdline.log(`${name} is an AutoCAD ${res.release} drawing (${res.version}).`, 'muted');
      }
      busy.remove();
      const doc = this.addDoc(drawing, baseName(name), { ...file, kind, name, dropped });
      // Replace an untouched empty drawing.
      const blank = this.docs.find((d) => d !== doc && !d.file && !d.drawing.entities.size && !d.drawing.modified && !d.drawing.canUndo);
      if (blank) this.closeDrawing(blank);
      this.zoomExtentsSoon(doc);
      this.cmdline.log(`Opened ${name} (${drawing.entities.size.toLocaleString()} objects)`, 'muted');
      return doc;
    } catch (err) {
      busy.remove();
      this.fileError('open', err);
      return null;
    }
  }

  /** The open drawing saved to this device file, so a file is never open in two tabs. */
  async docWithHandle(handle) {
    if (!handle?.isSameEntry) return null;
    for (const d of this.docs) {
      try {
        if (d.file?.handle && (await handle.isSameEntry(d.file.handle))) return d;
      } catch {
        /* a handle from an earlier visit may no longer resolve */
      }
    }
    return null;
  }

  fileError(what, err) {
    console.error(err);
    const msg = storage.errorText(err);
    toast(`Could not ${what} the file.${msg ? ` ${msg}` : ' Please try again.'}`, {
      kind: 'error',
      timeout: 7000,
    });
  }

  /** The file contents of a drawing: DXF for 'dxf', otherwise DWG. */
  async encode(doc, kind) {
    const ext = doc.index.extents();
    if (kind === 'dxf') {
      const { text, warnings } = await exportDxf(doc.drawing, ext);
      for (const w of (warnings || []).slice(0, 5)) this.cmdline.log(w, 'muted');
      return new Blob([text], { type: 'application/dxf' });
    }
    const { bytes, warnings } = await exportDwg(doc.drawing, ext);
    for (const w of (warnings || []).slice(0, 5)) this.cmdline.log(w, 'muted');
    return new Blob([bytes], { type: 'image/vnd.dwg' });
  }

  /** Save; returns true when saved. */
  async save(arg) {
    const doc = arg instanceof Doc ? arg : this.doc;
    if (!doc) return false;
    // Saving again while the file is written: wait, then write only newer edits.
    if (doc._saving && (await this.afterSaving(doc)) && doc.file && !doc.drawing.modified) {
      return true;
    }
    // A drawing kept in My drawings writes back to its entry in this browser; a
    // .cad file from an earlier version is never written and is saved as a new DWG (or DXF) file.
    const library = doc.file?.source === 'library';
    if (!library && (!doc.file || (!doc.file.path && !doc.file.handle) || doc.file.kind === 'native')) return this.saveAs(doc);
    if (doc.file.dropped) {
      const file = doc.file,
        dropped = file.dropped;
      const choice = await (doc._askDropped ??= this.askDropped(doc).finally(() => (doc._askDropped = null)));
      if (choice === 'copy') return this.saveAs(doc);
      if (choice !== 'replace') return false;
      if (doc._saving && (await this.afterSaving(doc)) && !doc.drawing.modified) return true;
      const ok = await this.writing(doc, () => this.writeFile(doc));
      // The original still has them when the write failed: ask again next time.
      if (!ok && doc.file === file) file.dropped = dropped;
      return ok;
    }
    return this.writing(doc, () => this.writeFile(doc));
  }

  /** Ask once before saving over an imported file that had objects this app could not open. */
  async askDropped(doc) {
    const name = doc.file.name || doc.name;
    const choice = await openDialog({
      title: `Save over ${name}?`,
      size: 'sm',
      body: h('p.dialog-text', `The original file has objects this app could not open (${doc.file.dropped}). Saving over it removes them. Save a copy to keep the original as it is.`),
      actions: [
        { label: 'Cancel' },
        { label: 'Replace', danger: true, value: 'replace' },
        { label: 'Save a copy...', primary: true, value: 'copy' },
      ],
    });
    // Asked once: after replacing, the file no longer has them.
    if (choice === 'replace' && doc.file) doc.file.dropped = undefined;
    return choice;
  }

  /** Wait until no save of the drawing is being written; resolves with the last result. */
  async afterSaving(doc) {
    let ok = false;
    while (doc._saving) ok = await doc._saving;
    return ok;
  }

  /** Run one file write of a drawing at a time (see afterSaving). */
  writing(doc, fn) {
    const p = fn().finally(() => {
      if (doc._saving === p) doc._saving = null;
    });
    doc._saving = p;
    return p;
  }

  async writeFile(doc) {
    if (doc.file.source === 'library') return this.writeLibrary(doc);
    const kind = doc.file.kind || 'dwg';
    // Edits made while the file is written stay unsaved.
    const rev = doc.drawing.revision;
    try {
      const blob = await this.encode(doc, kind);
      const r = await storage.deviceSave(blob, doc.file.name || `${doc.name}${kindExt(kind)}`, doc.file.handle);
      if (!r) return false;
      doc.file.handle = r.handle;
      const downloaded = !!r.downloaded;
      this.saved(doc, rev, doc.file.name || doc.name, downloaded);
      return true;
    } catch (err) {
      if (err?.name === 'AbortError') return false;
      this.fileError('save', err);
      return false;
    }
  }

  /** Write a drawing back to its entry in My drawings. */
  async writeLibrary(doc) {
    const rev = doc.drawing.revision;
    try {
      const prev = doc.file.libraryId ? await storage.library.get(doc.file.libraryId) : null;
      const blob = await encodeDrawing(doc.drawing);
      const now = Date.now();
      const entry = { id: prev?.id ?? doc.file.libraryId ?? newLibraryId(), name: doc.name, created: prev?.created ?? now, updatedAt: now, size: blob.size, data: blob };
      if (!(await storage.library.put(entry))) throw new Error('This browser could not store the drawing (storage is unavailable or full).');
      this.protectStorage();
      doc.file = { source: 'library', libraryId: entry.id, kind: 'native', name: `${entry.name}${kindExt('native')}`, path: null };
      doc.drawing.markSaved(rev);
      this.refreshAll();
      this.autosave(doc);
      toast(`Saved in My drawings: ${entry.name}`, { kind: 'success' });
      return true;
    } catch (err) {
      this.fileError('save', err);
      return false;
    }
  }

  saved(doc, rev, name, downloaded) {
    doc.drawing.markSaved(rev);
    this.refreshAll();
    this.autosave(doc);
    toast(downloaded ? `Downloaded ${name}. Find it in your downloads folder.` : `Saved ${name}`, { kind: 'success' });
  }

  async saveAs(arg) {
    const doc = arg instanceof Doc ? arg : this.doc;
    if (!doc) return false;
    await this.afterSaving(doc);
    const target = await dialogs.saveAsDialog(this, doc);
    if (!target) return false;
    await this.afterSaving(doc);
    return this.writing(doc, () => this.writeFileAs(doc, target));
  }

  async writeFileAs(doc, target) {
    const rev = doc.drawing.revision;
    try {
      const blob = await this.encode(doc, target.kind);
      const fileName = `${target.name}${kindExt(target.kind)}`;
      const r = await storage.deviceSave(blob, fileName, null);
      if (!r) return false;
      // Named with the other format's extension in the picker: write that format instead.
      let kind = target.kind;
      const picked = fileKind(r.name);
      if (r.handle && (picked === 'dwg' || picked === 'dxf') && picked !== kind) {
        kind = picked;
        await storage.deviceSave(await this.encode(doc, kind), r.name, r.handle);
      }
      doc.file = { source: 'device', handle: r.handle, kind, name: r.name, path: null };
      const downloaded = !!r.downloaded;
      // The system save picker lets the user rename the file.
      doc.name = baseName(doc.file.name);
      this.saved(doc, rev, doc.file.name, downloaded);
      return true;
    } catch (err) {
      if (err?.name === 'AbortError') return false;
      this.fileError('save', err);
      return false;
    }
  }

  async exportDxf() {
    return this.exportAs('dxf');
  }

  async exportDwg() {
    return this.exportAs('dwg');
  }

  /** Download the active drawing as DXF or DWG without changing its file. */
  async exportAs(kind) {
    const doc = this.doc;
    if (!doc) return;
    try {
      const blob = await this.encode(doc, kind);
      await storage.deviceSave(blob, `${doc.name}${kindExt(kind)}`, null);
    } catch (err) {
      this.fileError('export', err);
    }
  }

  exportDialog() {
    return dialogs.exportDialog(this);
  }

  plotDialog() {
    return dialogs.plotDialog(this);
  }

  async importFile() {
    try {
      const f = await storage.deviceOpen();
      if (f) await this.openBuffer(f.buffer, f.name, { source: 'device', handle: f.handle, path: null });
    } catch (err) {
      this.fileError('import', err);
    }
  }

  /**
   * Ask for a file to open. A file picker only opens during a tap or click
   * (Safari refuses it otherwise), so the "Open file" shortcut, which launches
   * the app with ?open=1, shows this dialog instead of opening the picker by itself.
   */
  openFilePrompt() {
    return openDialog({
      title: 'Open a drawing',
      size: 'sm',
      body: h('p.dialog-text', 'Choose a DWG, DXF or CAD file from this device, or open a drawing saved in My drawings.'),
      actions: [
        {
          label: 'My drawings',
          onClick: () => {
            this.myDrawingsDialog();
            return true;
          },
        },
        {
          label: 'Open file',
          primary: true,
          onClick: () => {
            this.importFile();
            return true;
          },
        },
      ],
    });
  }

  /** Open files shared to MahdiCAD from another app (Android share sheet). */
  async openShared(id) {
    const files = await takeSharedFiles(id);
    if (!files.length) {
      toast('The shared file could not be opened. Share it again from the other app.', { kind: 'error', timeout: 7000 });
      return;
    }
    for (const f of files) {
      try {
        await this.openBuffer(f.buffer, f.name, { source: 'device', handle: null, path: null });
      } catch (err) {
        this.fileError('open', err);
      }
    }
  }

  /**
   * Files dropped on the window open as drawings. Left to the browser, a
   * dropped file replaces the app with the file's own contents.
   */
  bindDrop() {
    const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
    window.addEventListener('dragover', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = document.querySelector('dialog[open]') ? 'none' : 'copy';
    });
    window.addEventListener('drop', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      // Not behind a dialog that is waiting for an answer.
      if (!document.querySelector('dialog[open]')) this.openDropped(e.dataTransfer);
    });
  }

  async openDropped(transfer) {
    // The files and their handles (which let Save write back to the file,
    // where the browser has them) can only be taken while the drop is handled.
    const items = [...(transfer.items || [])].filter((it) => it.kind === 'file');
    const dropped = items.length
      ? items.map((it) => ({ file: it.getAsFile(), handle: Promise.resolve(it.getAsFileSystemHandle?.()).catch(() => null) }))
      : [...(transfer.files || [])].map((file) => ({ file, handle: null }));
    for (const { file, handle } of dropped) {
      if (!file) continue;
      try {
        const h = await handle;
        await this.openBuffer(await file.arrayBuffer(), file.name, { source: 'device', handle: h?.kind === 'file' ? h : null, path: null });
      } catch (err) {
        this.fileError('open', err);
      }
    }
  }

  /** Run the action of a launch URL: an app shortcut (?new, ?open, ?library) or a shared file. */
  handleLaunchUrl(href) {
    let params;
    try {
      params = new URL(href, location.href).searchParams;
    } catch {
      return;
    }
    if (params.has('new')) this.newDrawing();
    if (params.has('sample')) this.openSample();
    if (params.has('library')) this.myDrawingsDialog();
    if (params.has('open')) this.openFilePrompt();
    const shared = params.get('shared');
    if (shared) this.openShared(shared);
  }

  /**
   * Files opened with the installed app (manifest file_handlers) and app
   * shortcuts. With focus-existing, a shortcut used while the app is already
   * open arrives here as a target URL instead of loading the page again.
   */
  handleLaunchItems() {
    window.launchQueue?.setConsumer(async (params) => {
      const first = !this._launchSeen;
      this._launchSeen = true;
      const target = params?.targetURL;
      // A fresh launch already ran its URL in start(); later launches are shortcuts.
      if (target && !(first && sameUrl(target, this._openedWith))) this.handleLaunchUrl(target);
      for (const handle of params?.files || []) {
        try {
          const f = await handle.getFile();
          const file = { source: 'device', handle, path: null };
          await this.openBuffer(await f.arrayBuffer(), f.name, file);
        } catch (err) {
          this.fileError('open', err);
        }
      }
    });
  }

  // My drawings (library) -----------------------------------------------------------

  /** Every drawing kept in this browser's library, newest first, or null when storage cannot be read. */
  async myDrawings() {
    if (!storage.library) return null;
    const all = await storage.library.all();
    if (!all) return null;
    return all.filter((e) => e && e.id).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  /** The bytes of a library entry as a Blob (each entry keeps the compressed .cad file of the drawing). */
  libraryBlob(entry) {
    const data = entry.data;
    return data instanceof Blob ? data : new Blob([data], { type: 'application/octet-stream' });
  }

  /**
   * Save a drawing into My drawings, as a new entry or over the entry whose id
   * is given. The open drawing then belongs to that entry, so Save writes back to it.
   */
  async saveToLibrary(doc, name, { id = null } = {}) {
    if (!doc) return null;
    const rev = doc.drawing.revision;
    try {
      const prev = id ? await storage.library.get(id) : null;
      const blob = await encodeDrawing(doc.drawing);
      const now = Date.now();
      const entry = { id: prev?.id ?? id ?? newLibraryId(), name, created: prev?.created ?? now, updatedAt: now, size: blob.size, data: blob };
      if (!(await storage.library.put(entry))) throw new Error('This browser could not store the drawing (storage is unavailable or full).');
      this.protectStorage();
      doc.file = { source: 'library', libraryId: entry.id, kind: 'native', name: `${entry.name}${kindExt('native')}`, path: null };
      doc.name = entry.name;
      doc.drawing.markSaved(rev);
      this.refreshAll();
      this.autosave(doc);
      this.saveSession();
      toast(`Saved in My drawings: ${entry.name}`, { kind: 'success' });
      return entry;
    } catch (err) {
      console.error(err);
      toast(`Could not save to My drawings. ${storage.errorText(err) || 'Please try again.'}`, { kind: 'error', timeout: 7000 });
      return null;
    }
  }

  /** Open a library entry as a drawing, bringing forward the tab that already has it open. */
  async openLibraryEntry(entry) {
    if (!entry?.id) return null;
    const open = this.docs.find((d) => d.file?.source === 'library' && d.file.libraryId === entry.id);
    if (open) {
      this.activate(open);
      return open;
    }
    let buffer;
    try {
      const data = entry.data;
      buffer = data instanceof Blob ? await data.arrayBuffer() : data;
    } catch (err) {
      this.fileError('open', err);
      return null;
    }
    const name = `${entry.name}${kindExt('native')}`;
    return this.openBuffer(buffer, name, { source: 'library', libraryId: entry.id, kind: 'native', name, path: null });
  }

  /** Rename a library entry and any open drawing that belongs to it. */
  async renameLibraryEntry(id, name) {
    const entry = await storage.library.get(id);
    if (!entry) return null;
    const next = { ...entry, name };
    if (!(await storage.library.put(next))) return null;
    for (const d of this.docs || []) {
      if (d.file?.source === 'library' && d.file.libraryId === id) {
        d.file = { ...d.file, name: `${name}${kindExt('native')}` };
        d.name = name;
      }
    }
    if (this.shell) {
      this.updateTitle();
      renderDocTabs(this, this.shell.doctabs);
    }
    this.saveSession();
    return next;
  }

  /** Delete a library entry. A drawing open from it stays open; Save then asks for a file. */
  async deleteLibraryEntry(id) {
    if (!(await storage.library.delete(id))) return false;
    let changed = false;
    for (const d of this.docs || []) {
      if (d.file?.source === 'library' && d.file.libraryId === id) {
        d.file = null;
        changed = true;
      }
    }
    if (changed) {
      if (this.shell) {
        this.updateTitle();
        renderDocTabs(this, this.shell.doctabs);
      }
      this.saveSession();
    }
    return true;
  }

  /**
   * Share a library drawing as its .cad file. Uses the phone's share sheet
   * (Web Share with files) where there is one, otherwise saves a copy to the
   * device. Resolves { method: 'share' | 'device' | 'download', name? } or null
   * when the user cancelled.
   */
  async shareLibraryEntry(entry) {
    const fileName = `${entry.name}${kindExt('native')}`;
    const blob = this.libraryBlob(entry);
    let file = null;
    try {
      file = new File([blob], fileName, { type: 'application/octet-stream' });
    } catch {
      /* no File constructor: the drawing is saved or downloaded instead */
    }
    let canShareFiles = false;
    if (file && typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        canShareFiles = typeof navigator.canShare !== 'function' || navigator.canShare({ files: [file] });
      } catch {
        canShareFiles = false;
      }
    }
    if (canShareFiles) {
      try {
        await navigator.share({ files: [file], title: entry.name });
        return { method: 'share' };
      } catch (err) {
        // A cancelled share sheet is not a failure; anything else falls back to a saved copy.
        if (err?.name === 'AbortError') return null;
      }
    }
    const r = await storage.deviceSave(blob, fileName, null);
    return r ? { method: r.downloaded ? 'download' : 'device', name: r.name || fileName } : null;
  }

  /** Save a copy of a library drawing to the device (file picker where available, otherwise a download). */
  async exportLibraryEntry(entry) {
    const r = await storage.deviceSave(this.libraryBlob(entry), `${entry.name}${kindExt('native')}`, null);
    return r || null;
  }

  myDrawingsDialog() {
    return dialogs.libraryDialog(this);
  }

  // Settings ---------------------------------------------------------------------------

  setSetting(key, value) {
    this.settings[key] = value;
    // Ortho and polar tracking are mutually exclusive: turning one on turns the other off.
    if (value === true && key === 'ortho') this.settings.polar = false;
    else if (value === true && key === 'polar') this.settings.ortho = false;
    this.applySettings();
    saveJSON(SETTINGS_KEY, this.settings);
  }

  toggleSetting(key) {
    this.setSetting(key, !this.settings[key]);
    const labels = { grid: 'Grid', snap: 'Snap', ortho: 'Ortho', polar: 'Polar tracking', osnap: 'Object snap', otrack: 'Object snap tracking', dyn: 'Dynamic input', lwDisplay: 'Lineweight display', showUcs: 'Coordinate icon', showCmdLine: 'Command line' };
    if (labels[key]) this.cmdline.log(`${labels[key]} ${this.settings[key] ? 'on' : 'off'}`, 'muted');
  }

  applySettings() {
    const s = this.settings;
    this.renderer?.setOptions({ grid: s.grid, lwDisplay: s.lwDisplay, gridSpacing: s.gridSpacing || 10 });
    this.shell?.canvasWrap.classList.toggle('no-cmdline', !s.showCmdLine);
    this.editor?.drawOverlay();
    this.status?.refresh();
    // Phone drafting aids panel: keep each switch and the command line button's active dot in step with the settings.
    this.cmdline?.aids?.refresh();
    this.cmdline?.selbar?.refresh();
    this.ribbon?.refresh();
  }

  // Interface ----------------------------------------------------------------------------

  /** True on the touch shell: phones, touch-first tablets and narrow windows. */
  isPhoneShell() {
    return !!window.matchMedia?.(PHONE_MEDIA).matches;
  }

  /** "AutoCAD interface" on a phone or tablet: the classic ribbon, status bar and ViewCube instead of the tab sheets. */
  setCadUi(on) {
    const next = !!on;
    if (next === this.cadUi) return;
    this.cadUi = next;
    try {
      localStorage.setItem(INTERFACE_KEY, next ? 'cad' : 'touch');
    } catch {
      /* ignore */
    }
    document.documentElement.classList.toggle('cad-ui', next);
    // The classic layout shows the whole navigation bar; bring back the touch fold when leaving it.
    if (next) this.collapseViewNav?.();
    // Controls that size themselves from the chrome catch up with the new layout.
    this.ribbon?.fit();
    this.editor?.drawOverlay();
    this.cmdline?.log(next ? 'AutoCAD interface on: ribbon, status bar and ViewCube.' : 'AutoCAD interface off: tabbed tool sheets.', 'muted');
  }

  // Theme --------------------------------------------------------------------------------

  setTheme(pref) {
    this.themePref = pref;
    try {
      localStorage.setItem(THEME_KEY, pref);
    } catch {
      /* ignore */
    }
    this.applyTheme();
  }

  applyTheme() {
    const root = document.documentElement;
    if (this.themePref === 'system') delete root.dataset.theme;
    else root.dataset.theme = this.themePref;
    const dark = this.themePref === 'dark' || (this.themePref === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
    const cs = getComputedStyle(root);
    const bg = parseCssColor(cs.getPropertyValue('--bg-canvas').trim()) ?? (dark ? [33, 40, 48] : [255, 255, 255]);
    this.renderer?.setTheme({
      bg: bg.map((v) => v / 255),
      fg: dark ? [255, 255, 255] : [0, 0, 0],
      gridMinor: dark ? [1, 1, 1, 0.04] : [0, 0, 0, 0.05],
      gridMajor: dark ? [1, 1, 1, 0.085] : [0, 0, 0, 0.1],
      // AutoCAD's grid has no coloured axes: the zero lines are a little stronger.
      axisX: dark ? [0.72, 0.78, 0.86, 0.22] : [0, 0, 0, 0.16],
      axisY: dark ? [0.72, 0.78, 0.86, 0.22] : [0, 0, 0, 0.16],
      highlight: dark ? [0.3, 0.66, 0.98, 1] : [0.12, 0.47, 0.8, 1],
      hover: dark ? [0.3, 0.66, 0.98, 0.7] : [0.12, 0.47, 0.8, 0.7],
    });
    this.overlay?.readColors();
    this.editor?.drawOverlay();
    // The browser chrome follows the chosen theme, not only the system one.
    for (const meta of document.querySelectorAll('meta[name="theme-color"]')) meta.content = cs.getPropertyValue('--bg-app').trim();
    // Installed on iPhone: the dark theme paints behind the status bar, the light theme does not.
    const bar = document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]');
    if (bar) bar.content = dark ? 'black-translucent' : 'default';
    // Thumbnails and swatches are drawn with the text color.
    this.blocks?.refresh();
    if (this.ribbon?.contextual) this.ribbon.renderBody();
    if (this.shell) {
      clear(this.shell.themeBtn).append(icon(this.themePref === 'light' ? 'sun' : this.themePref === 'dark' ? 'moon' : 'monitor', 17));
      this.shell.themeBtn.dataset.tip = `Theme: ${this.themePref[0].toUpperCase()}${this.themePref.slice(1)}`;
    }
    this.ribbon?.refresh();
  }

  themeMenu(anchor) {
    const item = (v, label, ic) => ({ label, icon: ic, checked: this.themePref === v, radio: true, action: () => this.setTheme(v) });
    showMenu(anchor, [item('system', 'System', 'monitor'), item('light', 'Light', 'sun'), item('dark', 'Dark', 'moon')], { label: 'Theme', alignRight: true });
  }

  // Layout -----------------------------------------------------------------------------------

  observeSize() {
    const wrap = this.shell.canvasWrap;
    let last = '';
    const apply = () => {
      const r = wrap.getBoundingClientRect();
      const dpr = canvasPixelRatio(window.devicePixelRatio || 1, this.isPhoneShell());
      const key = `${r.width}x${r.height}@${dpr}`;
      if (key === last) return;
      last = key;
      this.renderer.resize(r.width, r.height, dpr);
      this.overlay.resize(r.width, r.height, dpr);
      if (r.width > 1 && r.height > 1) {
        this._sized = true;
        const pending = this._afterSize || [];
        this._afterSize = null;
        for (const fn of pending) fn();
      }
      this.editor.viewChanged();
      // Resizing cleared the overlay; paint it now so the next paint is not blank.
      this.editor.drawOverlay(true);
    };
    // Measure now as well: observers do not report while the page is hidden.
    apply();
    new ResizeObserver(apply).observe(wrap);
    window.addEventListener('resize', apply);
    document.addEventListener('visibilitychange', apply);
    // Moving the window to a screen with another pixel ratio changes no size.
    const watchRatio = () => {
      const mq = window.matchMedia?.(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
      mq?.addEventListener?.('change', () => (apply(), watchRatio()), { once: true });
    };
    watchRatio();
  }

  layoutChanged() {
    /* the ResizeObserver handles size changes */
  }

  /**
   * Top of the visible command line area: the phone selection bar when it shows
   * above the input line (a hidden copy has no box), otherwise the input line itself.
   */
  cmdlineTop(line) {
    let top = line.top;
    const r = this.cmdline?.selbar?.el?.getBoundingClientRect?.();
    if (r?.height) top = Math.min(top, r.top);
    return top;
  }

  /** Fold the touch-shell navigation bar back into its toggle button. */
  collapseViewNav() {
    const nav = this.shell?.nav;
    if (!nav?.classList.contains('open')) return;
    nav.classList.remove('open');
    nav.querySelector('.nav-toggle')?.setAttribute('aria-expanded', 'false');
  }

  /** Canvas edges covered by the docked command line, ViewCube and navigation bar, in px. */
  viewInsets() {
    const wrap = this.shell.canvasWrap.getBoundingClientRect();
    const ins = { top: 0, right: 0, bottom: 0, left: 0 };
    if (!wrap.width) return ins;
    const line = this.cmdline.line.getBoundingClientRect();
    if (line.height) ins.bottom = Math.max(0, wrap.bottom - this.cmdlineTop(line));
    const nav = this.shell.nav.getBoundingClientRect();
    const cube = this.shell.canvasWrap.querySelector('.viewcube')?.getBoundingClientRect();
    let right = nav.width ? nav.left : Infinity;
    if (cube?.width) right = Math.min(right, cube.left);
    if (right !== Infinity) ins.right = Math.max(0, wrap.right - right);
    return ins;
  }

  /** Canvas edges the drawing locator must clear: viewInsets plus the history and suggestions above the command line. */
  locatorInsets() {
    const ins = this.viewInsets();
    const wrap = this.shell.canvasWrap.getBoundingClientRect();
    const panel = this.cmdline.el.getBoundingClientRect();
    if (wrap.width && panel.height) {
      const bottom = wrap.bottom - panel.top;
      if (bottom > ins.bottom) ins.bottom = bottom;
    }
    return ins;
  }

  /** How far to raise the UCS icon so the docked command line does not cover it, in px. */
  ucsLift() {
    const wrap = this.shell.canvasWrap.getBoundingClientRect();
    const line = this.cmdline.line.getBoundingClientRect();
    // The icon and its X label take about 80 px from the canvas's left edge.
    if (!line.height || line.left - wrap.left > 80) return 0;
    return Math.max(0, wrap.bottom - this.cmdlineTop(line) + 8);
  }

  focusCanvas() {
    this.shell.overlay.focus({ preventScroll: true });
  }

  toggleCleanScreen() {
    const on = !document.body.classList.contains('clean-screen');
    document.body.classList.toggle('clean-screen', on);
    this.cmdline.log(on ? `Clean screen on. Press ${MOD}+0 to restore the interface.` : 'Clean screen off', 'muted');
  }

  // Dock (palettes) ---------------------------------------------------------------------------

  bindDock() {
    const s = this.shell;
    const saved = loadJSON(DOCK_KEY, {});
    if (saved.width) s.dock.style.width = `${saved.width}px`;
    let startX = 0,
      startW = 0;
    const onMove = (e) => {
      const w = Math.max(260, Math.min(innerWidth * 0.7, startW + (startX - e.clientX)));
      s.dock.style.width = `${w}px`;
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      saveJSON(DOCK_KEY, { ...loadJSON(DOCK_KEY, {}), width: s.dock.offsetWidth });
    };
    s.dockResize.addEventListener('pointerdown', (e) => {
      startX = e.clientX;
      startW = s.dock.offsetWidth;
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });
    // Narrow layouts overlay the palette; its size keeps the command line and navigation bar clear of it.
    new ResizeObserver(() => {
      s.workspace.style.setProperty('--dock-w', `${s.dock.offsetWidth}px`);
      s.workspace.style.setProperty('--dock-h', `${s.dock.offsetHeight}px`);
      // The command line moves with an overlaid palette; so does the UCS icon above it.
      this.editor.drawOverlay();
    }).observe(s.dock);
    s.dockResize.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      const w = Math.max(260, Math.min(innerWidth * 0.7, s.dock.offsetWidth + (e.key === 'ArrowLeft' ? 20 : -20)));
      s.dock.style.width = `${w}px`;
    });
    this.dockPanels = [
      { id: 'properties', label: 'Properties', comp: this.properties },
      { id: 'layers', label: 'Layers', comp: this.layers },
      { id: 'blocks', label: 'Blocks', comp: this.blocks },
    ];
    // Only palettes this version has: a stored name it does not know would stop the app from starting.
    const known = new Set(this.dockPanels.map((p) => p.id));
    this.dockOpen = new Set((Array.isArray(saved.open) ? saved.open : []).filter((id) => known.has(id)));
    this.dockActive = known.has(saved.active) ? saved.active : null;
    this._dockBack = null;
  }

  /** Show a palette; focus: 'tab' keeps focus on its tab, true moves focus into the palette. */
  showDock(id, focus = false) {
    const s = this.shell;
    const tabFocused = s.dockTabs.contains(document.activeElement);
    this.dockOpen.add(id);
    this.dockActive = id;
    s.dock.hidden = false;
    s.workspace.classList.add('dock-open');
    // On a touch screen the back gesture closes the palette.
    if (!this._dockBack) this._dockBack = pushBack(() => this.closeDock());
    clear(s.dockTabs);
    const open = this.dockPanels.filter((p) => this.dockOpen.has(p.id));
    for (const [i, p] of open.entries()) {
      const selected = p.id === id;
      s.dockTabs.append(
        h(
          'button.dock-tab',
          {
            type: 'button',
            role: 'tab',
            'aria-selected': String(selected),
            tabindex: selected ? '0' : '-1',
            title: `${p.label} (Delete closes it)`,
            onClick: () => this.showDock(p.id),
            onKeydown: (e) => {
              if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                e.preventDefault();
                const next = open[(i + (e.key === 'ArrowRight' ? 1 : -1) + open.length) % open.length];
                this.showDock(next.id, 'tab');
              } else if (e.key === 'Delete') {
                e.preventDefault();
                e.stopPropagation();
                this.closeDock(p.id);
              }
            },
          },
          p.label,
          h(
            'span.dock-tab-x',
            {
              'aria-hidden': 'true',
              onClick: (e) => {
                e.stopPropagation();
                this.closeDock(p.id);
              },
            },
            icon('x', 12),
          ),
        ),
      );
    }
    if (tabFocused || focus === 'tab') s.dockTabs.querySelector('[aria-selected="true"]')?.focus();
    const panel = this.dockPanels.find((p) => p.id === id);
    clear(s.dockBody).append(panel.comp.el);
    s.dock.classList.toggle('wide', id === 'layers');
    panel.comp.render();
    if (focus === true) (panel.comp.el.querySelector('input, select, button:not([disabled])') ?? panel.comp.el).focus?.();
    saveJSON(DOCK_KEY, { ...loadJSON(DOCK_KEY, {}), open: [...this.dockOpen], active: id });
  }

  closeDock(id = this.dockActive) {
    const s = this.shell;
    this.dockOpen.delete(id);
    // Closing a background palette leaves the visible one in place.
    if (id !== this.dockActive && this.dockActive && this.dockOpen.has(this.dockActive)) {
      this.showDock(this.dockActive);
      return;
    }
    const next = [...this.dockOpen].at(-1);
    // Reopen the next palette with its own back claim (a back press may have consumed the last one).
    this._dockBack?.();
    this._dockBack = null;
    if (next) this.showDock(next);
    else {
      s.dock.hidden = true;
      s.workspace.classList.remove('dock-open');
      clear(s.dockBody);
      this.dockActive = null;
      saveJSON(DOCK_KEY, { ...loadJSON(DOCK_KEY, {}), open: [], active: null });
      this.focusCanvas();
    }
  }

  togglePanel(id) {
    if (this.dockActive === id && !this.shell.dock.hidden) this.closeDock(id);
    else this.showDock(id, true);
  }

  toggleProperties() {
    this.togglePanel('properties');
  }

  toggleLayers() {
    this.togglePanel('layers');
  }

  toggleBlocks() {
    this.togglePanel('blocks');
  }

  // Phone toolbar ---------------------------------------------------------------------------

  renderPhonebar() {
    const bar = this.shell.phonebar;
    clear(bar);
    // The rail carries AutoCAD's ribbon tabs; each opens that tab's panels as a touch sheet.
    for (const t of PHONE_TABS) {
      bar.append(
        h(
          'button.pb-btn',
          { type: 'button', 'aria-haspopup': 'dialog', 'aria-label': `${t.label} tab`, onClick: () => this.toolSheet(t) },
          icon(t.icon, 20),
          h('span', t.label),
        ),
      );
    }
    // While a command runs the rail becomes its quick keys: Enter, Esc, Tab and Undo.
    bar.append(
      h('button.pb-btn.pb-cmd.pb-enter', { type: 'button', onClick: () => this.cmdline.submit() }, icon('check', 20), h('span', 'Enter')),
      h('button.pb-btn.pb-cmd.pb-esc', { type: 'button', 'aria-label': 'Cancel command', onClick: () => this.cmdline.escape() }, icon('x', 20), h('span', 'Esc')),
      h('button.pb-btn.pb-cmd.pb-tab', { type: 'button', onClick: () => this.cmdline.tab() }, icon('chevron-right', 20), h('span', 'Tab')),
      h('button.pb-btn.pb-cmd.pb-undo', { type: 'button', onClick: () => this.undo() }, icon('undo', 20), h('span', 'Undo')),
    );
  }

  /** The phone title bar's current layer chip: swatch, layer name, and the layer list on tap. */
  updateLayerChip() {
    const chip = this.shell?.layerChip;
    if (!chip) return;
    clear(chip);
    const d = this.doc?.drawing;
    if (!d) return;
    const name = d.header.clayer;
    const l = d.layers.get(name);
    chip.append(l ? h('span.swatch', { style: { background: colorCss(l.color) } }) : null, h('span.layer-chip-name', name), icon('chevron-down', 12));
    chip.setAttribute('aria-label', `Layer: ${name}`);
  }

  layerMenu(anchor) {
    if (!this.doc) return;
    showLayerMenu(this, anchor, () => this.updateLayerChip());
  }

  install() {
    return offerInstall(this);
  }

  toolSheet(tab) {
    dialogs.toolSheet(this, tab);
  }

  // Commands and properties -------------------------------------------------------------------

  run(name, args) {
    closeMenus();
    this.ribbon.closeFlyout();
    // Drawing commands take input on the canvas; dialogs and palettes manage focus themselves.
    const def = this.editor.find(name);
    if (def && !def.immediate) this.focusCanvas();
    return this.editor.run(name, args);
  }

  async undo() {
    const d = this.doc?.drawing;
    if (!d) return;
    // Let a running command unwind first: it may keep what it drew (LINE,
    // PLINE), and that is what this undo should take back.
    if (this.editor.busy) await this.editor._stopActive();
    if (this.doc?.drawing !== d) return;
    const label = d.undo();
    this.cmdline.log(label ? `Undo ${label}` : 'Nothing to undo', 'muted');
  }

  redo() {
    const d = this.doc?.drawing;
    if (!d) return;
    const label = d.redo();
    this.cmdline.log(label ? `Redo ${label}` : 'Nothing to redo', 'muted');
  }

  pushView() {
    if (!this.doc) return;
    this.doc.viewStack.push(this.camera.state);
    if (this.doc.viewStack.length > 50) this.doc.viewStack.shift();
  }

  zoomPrevious() {
    const v = this.doc?.viewStack.pop();
    if (!v) return this.cmdline.log('No previous view.', 'muted');
    this.camera.state = v;
    this.editor.viewChanged();
  }

  /** Set a property on the selection, or the current value for new objects. */
  applyProperty(key, value) {
    const doc = this.doc;
    if (!doc) return;
    const d = doc.drawing;
    if (doc.selection.size) {
      d.transaction(`Change ${key}`, () => {
        for (const id of doc.selection) if (d.get(id)) d.update(id, { [key]: value });
      });
    } else {
      const map = { color: 'ccolor', linetype: 'cltype', lineweight: 'clweight', layer: 'clayer' };
      d.transaction(`Current ${key}`, () => d.setHeader({ [map[key]]: value }));
    }
    this.focusCanvas();
  }

  applyStyle(kind, value) {
    const doc = this.doc;
    const d = doc.drawing;
    const ent = kind === 'dimStyle' ? 'dimension' : 'text';
    d.transaction('Change style', () => {
      d.setHeader({ [kind]: value });
      if (doc.selection.size) {
        for (const id of doc.selection) {
          const e = d.get(id);
          if (!e) continue;
          if (kind === 'textHeight' && (e.type === 'text' || e.type === 'mtext')) d.update(id, { h: value });
          else if (kind === 'textStyle' && (e.type === 'text' || e.type === 'mtext')) d.update(id, { style: value });
          else if (kind === 'dimStyle' && (e.type === ent || e.type === 'leader')) d.update(id, { style: value });
        }
      }
    });
  }

  async promptTextHeight() {
    const v = await promptDialog('Text height', 'Height in drawing units', String(this.doc.drawing.header.textHeight), {
      validate: (s) => (Number(s) > 0 ? null : 'Enter a number greater than zero.'),
    });
    if (v) this.applyStyle('textHeight', Number(v));
  }

  setCurrentLayer(name) {
    const d = this.doc.drawing;
    const l = d.layers.get(name);
    if (!l) return;
    d.transaction('Set current layer', () => {
      if (l.frozen) d.setTable('layers', name, { ...l, frozen: false });
      d.setHeader({ clayer: name });
    });
  }

  setLayerProp(name, patch) {
    const d = this.doc.drawing;
    const l = d.layers.get(name);
    if (!l) return;
    if (patch.frozen && name === d.header.clayer) {
      toast('The current layer cannot be frozen.', { kind: 'error' });
      return;
    }
    d.transaction('Layer properties', () => d.setTable('layers', name, { ...l, ...patch }));
  }

  /** Rename a layer everywhere. Returns an error message or null. */
  renameLayer(from, to) {
    const d = this.doc.drawing;
    if (!/^[^<>/\\":;?*|=`]{1,255}$/.test(to)) return 'Layer names cannot contain < > / \\ " : ; ? * | = or `.';
    // Names ignore letter case in DWG and DXF; changing only the case is a rename.
    const same = tableKey(d.layers, to);
    if (same && same !== from) return `A layer named "${same}" already exists.`;
    const l = d.layers.get(from);
    d.transaction('Rename layer', () => {
      d.setTable('layers', to, { ...l, name: to });
      for (const [id, e] of d.entities) if (e.layer === from) d.update(id, { layer: to });
      for (const b of d.blocks.values()) if (b.entities.some((e) => e.layer === from)) d.setBlock(b.name, { ...b, entities: b.entities.map((e) => (e.layer === from ? { ...e, layer: to } : e)) });
      if (d.header.clayer === from) d.setHeader({ clayer: to });
      d.setTable('layers', from, null);
    });
    return null;
  }

  colorDialog(initial, opts) {
    return dialogs.colorDialog(this, initial, opts);
  }

  editEntity(id, source = 'mouse') {
    const e = this.doc.drawing.get(id);
    if (!e) return;
    if (e.type === 'text' || e.type === 'mtext' || (e.type === 'leader' && e.text !== undefined)) {
      this.editor.run({
        name: 'TEXTEDIT',
        label: 'Edit text',
        noRepeat: true,
        run: async (ed) => {
          const key = e.type === 'leader' ? 'text' : 'value';
          // The highlight of a selected text would show the old value under the edit.
          ed.clearSelection();
          ed.renderer.setHidden(new Set([id]));
          const pos = e.type === 'leader' ? { x: e.pts.at(-2), y: e.pts.at(-1) } : { x: e.x, y: e.y };
          const style = e.type === 'leader' ? null : this.doc.drawing.textStyles.get(e.style);
          const lead = e.type === 'leader' ? leaderTextLayout(ed, e) : null;
          const v = await ed.editText({
            anchor: lead?.text ? { x: lead.text.x, y: lead.text.y } : pos,
            height: lead?.text?.h || e.h,
            rot: e.rot || 0,
            multiline: e.type === 'mtext',
            width: e.width,
            columns: e.columns,
            widthFactor: lead ? 1 : e.widthFactor,
            oblique: lead ? 0 : e.oblique,
            halign: lead?.text?.halign ?? e.halign,
            valign: lead?.text?.valign ?? e.valign,
            font: style?.font,
            color: textColorCss(ed, e),
            boxFor: (val) => {
              if (e.type === 'leader') return val ? leaderTextLayout(ed, { ...e, text: val })?.box : null;
              const ent = { ...e, value: val };
              return (e.type === 'mtext' ? layoutMText(ent, style) : layoutText(ent, style)).box;
            },
            initial: e[key],
            onChange: (val) => {
              const ne = { ...e, [key]: val };
              if (e.type === 'leader') {
                const lay = leaderTextLayout(ed, ne);
                ed.renderer.setPreview(lay ? [{ ...e, text: '' }, boxFrameEntity(ed, lay.box)] : [{ ...e, text: '' }]);
              } else {
                // Typed glyphs show in the editor box; the canvas keeps the frame.
                ed.renderer.setPreview(val ? [textFrameEntity(ed, ne)] : []);
              }
            },
          });
          ed.renderer.setHidden(new Set());
          if (v !== null && v !== e[key]) ed.commit('Edit text', () => (v ? ed.drawing.update(id, { [key]: v }) : ed.drawing.remove(id)));
        },
      });
      return;
    }
    this.editor.setSelection([id]);
    // On the phone touch shell a quick second tap while selecting picks the object
    // (and shows the selection bar); Properties opens only from its Properties
    // button, never on its own. A mouse double-click and the classic interface
    // still open the palette directly.
    const touchShell = source === 'touch' && this.isPhoneShell?.() && !this.cadUi;
    if (!touchShell) this.showDock('properties');
  }

  /** In-place text editing, cancellable through the editor. */
  editText(opts) {
    const ed = this.editor;
    return new Promise((resolve, reject) => {
      let handle;
      const req = {
        kind: 'text',
        prompt: opts.multiline ? 'Type the text. Press Ctrl+Enter to finish.' : 'Type the text. Press Enter to finish.',
        opts: {},
        options: [],
        resolve,
        reject: (err) => {
          handle?.close();
          reject(err);
        },
      };
      ed.request = req;
      this.cmdline.prompt(req.prompt, []);
      handle = this.textEditor.open({
        ...opts,
        onDone: (value) => {
          if (ed.request === req) ed.request = null;
          if (value === null) reject(new CancelError());
          else resolve(value);
        },
      });
    });
  }

  showHatchTab(st, onChange) {
    if (!st) {
      this.ribbon.setContextual(null);
      return;
    }
    this.ribbon.setContextual(hatchTab(this, st, onChange));
  }

  contextMenu(x, y, items) {
    if (items) return showMenu({ x, y }, items, { label: 'Context menu' });
    const sel = this.doc?.selection.size;
    const last = this.editor.lastCommand ? this.commands.get(this.editor.lastCommand) : null;
    const c = (name, extra = {}) => {
      const d = this.commands.get(name);
      return { label: d.label, icon: d.icon, action: () => this.run(name), ...extra };
    };
    const list = [];
    if (last) list.push({ label: `Repeat ${last.label}`, icon: last.icon, shortcut: 'Enter', action: () => this.run(last.name) });
    if (sel) {
      list.push({ separator: true }, c('ERASE', { shortcut: 'Del' }), c('MOVE'), c('COPY'), c('SCALE'), c('ROTATE'), c('MIRROR'));
      list.push({ separator: true }, c('CUTCLIP', { shortcut: `${MOD}+X` }), c('COPYCLIP', { shortcut: `${MOD}+C` }), c('COPYBASE'));
      list.push(
        { separator: true },
        { label: 'Draw order', icon: 'draw-order', submenu: [{ label: 'Bring to front', action: () => this.run('DRAWORDER', { where: 'front' }) }, { label: 'Send to back', action: () => this.run('DRAWORDER', { where: 'back' }) }] },
        c('SELECTSIMILAR'),
        { label: 'Deselect all', action: () => this.editor.clearSelection(), shortcut: 'Esc' },
        { separator: true },
        { label: 'Properties', icon: 'sliders', shortcut: `${MOD}+1`, action: () => this.showDock('properties') },
      );
    } else {
      list.push(
        { separator: true },
        { label: 'Undo', icon: 'undo', shortcut: `${MOD}+Z`, disabled: !this.doc?.drawing.canUndo, action: () => this.undo() },
        { label: 'Redo', icon: 'redo', shortcut: `${MOD}+Y`, disabled: !this.doc?.drawing.canRedo, action: () => this.redo() },
        { separator: true },
        c('PASTECLIP', { shortcut: `${MOD}+V` }),
        c('SELECTALL', { shortcut: `${MOD}+A` }),
        c('QSELECT'),
        { separator: true },
        { label: 'Pan', icon: 'pan', action: () => this.run('PAN') },
        { label: 'Zoom extents', icon: 'zoom-extents', action: () => this.editor.zoomExtents() },
        { separator: true },
        { label: 'Settings', icon: 'settings', action: () => this.run('OPTIONS') },
      );
    }
    showMenu({ x, y }, list, { label: 'Context menu' });
  }

  appMenu(anchor) {
    const install = installKind({ prompt: this.installPrompt });
    // Grouped under small headings so the menu is easy to scan on a phone; separators
    // set the file, exchange, settings and help groups apart.
    const items = [
      { header: 'File' },
      { label: 'New', icon: 'file-plus', shortcut: `${MOD}+N`, action: () => this.run('NEW') },
      { label: 'Open...', icon: 'folder-open', shortcut: `${MOD}+O`, action: () => this.run('OPEN') },
      { label: 'Save', icon: 'save', shortcut: `${MOD}+S`, action: () => this.run('SAVE') },
      { label: 'Save as...', icon: 'save-all', shortcut: `${MOD}+Shift+S`, action: () => this.run('SAVEAS') },
      { label: 'My drawings...', icon: 'folder', action: () => this.run('MYDRAWINGS') },
      { label: 'Open sample drawing', icon: 'file-text', action: () => this.openSample() },
      { separator: true },
      { header: 'Import & export' },
      { label: 'Import DXF or DWG...', icon: 'upload', action: () => this.run('IMPORT') },
      { label: 'Export...', icon: 'download', action: () => this.run('EXPORT') },
      { label: 'Plot...', icon: 'printer', shortcut: `${MOD}+P`, action: () => this.run('PLOT') },
      { separator: true },
      { header: 'Settings & app' },
      { label: 'Drawing units...', icon: 'units', action: () => this.run('UNITS') },
      { label: 'Purge unused...', icon: 'trash', action: () => this.run('PURGE') },
      { label: 'Settings...', icon: 'settings', action: () => this.run('OPTIONS') },
      ...(install ? [{ label: 'Install app', icon: install === 'ios' ? 'share' : 'download', action: () => this.install() }] : []),
      ...(this.isPhoneShell() ? [{ label: 'AutoCAD interface', icon: 'layout', checked: !!this.cadUi, action: () => this.setCadUi(!this.cadUi) }] : []),
      { separator: true },
      { header: 'Help' },
      { label: 'Keyboard shortcuts', icon: 'keyboard', action: () => this.shortcuts() },
      { label: 'Help', icon: 'help', shortcut: 'F1', action: () => this.help() },
      { label: 'Source code on GitHub', icon: 'github', action: () => window.open(REPO_URL, '_blank', 'noopener') },
      { separator: true },
      { label: 'Close drawing', icon: 'x', action: () => this.closeDrawing() },
    ];
    showMenu(anchor, items, { label: 'Application menu' });
  }

  commandPalette() {
    return dialogs.commandPalette(this);
  }

  // Dialog commands ---------------------------------------------------------------------

  unitsDialog() {
    return dialogs.unitsDialog(this);
  }
  settingsDialog() {
    return dialogs.settingsDialog(this);
  }
  draftingDialog() {
    return dialogs.draftingDialog(this);
  }
  textStylesDialog() {
    return dialogs.textStylesDialog(this);
  }
  dimStylesDialog() {
    return dialogs.dimStylesDialog(this);
  }
  linetypesDialog() {
    return dialogs.linetypesDialog(this);
  }
  quickSelect() {
    return dialogs.quickSelectDialog(this);
  }
  purge() {
    return dialogs.purgeDialog(this);
  }
  help() {
    return dialogs.helpDialog(this);
  }
  shortcuts() {
    return dialogs.shortcutsDialog(this);
  }
  async ltscalePrompt() {
    const d = this.doc.drawing;
    const v = await this.editor.getNumber('Global linetype scale', { default: d.header.ltscale, min: 1e-6 });
    if (Number.isFinite(v) && v > 0) d.transaction('Linetype scale', () => d.setHeader({ ltscale: v }));
  }

  // Keyboard ------------------------------------------------------------------------------

  bindKeys() {
    window.addEventListener('keydown', (e) => this.onFieldKey(e), true);
    window.addEventListener('keydown', (e) => this.onKey(e));
    window.addEventListener('keyup', (e) => {
      if (e.key === 'Shift') this.editor.shiftDown = false;
    });
    // The drawing surface is an application, not a web page: the canvas stops
    // the browser's own menu, but a right-click anywhere else in the chrome
    // (ribbon, status bar, the GL canvas under an overlay) would still show it
    // next to our menus. Stop it everywhere except text fields, where the
    // browser menu's Paste belongs. Capture phase, so it runs before handlers.
    window.addEventListener(
      'contextmenu',
      (e) => {
        const t = e.target;
        if (t instanceof HTMLElement && (t.matches('input, textarea, select, [contenteditable]') || t.isContentEditable)) return;
        e.preventDefault();
      },
      true,
    );
  }

  /** Save, open and plot from text fields and dialogs, which otherwise get the browser's own dialogs. */
  onFieldKey(e) {
    const mod = MOD === 'Cmd' ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
    const k = e.key.toLowerCase();
    if (!mod || e.altKey || !['s', 'o', 'p'].includes(k)) return;
    const t = e.target;
    if (t === this.cmdline.input || !(t instanceof HTMLElement)) return;
    if (!t.matches('input, textarea, select, [contenteditable]') && !t.closest('dialog, .menu, .text-editor')) return;
    e.preventDefault();
    if (document.querySelector('dialog[open]') || t.closest('.menu, .text-editor')) return;
    // Leaving the field commits what was typed in it first.
    t.blur();
    this.run(k === 'o' ? 'OPEN' : k === 'p' ? 'PLOT' : e.shiftKey ? 'SAVEAS' : 'SAVE');
  }

  onKey(e) {
    if (e.key === 'Shift') this.editor.shiftDown = true;
    const t = e.target;
    const inCmd = t === this.cmdline.input;
    const typing = !inCmd && t instanceof HTMLElement && (t.matches('input, textarea, select, [contenteditable]') || t.closest('dialog, .menu, .text-editor'));
    if (document.querySelector('dialog[open]')) return;
    if (typing) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;

    if (mod && !e.altKey) {
      const map = {
        z: e.shiftKey ? () => this.redo() : () => this.undo(),
        y: () => this.redo(),
        c: e.shiftKey ? () => this.run('COPYBASE') : () => this.run('COPYCLIP'),
        x: () => this.run('CUTCLIP'),
        v: () => this.run('PASTECLIP'),
        a: () => this.run('SELECTALL'),
        s: e.shiftKey ? () => this.run('SAVEAS') : () => this.run('SAVE'),
        o: () => this.run('OPEN'),
        n: () => this.run('NEW'),
        p: () => this.run('PLOT'),
        k: () => this.commandPalette(),
        1: () => this.toggleProperties(),
        9: () => this.setSetting('showCmdLine', !this.settings.showCmdLine),
        0: () => this.toggleCleanScreen(),
        '=': () => this.editor.zoomBy(1.6),
        '+': () => this.editor.zoomBy(1.6),
        '-': () => this.editor.zoomBy(1 / 1.6),
      };
      if (inCmd && (k === 'c' || k === 'x' || k === 'v' || k === 'a') && this.cmdline.value()) return;
      // Text selected in the command history is copied as text, like anywhere else.
      if (k === 'c' && !e.shiftKey && this.cmdline.textSelected()) return;
      // At a prompt, Paste brings text from the clipboard (coordinates, a value)
      // to the command line, where the browser then pastes it. Pasting objects
      // would cancel the command that is asking.
      if (k === 'v' && this.editor.busy) {
        if (!inCmd) this.cmdline.input.focus({ preventScroll: true });
        return;
      }
      const fn = map[k];
      if (fn) {
        e.preventDefault();
        fn();
      }
      return;
    }
    const fkeys = { F1: () => this.help(), F2: () => this.cmdline.toggleHistory(), F3: () => this.toggleSetting('osnap'), F7: () => this.toggleSetting('grid'), F8: () => this.toggleSetting('ortho'), F9: () => this.toggleSetting('snap'), F10: () => this.toggleSetting('polar'), F11: () => this.toggleSetting('otrack'), F12: () => this.toggleSetting('dyn') };
    if (fkeys[e.key]) {
      e.preventDefault();
      fkeys[e.key]();
      return;
    }
    if (inCmd) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      this.cmdline.setValue('');
      if (this.ribbon.flyoutOpen) this.ribbon.closeFlyout();
      else this.editor.cancel();
      return;
    }
    // On a Mac keyboard the key labelled "delete" is Backspace (there is no forward Delete key).
    const del = e.key === 'Delete' || (MOD === 'Cmd' && e.key === 'Backspace' && !this.cmdline.value());
    // Not from the palettes: Delete on a layer or block there must not erase objects out of sight.
    if (del && !this.editor.busy && this.doc?.selection.size && !t.closest?.('.dock')) {
      e.preventDefault();
      this.run('ERASE');
      return;
    }
    const onCanvas = t === document.body || t === this.shell.overlay;
    const space = e.key === ' ' && this.editor.spaceSubmits && this.editor.request?.kind !== 'text';
    if ((e.key === 'Enter' || space) && onCanvas) {
      e.preventDefault();
      this.cmdline.submit();
      return;
    }
    if (t === this.shell.overlay && !e.altKey && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
      e.preventDefault();
      const step = e.shiftKey ? 200 : 60;
      const dx = e.key === 'ArrowLeft' ? step : e.key === 'ArrowRight' ? -step : 0;
      const dy = e.key === 'ArrowUp' ? step : e.key === 'ArrowDown' ? -step : 0;
      this.camera.panBy(dx, dy);
      this.editor.viewChanged();
      return;
    }
    // AltGr (Ctrl+Alt on Windows) types characters such as @ on many layouts.
    const altGr = e.getModifierState?.('AltGraph');
    if (e.key.length === 1 && (!e.altKey || altGr) && (t === document.body || t === this.shell.overlay || t.closest?.('.canvas-wrap, .ribbon, .statusbar, .titlebar, .docbar'))) {
      if (t instanceof HTMLButtonElement && e.key === ' ') return;
      e.preventDefault();
      this.cmdline.type(e.key);
    }
  }
}

/**
 * Drawing buffer resolution for a screen's pixel ratio. A phone screen has far
 * fewer pixels to fill than its 3x ratio suggests: capping it at 2 keeps lines
 * sharp while panning and zooming stay smooth and the GPU battery use is lower.
 */
export function canvasPixelRatio(devicePixelRatio, phone) {
  return Math.min(devicePixelRatio || 1, phone ? 2 : 3);
}

// Helpers ---------------------------------------------------------------------------------

/** Two URLs that point at the same page and query (the hash is ignored). */
function sameUrl(a, b) {
  try {
    const x = new URL(a, location.href);
    const y = new URL(b, location.href);
    x.hash = '';
    y.hash = '';
    return x.href === y.href;
  } catch {
    return false;
  }
}

function newLibraryId() {
  return `lib-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function loadJSON(key, def) {
  try {
    const v = JSON.parse(localStorage.getItem(key) || 'null');
    return v ?? def;
  } catch {
    return def;
  }
}

/**
 * Stored settings without the values the app cannot use: a setting kept by
 * another version, or a damaged record, of another kind than its default
 * (a number where the list of object snaps should be) breaks whatever reads it.
 */
function usableSettings(saved) {
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return {};
  const out = { ...saved };
  for (const [k, def] of Object.entries(SETTING_DEFAULTS)) {
    const v = out[k];
    if (v === undefined) continue;
    const ok = Array.isArray(def) ? Array.isArray(v) : typeof v === typeof def && (typeof v !== 'number' || Number.isFinite(v));
    if (!ok) delete out[k];
  }
  return out;
}

function saveJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* ignore */
  }
}

function loadTheme() {
  try {
    const t = localStorage.getItem(THEME_KEY);
    // The dark drafting theme is the default; Light and System are opt-in.
    return t === 'light' || t === 'system' || t === 'dark' ? t : 'dark';
  } catch {
    return 'dark';
  }
}

function loadCadUi() {
  try {
    return localStorage.getItem(INTERFACE_KEY) === 'cad';
  } catch {
    return false;
  }
}

function parseCssColor(s) {
  const m = /^#([0-9a-f]{6})$/i.exec(s);
  if (m) {
    const n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const r = /rgba?\((\d+)[ ,]+(\d+)[ ,]+(\d+)/.exec(s);
  return r ? [Number(r[1]), Number(r[2]), Number(r[3])] : null;
}
