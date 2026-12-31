/**
 * Dialogs: files, export and plot, colors, units, drafting settings,
 * styles, linetypes, quick select, purge, help, shortcuts, command search
 * and the phone tool sheet.
 */
import { h, clear, MOD } from './dom.js';
import { icon } from './icons.js';
import { openDialog, toast, promptDialog, confirmDialog } from './dialog.js';
import { PALETTE, colorLabel, colorCss, rgbToHex } from '../core/colors.js';
import { COLOR_BYLAYER, COLOR_BYBLOCK, UNITS, freeTableName, tableKey } from '../core/schema.js';
import { STANDARD_LINETYPES } from '../core/linetypes.js';
import { defaultTextStyle, defaultDimStyle } from '../core/styles.js';
import { formatLinear, formatAngle } from '../core/units.js';
import { RecordingSink, drawBands, bandOrder } from '../core/display.js';
import { emitEntity, makeContext } from '../core/tessellate.js';
import { SNAP_MODES } from '../editor/snap.js';
import { PAPER_SIZES, computePlot, standardScale } from '../io/export/plot.js';
import { exportPdf } from '../io/export/pdf.js';
import { exportSvg } from '../io/export/svg.js';
import { exportPng, renderToCanvas } from '../io/export/raster.js';
import * as storage from '../io/storage.js';
import { commandList } from '../editor/commands/index.js';
import { lwLabel } from './combos.js';
import { roving } from './roving.js';
import {
  PHONE_TABS,
  buildPhoneSheet,
  phoneTrace,
  loadRecentTools,
  rememberRecentTool,
  loadPhoneTab,
  savePhoneTab,
  phoneCatalog,
  searchPhoneTools,
  isPhoneLayout,
  tabOverflow,
} from './phone-tools.js';
import { supportsHaptics } from './haptics.js';

// Small form helpers ---------------------------------------------------------------

let fid = 0;
function field(label, control, hint) {
  const id = `f${++fid}`;
  const target = control.matches?.('input, select, textarea') ? control : control.querySelector?.('input, select, textarea');
  if (target) target.id = id;
  return h('div.field', h('label.field-label', { for: id }, label), control, hint ? h('p.field-hint', hint) : null);
}

function select(options, value, attrs = {}) {
  return h(
    'select.input',
    attrs,
    options.map((o) => {
      const [v, l] = Array.isArray(o) ? o : [o, o];
      return h('option', { value: v, selected: String(v) === String(value) }, l);
    }),
  );
}

function num(value, attrs = {}) {
  return h('input.input', { type: 'number', value, step: 'any', inputmode: 'decimal', ...attrs });
}

function check(label, checked, attrs = {}) {
  const inp = h('input', { type: 'checkbox', checked, ...attrs });
  return h('label.check', inp, h('span', label));
}

function radios(name, options, value) {
  return h(
    'div.radios',
    { role: 'radiogroup' },
    options.map(([v, l, desc]) =>
      h('label.radio', h('input', { type: 'radio', name, value: v, checked: v === value }), h('span', h('strong', l), desc ? h('small', desc) : null)),
    ),
  );
}

function radioValue(root, name) {
  return root.querySelector(`input[name="${name}"]:checked`)?.value;
}

// Files ------------------------------------------------------------------------------

/** The format Save as starts with: the drawing's own when it is DXF, otherwise DWG. */
export function saveFormat(doc) {
  return doc.file?.kind === 'dxf' ? 'dxf' : 'dwg';
}

export async function saveAsDialog(app, doc) {
  const name = h('input.input', { type: 'text', value: doc.name, spellcheck: 'false', 'aria-required': 'true' });
  const err = h('p.field-error', { role: 'alert' });
  const fmt = radios(
    'fmt',
    [
      ['dwg', 'DWG (.dwg)', 'For AutoCAD and other CAD programs. Recommended.'],
      ['dxf', 'DXF (.dxf)', 'For other CAD programs'],
    ],
    saveFormat(doc),
  );
  const body = h('form', { onSubmit: (e) => e.preventDefault() }, field('File name', name), err, h('fieldset.fs', h('legend', 'Format'), fmt));
  const r = await openDialog({
    title: 'Save drawing as',
    body,
    size: 'md',
    actions: [
      { label: 'Cancel' },
      {
        label: 'Save',
        primary: true,
        onClick: () => {
          const v = name.value.trim().replace(/\.(cad|dxf|dwg)$/i, '');
          if (!v || /[\\/:*?"<>|]/.test(v)) {
            err.textContent = 'Enter a file name without \\ / : * ? " < > or |.';
            name.setAttribute('aria-invalid', 'true');
            return false;
          }
          return { name: v, kind: radioValue(body, 'fmt') };
        },
      },
    ],
  });
  return r || null;
}

// My drawings (library) ------------------------------------------------------------------

const LIB_DRAWING_FILE = /\.(cad|dxf|dwg)$/i;

/** A drawing name as My drawings keeps it: trimmed, without a drawing file extension. */
function cleanDrawingName(v) {
  return String(v ?? '')
    .trim()
    .replace(LIB_DRAWING_FILE, '');
}

/** Error message for a drawing name in My drawings, or null when it can be used. */
function libraryNameError(v) {
  const name = cleanDrawingName(v);
  if (!name) return 'Enter a name for the drawing.';
  if (/[\\/:*?"<>|]/.test(name)) return 'A name cannot contain \\ / : * ? " < > or |.';
  if (name.length > 80) return 'Use a name of 80 characters or fewer.';
  return null;
}

function formatBytes(n) {
  if (!Number.isFinite(n) || n < 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function formatLibraryDate(t) {
  if (!t) return '';
  const d = new Date(t);
  if (Number.isNaN(d.getTime())) return '';
  try {
    return d.toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch {
    return d.toLocaleString();
  }
}

/**
 * My drawings: the drawings kept in this browser (IndexedDB, no account).
 * Saving, opening, renaming, sharing, exporting and deleting all happen here;
 * the drawing stays open behind the dialog and opens (closing the dialog) on a tap.
 */
export function libraryDialog(app) {
  let entries = null;
  let loaded = false;
  const list = h('div.lib-list', { role: 'list', 'aria-label': 'Drawings in My drawings' });
  // The dialog openDialog() built around this list; its _close is how a dialog closes itself on a choice.
  const close = () => list.closest('dialog')?._close?.(null);

  const actBtn = (iconName, label, onClick, extra = '') =>
    h(
      `button.icon-btn.lib-act${extra ? '.' + extra : ''}`,
      { type: 'button', 'aria-label': label, title: label, onClick },
      icon(iconName, 16),
    );

  const openEntry = async (e) => {
    try {
      if (await app.openLibraryEntry(e)) close();
    } catch (err) {
      toast(`Could not open "${e.name}". ${storage.errorText(err) || 'Please try again.'}`, { kind: 'error', timeout: 7000 });
    }
  };

  const shareEntry = async (e) => {
    try {
      const r = await app.shareLibraryEntry(e);
      if (!r) return;
      if (r.method === 'share') toast(`Shared ${e.name}`, { kind: 'success' });
      else if (r.method === 'download') toast(`Downloaded ${e.name}.cad. Send it with any app.`, { kind: 'success' });
      else toast(`Saved ${r.name}`, { kind: 'success' });
    } catch (err) {
      toast(`Could not share "${e.name}". ${storage.errorText(err) || 'Please try again.'}`, { kind: 'error', timeout: 7000 });
    }
  };

  const exportEntry = async (e) => {
    try {
      const r = await app.exportLibraryEntry(e);
      if (!r) return;
      toast(r.downloaded ? `Downloaded ${e.name}.cad. Find it in your downloads folder.` : `Saved ${r.name}`, { kind: 'success' });
    } catch (err) {
      toast(`Could not export "${e.name}". ${storage.errorText(err) || 'Please try again.'}`, { kind: 'error', timeout: 7000 });
    }
  };

  const saveCurrent = async () => {
    const doc = app.doc;
    if (!doc) return;
    const raw = await promptDialog('Save in My drawings', 'Drawing name', doc.name, { okLabel: 'Save', validate: libraryNameError });
    if (raw == null) return;
    const name = cleanDrawingName(raw);
    const current = doc.file?.source === 'library' ? doc.file.libraryId : null;
    const clash = entries?.find((e) => e.name.toLowerCase() === name.toLowerCase());
    let id = current;
    if (clash && clash.id !== current) {
      const replace = await confirmDialog('Replace drawing?', `"${clash.name}" is already in My drawings. Replace it with this drawing?`, { confirm: 'Replace', danger: true });
      if (!replace) return;
      id = clash.id;
    }
    if (await app.saveToLibrary(doc, name, { id })) await load();
  };

  const renameEntry = async (e) => {
    const raw = await promptDialog('Rename drawing', 'Drawing name', e.name, { okLabel: 'Rename', validate: libraryNameError });
    if (raw == null) return;
    const name = cleanDrawingName(raw);
    if (name === e.name) return;
    if (!(await app.renameLibraryEntry(e.id, name))) {
      toast(`Could not rename "${e.name}".`, { kind: 'error' });
      return;
    }
    await load();
  };

  const deleteEntry = async (e) => {
    const yes = await confirmDialog('Delete drawing?', `Delete "${e.name}" from My drawings? This cannot be undone.`, { confirm: 'Delete', danger: true });
    if (!yes) return;
    if (!(await app.deleteLibraryEntry(e.id))) {
      toast(`Could not delete "${e.name}".`, { kind: 'error' });
      return;
    }
    await load();
  };

  const render = () => {
    clear(list);
    list.setAttribute('aria-busy', String(!loaded));
    if (!loaded) {
      list.append(h('p.lib-empty', 'Loading...'));
      return;
    }
    if (entries === null) {
      list.append(h('p.lib-empty', 'My drawings cannot be read in this browser (storage is unavailable).'));
      return;
    }
    if (!entries.length) {
      list.append(
        h(
          'div.lib-empty',
          icon('folder', 28),
          h(
            'p',
            app.doc
              ? 'No drawings in My drawings yet. Save this drawing to keep it in this browser, open it later, or share it from here.'
              : 'No drawings in My drawings yet. Open or create a drawing, then save it here to find it again on this device.',
          ),
        ),
      );
      return;
    }
    for (const e of entries) {
      const meta = [formatLibraryDate(e.updatedAt), formatBytes(e.size ?? e.data?.size)].filter(Boolean).join(' · ');
      const open = h(
        'button.lib-open',
        { type: 'button', 'aria-label': `Open ${e.name}`, onClick: () => openEntry(e) },
        icon('file-text', 18),
        h('span.lib-text', h('span.file-name', e.name), meta ? h('span.file-meta', meta) : null),
      );
      const acts = h(
        'div.lib-acts',
        actBtn('share', `Share ${e.name}`, () => shareEntry(e)),
        actBtn('download', `Export ${e.name} to a file`, () => exportEntry(e)),
        actBtn('type', `Rename ${e.name}`, () => renameEntry(e)),
        actBtn('trash', `Delete ${e.name}`, () => deleteEntry(e), 'danger'),
      );
      list.append(h('div.lib-item', { role: 'listitem' }, open, acts));
    }
  };

  async function load() {
    let listResult = null;
    try {
      listResult = await app.myDrawings();
    } catch {
      listResult = null;
    }
    entries = Array.isArray(listResult) ? listResult : null;
    loaded = true;
    render();
  }

  const head = h(
    'div.lib-head',
    app.doc ? h('button.btn.primary.lib-save', { type: 'button', onClick: saveCurrent }, icon('save', 16), 'Save current drawing') : null,
    h('p.lib-hint', 'Saved in this browser, without an account. Open a drawing to edit it, share it to another app, or export it as a file.'),
  );
  const body = h('div.lib', head, list);
  const sheet = !!app.isPhoneShell?.();
  const done = openDialog({
    title: 'My drawings',
    body,
    size: sheet ? 'sheet' : 'md',
    className: `library-dlg${sheet ? ' sheet' : ''}`,
    actions: [{ label: 'Close', primary: true }],
  });
  render();
  load();
  return done;
}

// Display lists for output -------------------------------------------------------------

/**
 * Record the visible drawing (optionally only an area) as display-list items.
 * pointSize is the size of point markers without a set size (PDSIZE 0), which
 * on screen is a fixed number of pixels: by default 1/280 of the area, about
 * 1.5 mm on an A3 page.
 */
export function recordDrawing(app, { tol, area, pointSize } = {}) {
  const doc = app.doc;
  const sink = new RecordingSink();
  const view = area ?? doc.index.extents() ?? [0, 0, 1, 1];
  pointSize ??= Math.max(view[2] - view[0], view[3] - view[1]) / 280 || 1;
  const ctx = makeContext(doc.drawing, { fg: [0, 0, 0], tol: tol ?? 0.01, plot: true, view, pointSize });
  const ids = area ? doc.index.search(area[0], area[1], area[2], area[3], true) : [...doc.drawing.entities.keys()];
  const order = new Map([...doc.drawing.entities.keys()].map((id, i) => [id, i]));
  ids.sort((a, b) => order.get(a) - order.get(b));
  // Draw-order bands, as on screen: each band's fills beneath its lines.
  const bands = drawBands(doc.drawing.entities.values()).of;
  const groups = [];
  for (const id of ids) {
    const e = doc.drawing.get(id);
    if (!e) continue;
    sink.items = [];
    try {
      emitEntity(e, sink, ctx);
    } catch {
      /* skip broken entity */
    }
    groups.push({ band: bands.get(id) ?? 0, items: sink.items });
  }
  return bandOrder(groups);
}

function areaFor(app, mode, win) {
  if (mode === 'window' && win) return win;
  if (mode === 'display') return app.camera.bounds();
  return app.doc.index.extents() ?? app.camera.bounds();
}

// Export --------------------------------------------------------------------------------

export async function exportDialog(app) {
  const doc = app.doc;
  if (!doc) return;
  const body = h('form', { onSubmit: (e) => e.preventDefault() });
  const fmt = radios(
    'fmt',
    [
      ['pdf', 'PDF', 'Vector document at a paper size'],
      ['svg', 'SVG', 'Vector image for the web and illustration tools'],
      ['png', 'PNG', 'Raster image'],
      ['dwg', 'DWG', 'AutoCAD drawing for other CAD programs'],
      ['dxf', 'DXF', 'Drawing exchange file for other CAD programs'],
    ],
    'pdf',
  );
  const areaSel = select([['extents', 'Drawing extents'], ['display', 'Current view']], 'extents');
  const width = num(2400, { min: 100, max: 16000, step: 100 });
  const bg = select([['white', 'White'], ['transparent', 'Transparent'], ['dark', 'Dark']], 'white');
  const mono = check('Black and white', false);
  const lw = check('Plot lineweights', true);
  const areaField = field('Area', areaSel);
  const widthField = field('PNG width (pixels)', width);
  const bgField = field('Background', bg);
  const row = h('div.row2', widthField, bgField);
  body.append(h('fieldset.fs', h('legend', 'Format'), fmt), areaField, row, mono, lw);
  // Show only the options the chosen format uses.
  const sync = () => {
    const k = radioValue(body, 'fmt');
    const image = k === 'pdf' || k === 'svg' || k === 'png';
    areaField.hidden = mono.hidden = lw.hidden = !image;
    widthField.hidden = k !== 'png';
    bgField.hidden = k !== 'svg' && k !== 'png';
    row.hidden = widthField.hidden && bgField.hidden;
  };
  body.addEventListener('change', sync);
  sync();
  const r = await openDialog({ title: 'Export', body, size: 'md', actions: [{ label: 'Cancel' }, { label: 'Export', primary: true, onClick: () => true }] });
  if (!r) return;
  const kind = radioValue(body, 'fmt');
  if (kind === 'dxf') return app.exportDxf();
  if (kind === 'dwg') return app.exportDwg();
  const area = areaFor(app, areaSel.value);
  const busy = toast('Exporting...', { timeout: 0 });
  try {
    const items = recordDrawing(app, { area, tol: exportTolerance(kind, area, Number(width.value)) });
    const monochrome = mono.querySelector('input').checked;
    const lineweights = lw.querySelector('input').checked;
    const background = bg.value === 'white' ? '#ffffff' : bg.value === 'dark' ? '#212830' : null;
    let blob, ext;
    if (kind === 'svg') {
      blob = new Blob([exportSvg(items, { area, monochrome, lineweights, background, width: 1600 })], { type: 'image/svg+xml' });
      ext = 'svg';
    } else if (kind === 'png') {
      const w = Math.max(100, Math.min(16000, Number(width.value) || 2400));
      const aw = area[2] - area[0] || 1,
        ah = area[3] - area[1] || 1;
      blob = await exportPng(items, { width: w, height: Math.max(100, Math.round((w * ah) / aw)), area, monochrome, lineweights, background, margin: 20 });
      ext = 'png';
    } else {
      const paper = aw4(area);
      const bytes = await exportPdf(items, { paper: paper.id, orientation: paper.orientation, area, scale: 'fit', units: doc.drawing.header.units, monochrome, lineweights, title: doc.name });
      blob = new Blob([bytes], { type: 'application/pdf' });
      ext = 'pdf';
    }
    busy.remove();
    await storage.deviceSave(blob, `${doc.name}.${ext}`, null);
  } catch (err) {
    busy.remove();
    app.fileError('export', err);
  }
}

/**
 * Chord tolerance for curves in an exported image of the area. Vector files
 * are looked at closely and printed: 1/20000 of the area is 0.02 mm on the A3
 * page of the PDF, as in a plot. For a PNG half a pixel is enough.
 */
export function exportTolerance(kind, area, pngWidth) {
  const extent = Math.max(area[2] - area[0], area[3] - area[1]);
  if (kind !== 'png') return extent / 20000;
  const w = Math.max(100, Math.min(16000, pngWidth || 2400));
  return extent / Math.max(4000, 2 * w);
}

function aw4(area) {
  const landscape = area[2] - area[0] >= area[3] - area[1];
  return { id: 'A3', orientation: landscape ? 'landscape' : 'portrait' };
}

// Plot -----------------------------------------------------------------------------------

const PLOT_KEY = 'cad.plot';

export async function plotDialog(app, state) {
  const doc = app.doc;
  if (!doc) return;
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem(PLOT_KEY) || '{}');
  } catch {
    /* ignore */
  }
  const st = { paper: 'A3', orientation: 'landscape', areaMode: 'extents', fit: true, paperMm: 1, units: 100, center: true, margins: 10, monochrome: true, lineweights: true, ...saved, ...(state || {}) };
  // The plot window belongs to its drawing (it is not saved with the other
  // settings): without one, Window would silently plot the extents.
  if (!(st.paperMm > 0)) st.paperMm = 1;
  if (!(st.units > 0)) st.units = 100;
  if (!(st.margins >= 0 && st.margins <= 50)) st.margins = 10;
  st.window ??= doc.plotWindow;
  if (st.areaMode === 'window' && !st.window) st.areaMode = 'extents';
  const paper = select(PAPER_SIZES.map((p) => [p.id, `${p.label} (${Math.round(p.w)} x ${Math.round(p.h)} mm)`]), st.paper);
  const orient = select([['landscape', 'Landscape'], ['portrait', 'Portrait']], st.orientation);
  const areaSel = select([['extents', 'Extents'], ['display', 'Display'], ['window', 'Window']], st.areaMode);
  const pickBtn = h('button.btn.sm', { type: 'button' }, icon('zoom-window', 14), 'Pick window');
  const fit = check('Fit to paper', st.fit);
  const mmIn = num(st.paperMm, { min: 0.0001, 'aria-label': 'Paper millimetres' });
  const unitsIn = num(st.units, { min: 0.0001, 'aria-label': 'Drawing units' });
  const center = check('Center the plot', st.center);
  const margins = num(st.margins, { min: 0, max: 50 });
  const mono = check('Black and white (monochrome)', st.monochrome);
  const lw = check('Plot lineweights', st.lineweights);
  const scaleText = h('p.field-hint', { 'aria-live': 'polite' });
  const preview = h('canvas.plot-preview', { width: 360, height: 260, role: 'img', 'aria-label': 'Plot preview' });
  const scaleRow = h('div.scale-row', mmIn, h('span', 'mm ='), unitsIn, h('span', 'units'));
  const form = h(
    'form.plot-form',
    { onSubmit: (e) => e.preventDefault() },
    h(
      'div.plot-cols',
      h(
        'div',
        field('Paper size', paper),
        field('Orientation', orient),
        field('Plot area', h('div.inline', areaSel, pickBtn)),
        h('fieldset.fs', h('legend', 'Scale'), fit, scaleRow, scaleText),
        h('div.row2', field('Margins (mm)', margins), h('div.field', center)),
        mono,
        lw,
      ),
      h('div.plot-prev', preview),
    ),
  );
  const valid = (inp, ok, prev) => {
    const v = Number(inp.value);
    const good = inp.value.trim() !== '' && Number.isFinite(v) && ok(v);
    if (good) inp.removeAttribute('aria-invalid');
    else inp.setAttribute('aria-invalid', 'true');
    return good ? v : prev;
  };
  const read = () => {
    st.paper = paper.value;
    st.orientation = orient.value;
    st.areaMode = areaSel.value;
    st.fit = fit.querySelector('input').checked;
    // Invalid entries are flagged and the last valid value is kept.
    st.paperMm = valid(mmIn, (v) => v > 0, st.paperMm);
    st.units = valid(unitsIn, (v) => v > 0, st.units);
    st.center = center.querySelector('input').checked;
    st.margins = valid(margins, (v) => v >= 0 && v <= 50, st.margins);
    st.monochrome = mono.querySelector('input').checked;
    st.lineweights = lw.querySelector('input').checked;
    scaleRow.classList.toggle('disabled', st.fit);
    for (const i of scaleRow.querySelectorAll('input')) i.disabled = st.fit;
    pickBtn.hidden = st.areaMode !== 'window';
  };
  const settingsFor = (area) => ({
    paper: st.paper,
    orientation: st.orientation,
    area,
    scale: st.fit ? 'fit' : { paper: st.paperMm, drawing: st.units },
    units: doc.drawing.header.units,
    margins: st.margins,
    center: st.center,
    monochrome: st.monochrome,
    lineweights: st.lineweights,
    title: doc.name,
  });
  let items = null;
  let itemsArea = null;
  /** Take the fields in and show the resulting scale (cheap; the preview is drawn by draw). */
  const update = () => {
    read();
    const area = areaFor(app, st.areaMode, st.window);
    const s = settingsFor(area);
    const plot = computePlot(s, area);
    scaleText.textContent = `Scale ${plot.scaleText}`;
    return { area, s, plot };
  };
  const draw = () => {
    const { area, s, plot } = update();
    if (!items || itemsArea?.join() !== area.join()) {
      items = recordDrawing(app, { area, tol: Math.max(area[2] - area[0], area[3] - area[1]) / 2000 });
      itemsArea = area;
    }
    const box = { w: 360, h: 260 };
    const k = Math.min(box.w / plot.pageW, box.h / plot.pageH) * 0.92;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const cw = Math.round(plot.pageW * k),
      ch = Math.round(plot.pageH * k);
    preview.width = cw * dpr;
    preview.height = ch * dpr;
    // The height follows the width (see .plot-preview), also when a narrow screen caps it.
    preview.style.width = `${cw}px`;
    const ctx = preview.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, preview.width, preview.height);
    try {
      renderToCanvas(ctx, items, { ...s, dpi: (k * dpr * 25.4), background: '#ffffff' });
    } catch (err) {
      console.warn(err);
    }
    ctx.strokeStyle = 'rgba(31,111,235,0.6)';
    ctx.setLineDash([4, 3]);
    const pr = plot.printable;
    ctx.strokeRect(pr.x * k * dpr, (plot.pageH - pr.y - pr.h) * k * dpr, pr.w * k * dpr, pr.h * k * dpr);
  };
  // Turning Fit to paper off starts from the largest standard scale that fits.
  fit.querySelector('input').addEventListener('change', (e) => {
    if (e.target.checked) return;
    const area = areaFor(app, st.areaMode, st.window);
    const fitted = computePlot({ ...settingsFor(area), scale: 'fit' }, area);
    const std = standardScale(fitted.scale, doc.drawing.header.units);
    mmIn.value = std.paper;
    unitsIn.value = std.drawing;
  });
  // Drawing the preview takes a while on a large drawing, so it is drawn once
  // per edit: a choice fires both events, and typing a number one per key.
  let drawTimer = 0;
  const edited = (e) => {
    update();
    clearTimeout(drawTimer);
    drawTimer = setTimeout(draw, e.target.matches?.('input[type=number]') ? 150 : 0);
  };
  form.addEventListener('change', edited);
  form.addEventListener('input', edited);
  let action = null;
  pickBtn.addEventListener('click', () => {
    action = 'pick';
    document.querySelector('dialog[open]')?._close('pick');
  });
  requestAnimationFrame(draw);
  const r = await openDialog({
    title: 'Plot',
    body: form,
    size: 'lg',
    actions: [
      { label: 'Cancel' },
      { label: 'Save PNG', onClick: () => 'png' },
      { label: 'Save PDF', primary: true, onClick: () => 'pdf' },
    ],
  });
  clearTimeout(drawTimer);
  read();
  const { window: win, ...persist } = st;
  try {
    localStorage.setItem(PLOT_KEY, JSON.stringify(persist));
  } catch {
    /* ignore */
  }
  if (r === 'pick' || action === 'pick') {
    // A command still running would drop the window prompt as it unwinds.
    if (app.editor.busy) await app.editor._stopActive();
    const a = await app.editor.getPoint('First corner of plot window', { noSnap: false }).catch(() => null);
    if (a && !a.option) {
      const b = await app.editor
        .getPoint('Opposite corner', {
          rubber: false,
          onMove: (p) => {
            const s1 = app.camera.toScreen(a.x, a.y),
              s2 = app.camera.toScreen(p.x, p.y);
            app.editor.window = { x1: s1.x, y1: s1.y, x2: s2.x, y2: s2.y };
          },
        })
        .catch(() => null);
      app.editor.window = null;
      app.editor._endRequest();
      app.cmdline.prompt(null);
      if (b && !b.option) st.window = doc.plotWindow = [Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y)];
    }
    return plotDialog(app, { ...st, areaMode: 'window' });
  }
  if (!r) return;
  const area = areaFor(app, st.areaMode, st.window);
  const s = settingsFor(area);
  const busy = toast('Preparing plot...', { timeout: 0 });
  try {
    const plot = computePlot(s, area);
    // 1.5 mm point markers on the page
    const fine = recordDrawing(app, { area, tol: 0.02 / plot.scale, pointSize: 1.5 / plot.scale });
    if (r === 'pdf') {
      const bytes = await exportPdf(fine, s);
      busy.remove();
      await storage.deviceSave(new Blob([bytes], { type: 'application/pdf' }), `${doc.name}.pdf`, null);
    } else {
      const blob = await exportPng(fine, { ...s, dpi: 200, background: '#ffffff' });
      busy.remove();
      await storage.deviceSave(blob, `${doc.name}.png`, null);
    }
  } catch (err) {
    busy.remove();
    app.fileError('plot', err);
  }
}

// Colors -----------------------------------------------------------------------------------

export async function colorDialog(app, initial, { allowBy = true } = {}) {
  let value = initial;
  const preview = h('span.swatch.lg');
  const label = h('span.color-label');
  const update = () => {
    preview.style.background = value === undefined ? 'transparent' : colorCss(value);
    label.textContent = value === undefined ? 'No change' : colorLabel(value);
    for (const b of body.querySelectorAll('button.aci')) b.setAttribute('aria-checked', String(Number(b.dataset.i) === value));
    if (typeof value === 'string') hex.value = value;
    else if (typeof value === 'number' && PALETTE[value]) hex.value = rgbToHex(PALETTE[value]);
  };
  const grid = h('div.aci-grid', { role: 'radiogroup', 'aria-label': 'Index colors' });
  const btn = (i) =>
    h('button.aci', {
      type: 'button',
      role: 'radio',
      'aria-label': colorLabel(i),
      'aria-checked': 'false',
      title: `${colorLabel(i)} (${PALETTE[i].join(', ')})`,
      'data-i': i,
      style: { background: `rgb(${PALETTE[i].join(',')})` },
      onClick: () => {
        value = i;
        update();
      },
    });
  // Main palette rows: hues across, value and saturation down.
  for (let row = 0; row < 10; row++) {
    for (let hue = 0; hue < 24; hue++) grid.append(btn(10 + hue * 10 + row));
  }
  const basics = h('div.aci-row', [1, 2, 3, 4, 5, 6, 7, 8, 9].map(btn));
  const grays = h('div.aci-row', [250, 251, 252, 253, 254, 255].map(btn));
  const hex = h('input.input', { type: 'color', value: typeof initial === 'string' ? initial : '#ff0000', 'aria-label': 'True color' });
  hex.addEventListener('input', () => {
    value = hex.value;
    update();
  });
  const byBtns = allowBy
    ? h(
        'div.inline',
        h('button.btn.sm', { type: 'button', onClick: () => ((value = COLOR_BYLAYER), update()) }, 'ByLayer'),
        h('button.btn.sm', { type: 'button', onClick: () => ((value = COLOR_BYBLOCK), update()) }, 'ByBlock'),
      )
    : null;
  const body = h(
    'div.color-dlg',
    h('h3.dlg-sub', 'Index colors'),
    grid,
    h('div.aci-extra', basics, grays),
    h('div.color-foot', byBtns, h('label.inline', h('span', 'True color'), hex), h('div.grow'), preview, label),
  );
  const syncRoving = roving(body, 'button.aci', { h: 1, v: 24 });
  requestAnimationFrame(() => {
    update();
    syncRoving();
  });
  const r = await openDialog({ title: 'Select color', body, size: 'lg', isDirty: () => value !== initial, actions: [{ label: 'Cancel' }, { label: 'OK', primary: true, onClick: () => ({ v: value }) }] });
  return r ? r.v : null;
}

// Units ------------------------------------------------------------------------------------

export async function unitsDialog(app) {
  const d = app.doc.drawing;
  const hd = d.header;
  const lin = select([['decimal', 'Decimal'], ['architectural', 'Architectural'], ['engineering', 'Engineering'], ['fractional', 'Fractional'], ['scientific', 'Scientific']], hd.linearFormat);
  const linP = select([0, 1, 2, 3, 4, 5, 6, 7, 8].map((p) => [p, p]), hd.linearPrecision);
  const ang = select([['deg', 'Decimal degrees'], ['dms', 'Degrees, minutes, seconds'], ['rad', 'Radians'], ['grad', 'Gradians']], hd.angularFormat);
  const angP = select([0, 1, 2, 3, 4, 5, 6, 7, 8].map((p) => [p, p]), hd.angularPrecision);
  const units = select(UNITS.map((u) => [u, { unitless: 'Unitless', in: 'Inches', ft: 'Feet', mm: 'Millimeters', cm: 'Centimeters', m: 'Meters' }[u]]), hd.units);
  const sample = h('output.sample');
  const upd = () => {
    const tmp = { ...hd, linearFormat: lin.value, linearPrecision: Number(linP.value), angularFormat: ang.value, angularPrecision: Number(angP.value) };
    sample.textContent = `Sample: ${formatLinear(1.5, tmp)}, ${formatLinear(2.0039, tmp)}, ${formatLinear(0, tmp)}   Angle: ${formatAngle(Math.PI / 4, tmp, { symbol: true })}`;
  };
  const body = h(
    'form',
    { onSubmit: (e) => e.preventDefault(), onChange: upd },
    h('div.row2', h('fieldset.fs', h('legend', 'Length'), field('Type', lin), field('Precision', linP)), h('fieldset.fs', h('legend', 'Angle'), field('Type', ang), field('Precision', angP))),
    field('Insertion scale (units of this drawing)', units, 'Used when plotting to scale and when other drawings are inserted.'),
    sample,
  );
  upd();
  const r = await openDialog({ title: 'Drawing units', body, size: 'md', actions: [{ label: 'Cancel' }, { label: 'OK', primary: true, value: true }] });
  if (!r) return;
  d.transaction('Units', () =>
    d.setHeader({ linearFormat: lin.value, linearPrecision: Number(linP.value), angularFormat: ang.value, angularPrecision: Number(angP.value), units: units.value }),
  );
}

// Drafting settings ------------------------------------------------------------------------

export async function draftingDialog(app) {
  const s = app.settings;
  const tabs = ['Object snap', 'Snap and grid', 'Polar tracking', 'Dynamic input'];
  const panels = [];
  const osnapBoxes = SNAP_MODES.map((m) => {
    const c = check(m.label, s.osnapModes.includes(m.id), { 'data-mode': m.id });
    c.prepend(h('span.snap-ico', icon(m.icon, 16)));
    return c;
  });
  const osOn = check('Object snap on (F3)', s.osnap);
  const otOn = check('Object snap tracking on (F11)', s.otrack);
  panels.push(
    h(
      'div',
      h('div.row2', osOn, otOn),
      h('div.snap-grid', osnapBoxes),
      h(
        'div.inline',
        h('button.btn.sm', { type: 'button', onClick: () => osnapBoxes.forEach((b) => (b.querySelector('input').checked = true)) }, 'Select all'),
        h('button.btn.sm', { type: 'button', onClick: () => osnapBoxes.forEach((b) => (b.querySelector('input').checked = false)) }, 'Clear all'),
      ),
    ),
  );
  const snapOn = check('Snap on (F9)', s.snap);
  const snapSp = num(s.snapSpacing, { min: 0.0001 });
  const gridOn = check('Grid on (F7)', s.grid);
  const gridSp = num(s.gridSpacing, { min: 0.0001 });
  panels.push(h('div', h('div.row2', h('fieldset.fs', h('legend', 'Snap'), snapOn, field('Spacing', snapSp)), h('fieldset.fs', h('legend', 'Grid'), gridOn, field('Spacing', gridSp)))));
  const polarOn = check('Polar tracking on (F10)', s.polar);
  const inc = select([90, 45, 30, 22.5, 18, 15, 10, 5].map((a) => [a, `${a}`]), s.polarInc);
  const orthoOn = check('Ortho mode (F8)', s.ortho);
  panels.push(h('div', polarOn, field('Increment angle (degrees)', inc), orthoOn));
  const dynOn = check('Dynamic input (F12)', s.dyn);
  const pickbox = num(s.pickbox, { min: 2, max: 20, step: 1 });
  const aperture = num(s.aperture, { min: 4, max: 40, step: 1 });
  panels.push(h('div', dynOn, h('div.row2', field('Pickbox size (px)', pickbox), field('Snap aperture (px)', aperture))));
  const tabBar = h('div.tabs', { role: 'tablist' });
  const panelHost = h('div.tab-panel#drafting-panel', { role: 'tabpanel' });
  const show = (i, focus = false) => {
    clear(tabBar);
    tabs.forEach((t, j) =>
      tabBar.append(
        h(
          'button.tab',
          {
            type: 'button',
            role: 'tab',
            id: `drafting-tab-${j}`,
            'aria-selected': String(j === i),
            'aria-controls': 'drafting-panel',
            tabindex: j === i ? '0' : '-1',
            onClick: () => show(j, true),
            onKeydown: (e) => {
              if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
              e.preventDefault();
              show((j + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length, true);
            },
          },
          t,
        ),
      ),
    );
    clear(panelHost).append(panels[i]);
    // The panel is announced by the name of its tab.
    panelHost.setAttribute('aria-labelledby', `drafting-tab-${i}`);
    if (focus) tabBar.querySelector('[aria-selected="true"]')?.focus();
  };
  show(0);
  const r = await openDialog({ title: 'Drafting settings', body: h('div', tabBar, panelHost), size: 'md', actions: [{ label: 'Cancel' }, { label: 'OK', primary: true, value: true }] });
  if (!r) return;
  const val = (c) => c.querySelector('input').checked;
  app.setSetting('osnapModes', osnapBoxes.filter(val).map((b) => b.querySelector('input').dataset.mode));
  app.setSetting('osnap', val(osOn));
  app.setSetting('otrack', val(otOn));
  app.setSetting('snap', val(snapOn));
  // A spacing that is not a positive number keeps the current one.
  const spacing = (inp, cur) => (Number(inp.value) > 0 && Number.isFinite(Number(inp.value)) ? Number(inp.value) : cur);
  app.setSetting('snapSpacing', spacing(snapSp, s.snapSpacing));
  app.setSetting('grid', val(gridOn));
  app.setSetting('gridSpacing', spacing(gridSp, s.gridSpacing));
  app.setSetting('polar', val(polarOn));
  app.setSetting('polarInc', Number(inc.value));
  // Ortho and polar tracking cannot both be on; polar wins.
  app.setSetting('ortho', val(orthoOn) && !val(polarOn));
  app.setSetting('dyn', val(dynOn));
  app.setSetting('pickbox', Math.max(2, Math.min(20, Number(pickbox.value) || 5)));
  app.setSetting('aperture', Math.max(4, Math.min(40, Number(aperture.value) || 10)));
}

// Settings -------------------------------------------------------------------------------------

export async function settingsDialog(app) {
  const s = app.settings;
  const theme = radios('theme', [['system', 'System', 'Follow the device setting'], ['light', 'Light'], ['dark', 'Dark']], app.themePref);
  const trackpad = check('Two-finger scroll pans (pinch or Ctrl+scroll zooms)', s.trackpadPan !== false);
  const selPrev = check('Highlight objects under the cursor', s.selPreview);
  const ucs = check('Show the coordinate system icon', s.showUcs !== false);
  const cmd = check('Show the command line', s.showCmdLine !== false);
  const grip = num(s.gripSize, { min: 3, max: 12, step: 1 });
  // Vibration is felt through a finger: offer the switch on touch devices whose
  // browser can vibrate (phones, tablets, touch laptops), not on a desktop PC.
  const touchInput = isPhoneLayout() || !!window.matchMedia?.('(any-pointer: coarse)')?.matches;
  const haptics = supportsHaptics() && touchInput ? check('Vibrate on snaps and picks', s.haptics !== false) : null;
  // Only the touch shell (phones and tablets) has a second layout to choose from; computers always show the AutoCAD chrome.
  const cadUi = isPhoneLayout() ? check('AutoCAD interface (classic ribbon, status bar and ViewCube)', !!app.cadUi) : null;
  const body = h(
    'form',
    { onSubmit: (e) => e.preventDefault() },
    h('fieldset.fs', h('legend', 'Theme'), theme),
    h('fieldset.fs', h('legend', 'Interaction'), trackpad, selPrev, field('Grip size (px)', grip), haptics),
    h('fieldset.fs', h('legend', 'Display'), ucs, cmd),
    cadUi ? h('fieldset.fs', h('legend', 'Interface'), cadUi, h('p.field-hint', 'Off uses the touch layout: ribbon tabs open as tool sheets.')) : null,
  );
  const r = await openDialog({ title: 'Settings', body, size: 'md', actions: [{ label: 'Cancel' }, { label: 'OK', primary: true, value: true }] });
  if (!r) return;
  app.setTheme(radioValue(body, 'theme'));
  const v = (c) => c.querySelector('input').checked;
  app.setSetting('trackpadPan', v(trackpad));
  app.setSetting('selPreview', v(selPrev));
  app.setSetting('showUcs', v(ucs));
  app.setSetting('showCmdLine', v(cmd));
  app.setSetting('gripSize', Math.max(3, Math.min(12, Number(grip.value) || 5)));
  if (haptics) app.setSetting('haptics', v(haptics));
  if (cadUi) app.setCadUi(v(cadUi));
}

// Styles ----------------------------------------------------------------------------------------

async function styleManager(app, { title, table, headerKey, make, fields, label, uses }) {
  const d = app.doc.drawing;
  const names = [...d[table].keys()];
  let current = d.header[headerKey];
  let selected = current;
  const work = new Map(names.map((n) => [n, { ...d[table].get(n) }]));
  const list = h('ul.style-list', { 'aria-label': label });
  const form = h('div.style-form');
  const renderList = () => {
    const hadFocus = list.contains(document.activeElement);
    clear(list);
    for (const n of [...work.keys()]) {
      list.append(
        h(
          'li',
          h(
            'button.style-item',
            { type: 'button', 'aria-pressed': String(n === selected), onClick: () => ((selected = n), renderList(), renderForm()) },
            h('span', n),
            n === current ? h('span.badge', 'Current') : null,
          ),
        ),
      );
    }
    if (hadFocus) list.querySelector('[aria-pressed="true"]')?.focus();
  };
  const renderForm = () => {
    clear(form);
    const st = work.get(selected);
    if (!st) return;
    for (const f of fields) {
      let ctl;
      if (f.options) {
        ctl = select(typeof f.options === 'function' ? f.options(d) : f.options, st[f.key]);
        ctl.addEventListener('change', () => (st[f.key] = f.number ? Number(ctl.value) : ctl.value));
      } else if (f.bool) {
        const c = check(f.label, !!st[f.key]);
        c.querySelector('input').addEventListener('change', (e) => (st[f.key] = e.target.checked));
        form.append(c);
        continue;
      } else if (f.text) {
        ctl = h('input.input', { type: 'text', value: st[f.key] ?? '', spellcheck: 'false' });
        ctl.addEventListener('change', () => (st[f.key] = ctl.value));
      } else {
        const shown = () => (f.deg ? +((st[f.key] * 180) / Math.PI).toFixed(6) : st[f.key]);
        const inp = (ctl = num(shown(), { min: f.min ?? null, max: f.max ?? null }));
        inp.addEventListener('change', () => {
          const v = Number(inp.value);
          if (inp.value.trim() !== '' && Number.isFinite(v) && !(v < (f.min ?? -Infinity)) && !(v > (f.max ?? Infinity))) {
            st[f.key] = f.deg ? (v * Math.PI) / 180 : v;
            inp.removeAttribute('aria-invalid');
            return;
          }
          // Out of range or not a number: keep the previous value.
          inp.value = shown();
          inp.setAttribute('aria-invalid', 'true');
          setTimeout(() => inp.removeAttribute('aria-invalid'), 1200);
        });
      }
      form.append(field(f.label, ctl, f.hint));
    }
  };
  const actions = h(
    'div.inline',
    h('button.btn.sm', {
      type: 'button',
      onClick: () => {
        const n = freeTableName(work, 'Style');
        work.set(n, { ...make(n), ...work.get(selected), name: n });
        selected = n;
        renderList();
        renderForm();
      },
    }, icon('plus', 14), 'New'),
    h('button.btn.sm', { type: 'button', onClick: () => ((current = selected), renderList()) }, 'Set current'),
    h('button.btn.sm', {
      type: 'button',
      onClick: () => {
        if (selected === 'Standard' || selected === current) return toast('The current and Standard styles cannot be deleted.', { kind: 'error' });
        const n = uses(selected);
        if (n) return toast(`"${selected}" is used by ${n} object${n === 1 ? '' : 's'} or style${n === 1 ? '' : 's'} and cannot be deleted.`, { kind: 'error' });
        work.delete(selected);
        selected = current;
        renderList();
        renderForm();
      },
    }, icon('trash', 14), 'Delete'),
  );
  renderList();
  renderForm();
  const body = h('div.style-dlg', h('div.style-side', list, actions), form);
  // New, Delete and Set current change the list without a field edit.
  const isDirty = () => current !== d.header[headerKey] || work.size !== names.length || names.some((n) => !work.has(n));
  const r = await openDialog({ title, body, size: 'lg', isDirty, actions: [{ label: 'Cancel' }, { label: 'OK', primary: true, value: true }] });
  if (!r) return;
  d.transaction(title, () => {
    for (const n of names) if (!work.has(n)) d.setTable(table, n, null);
    for (const [n, st] of work) d.setTable(table, n, { ...st, name: n });
    d.setHeader({ [headerKey]: current });
  });
}

export function textStylesDialog(app) {
  return styleManager(app, {
    title: 'Text styles',
    table: 'textStyles',
    headerKey: 'textStyle',
    label: 'Text styles',
    make: defaultTextStyle,
    // Text and multiline text, also inside blocks, and dimension styles that draw their text in it.
    uses: (name) => countStyleUses(app.doc.drawing, (e) => (e.type === 'text' || e.type === 'mtext') && e.style === name) + [...app.doc.drawing.dimStyles.values()].filter((s) => s.textStyle === name).length,
    fields: [
      { key: 'font', label: 'Font', options: [['sans', 'Drafting (proportional)'], ['mono', 'Drafting (fixed width)']] },
      { key: 'height', label: 'Height', min: 0, hint: '0 asks for the height each time text is placed.' },
      { key: 'widthFactor', label: 'Width factor', min: 0.01 },
      { key: 'oblique', label: 'Oblique angle (degrees)', deg: true, min: -85, max: 85, hint: 'From -85 to 85.' },
      { key: 'annotative', label: 'Annotative (height is paper height, scaled by ANNOTSCALE)', bool: true },
    ],
  });
}

export function dimStylesDialog(app) {
  return styleManager(app, {
    title: 'Dimension styles',
    table: 'dimStyles',
    headerKey: 'dimStyle',
    label: 'Dimension styles',
    make: defaultDimStyle,
    uses: (name) => countStyleUses(app.doc.drawing, (e) => (e.type === 'dimension' || e.type === 'leader') && e.style === name),
    fields: [
      { key: 'textStyle', label: 'Text style', options: (d) => [...d.textStyles.keys()] },
      { key: 'textHeight', label: 'Text height', min: 0.0001 },
      { key: 'arrowType', label: 'Arrowheads', options: [['closed', 'Closed filled'], ['open', 'Open'], ['tick', 'Architectural tick'], ['dot', 'Dot'], ['none', 'None']] },
      { key: 'arrowSize', label: 'Arrow size', min: 0 },
      { key: 'precision', label: 'Precision (decimal places)', options: [0, 1, 2, 3, 4, 5, 6].map((p) => [p, p]), number: true },
      { key: 'textPlacement', label: 'Text placement', options: [['above', 'Above the line'], ['centered', 'Centered in the line']] },
      { key: 'textAlign', label: 'Text alignment', options: [['aligned', 'Aligned with the line'], ['horizontal', 'Horizontal']] },
      { key: 'extOffset', label: 'Extension line offset', min: 0 },
      { key: 'extExtend', label: 'Extend beyond dimension line', min: 0 },
      { key: 'textGap', label: 'Text gap', min: 0 },
      { key: 'scale', label: 'Overall scale', min: 0.0001 },
      { key: 'prefix', label: 'Prefix', text: true },
      { key: 'suffix', label: 'Suffix', text: true },
      { key: 'trailingZeros', label: 'Keep trailing zeros', bool: true },
    ],
  });
}

function countStyleUses(d, test) {
  let n = 0;
  for (const e of d.entities.values()) if (test(e)) n++;
  for (const b of d.blocks.values()) for (const e of b.entities) if (test(e)) n++;
  return n;
}

// Linetypes ------------------------------------------------------------------------------------

export async function linetypesDialog(app) {
  const d = app.doc.drawing;
  const rows = STANDARD_LINETYPES.map((lt) => {
    const loaded = !!tableKey(d.linetypes, lt.name);
    const c = check(`${lt.name}  ${lt.description}`, loaded, { 'data-name': lt.name });
    return c;
  });
  const lts = num(d.header.ltscale, { min: 0.000001 });
  const body = h('form', { onSubmit: (e) => e.preventDefault() }, h('p.field-hint', 'Checked linetypes are available in this drawing.'), h('div.lt-list', rows), field('Global linetype scale', lts));
  const r = await openDialog({ title: 'Linetypes', body, size: 'md', actions: [{ label: 'Cancel' }, { label: 'OK', primary: true, value: true }] });
  if (!r) return;
  // The current linetype is in use too (new objects get it).
  const used = new Set([...d.layers.values()].map((l) => l.linetype));
  used.add(d.header.cltype);
  for (const e of d.entities.values()) used.add(e.linetype);
  for (const b of d.blocks.values()) for (const e of b.entities) used.add(e.linetype);
  d.transaction('Linetypes', () => {
    for (const c of rows) {
      const inp = c.querySelector('input');
      const name = inp.dataset.name;
      // An imported DASHED is the standard Dashed: names ignore case.
      const key = tableKey(d.linetypes, name);
      if (inp.checked && !key) d.setTable('linetypes', name, { ...STANDARD_LINETYPES.find((l) => l.name === name) });
      if (!inp.checked && key && name !== 'Continuous' && !used.has(key)) d.setTable('linetypes', key, null);
    }
    const v = Number(lts.value);
    if (v > 0 && v !== d.header.ltscale) d.setHeader({ ltscale: v });
  });
}

// Quick select -----------------------------------------------------------------------------------

export async function quickSelectDialog(app) {
  const d = app.doc.drawing;
  if (!d.entities.size) {
    app.cmdline.log('The drawing has no objects to select.', 'muted');
    return;
  }
  const types = [...new Set([...d.entities.values()].map((e) => e.type))].sort();
  const typeSel = select([['*', 'All object types'], ...types.map((t) => [t, t[0].toUpperCase() + t.slice(1)])], '*');
  const prop = select([['layer', 'Layer'], ['color', 'Color'], ['linetype', 'Linetype'], ['lineweight', 'Lineweight']], 'layer');
  const op = select([['eq', 'Equals'], ['ne', 'Does not equal'], ['any', 'Select all']], 'eq');
  const valueHost = h('div');
  let valueCtl;
  const makeValue = () => {
    const vals = [...new Set([...d.entities.values()].filter((e) => typeSel.value === '*' || e.type === typeSel.value).map((e) => e[prop.value]))];
    const label = (v) => (prop.value === 'color' ? colorLabel(v) : prop.value === 'lineweight' ? lwLabel(v) : String(v));
    valueCtl = select(vals.map((v) => [JSON.stringify(v), label(v)]), JSON.stringify(vals[0]));
    clear(valueHost).append(field('Value', valueCtl));
  };
  makeValue();
  const add = check('Add to the current selection', false);
  const body = h('form', { onSubmit: (e) => e.preventDefault() }, field('Object type', typeSel), field('Property', prop), field('Operator', op), valueHost, add);
  typeSel.addEventListener('change', makeValue);
  prop.addEventListener('change', makeValue);
  const r = await openDialog({ title: 'Quick select', body, size: 'sm', actions: [{ label: 'Cancel' }, { label: 'Select', primary: true, value: true }] });
  if (!r) return;
  const target = valueCtl?.value !== undefined ? JSON.parse(valueCtl.value) : undefined;
  const out = add.querySelector('input').checked ? new Set(app.doc.selection) : new Set();
  for (const [id, e] of d.entities) {
    if (typeSel.value !== '*' && e.type !== typeSel.value) continue;
    if (!d.layerEditable(e.layer)) continue;
    const v = e[prop.value];
    if (op.value === 'any' || (op.value === 'eq' && v === target) || (op.value === 'ne' && v !== target)) out.add(id);
  }
  app.editor.setSelection([...out]);
  app.cmdline.log(`${out.size} object${out.size === 1 ? '' : 's'} selected`, 'muted');
}

// Purge -----------------------------------------------------------------------------------------

export async function purgeDialog(app) {
  const d = app.doc.drawing;
  const usedLayers = new Set(['0', d.header.clayer]);
  const usedLts = new Set(['Continuous', 'ByLayer', 'ByBlock', d.header.cltype]);
  const usedText = new Set(['Standard', d.header.textStyle]);
  const usedDim = new Set(['Standard', d.header.dimStyle]);
  const usedBlocks = new Set();
  const pending = [];
  const scan = (list) => {
    for (const e of list) {
      usedLayers.add(e.layer);
      usedLts.add(e.linetype);
      if (e.style) {
        usedText.add(e.style);
        usedDim.add(e.style);
      }
      if (e.type === 'insert' && !usedBlocks.has(e.name)) {
        usedBlocks.add(e.name);
        pending.push(e.name);
      }
    }
  };
  scan(d.entities.values());
  // Blocks nested in used blocks are used too, whatever order they were defined in.
  while (pending.length) {
    const b = d.blocks.get(pending.pop());
    if (b) scan(b.entities);
  }
  for (const l of d.layers.values()) usedLts.add(l.linetype);
  for (const s of d.dimStyles.values()) usedText.add(s.textStyle);
  const groups = [
    ['Layers', 'layers', [...d.layers.keys()].filter((n) => !usedLayers.has(n))],
    ['Linetypes', 'linetypes', [...d.linetypes.keys()].filter((n) => !usedLts.has(n))],
    ['Text styles', 'textStyles', [...d.textStyles.keys()].filter((n) => !usedText.has(n))],
    ['Dimension styles', 'dimStyles', [...d.dimStyles.keys()].filter((n) => !usedDim.has(n))],
    ['Blocks', 'blocks', [...d.blocks.keys()].filter((n) => !usedBlocks.has(n))],
  ];
  const total = groups.reduce((s, g) => s + g[2].length, 0);
  const body = h(
    'div.purge',
    total
      ? groups.filter((g) => g[2].length).map(([label, , names]) => h('section', h('h3.dlg-sub', `${label} (${names.length})`), h('p.purge-names', names.join(', '))))
      : h('p.dialog-text', 'Nothing to purge. Every layer, linetype, style and block is in use.'),
  );
  const r = await openDialog({ title: 'Purge unused items', body, size: 'md', actions: total ? [{ label: 'Cancel' }, { label: `Purge ${total} item${total === 1 ? '' : 's'}`, danger: true, value: true }] : [{ label: 'Close' }] });
  if (!r) return;
  d.transaction('Purge', () => {
    for (const [, table, names] of groups) for (const n of names) table === 'blocks' ? d.setBlock(n, null) : d.setTable(table, n, null);
  });
  toast(`Purged ${total} unused item${total === 1 ? '' : 's'}.`, { kind: 'success' });
}

// Help and shortcuts ------------------------------------------------------------------------------

const SHORTCUTS = [
  ['General', [['Command search', `${MOD}+K`], ['Repeat last command', 'Enter or Space'], ['Cancel', 'Esc'], ['Undo', `${MOD}+Z`], ['Redo', `${MOD}+Y`], ['Help', 'F1'], ['Command history', 'F2']]],
  ['Files', [['New drawing', `${MOD}+N`], ['Open', `${MOD}+O`], ['Save', `${MOD}+S`], ['Save as', `${MOD}+Shift+S`], ['Plot', `${MOD}+P`]]],
  ['Editing', [['Copy', `${MOD}+C`], ['Cut', `${MOD}+X`], ['Paste', `${MOD}+V`], ['Copy with base point', `${MOD}+Shift+C`], ['Select all', `${MOD}+A`], ['Erase selection', 'Delete'], ['Properties', `${MOD}+1`]]],
  ['Drafting aids', [['Object snap', 'F3'], ['Grid', 'F7'], ['Ortho', 'F8'], ['Snap', 'F9'], ['Polar tracking', 'F10'], ['Object snap tracking', 'F11'], ['Dynamic input', 'F12']]],
  ['View', [['Zoom', 'Mouse wheel, pinch'], ['Pan', 'Middle drag, two-finger drag'], ['Zoom extents', 'Double click middle button'], ['Pan with keys', 'Arrow keys'], ['Zoom in or out', `${MOD}+= / ${MOD}+-`], ['Clean screen', `${MOD}+0`], ['Command line', `${MOD}+9`]]],
];

export function shortcutsDialog() {
  const body = h(
    'div.shortcuts',
    SHORTCUTS.map(([group, rows]) => h('section', h('h3.dlg-sub', group), h('dl.kv', rows.map(([a, b]) => [h('dt', a), h('dd', h('kbd', b))])))),
  );
  return openDialog({ title: 'Keyboard shortcuts', body, size: 'lg', actions: [{ label: 'Close', primary: true }] });
}

export function helpDialog(app) {
  const cmds = commandList(app.commands)
    .filter((c) => !['GRIPEDIT', 'TEXTEDIT'].includes(c.name))
    .sort((a, b) => a.name.localeCompare(b.name));
  const body = h(
    'div.help',
    h(
      'section',
      h('h3.dlg-sub', 'Getting started'),
      h(
        'ul.help-list',
        h('li', 'Pick a tool from the ribbon, or type a command name (or its short alias, like L for Line) and press Enter.'),
        h('li', 'Follow the prompt on the command line. Click the options shown there, or type the highlighted letter.'),
        h('li', 'Press Enter or Space to finish a command or repeat the last one. Press Esc to cancel.'),
        h('li', 'Select objects first and then pick a command, or start the command and select when asked.'),
        h('li', 'Drag from left to right to select objects fully inside the window; right to left selects everything the window touches.'),
        h('li', 'Drag the blue grips of selected objects to stretch them. Press Space while dragging to move, rotate, scale or mirror.'),
      ),
    ),
    h(
      'section',
      h('h3.dlg-sub', 'Typing coordinates'),
      h(
        'dl.kv',
        [
          ['10,20', 'Absolute point'],
          ['@5,0', 'Relative to the last point'],
          ['@50<30', 'Distance 50 at 30 degrees from the last point'],
          ['25', 'Distance along the current cursor direction'],
          ['<45', 'Lock the angle for the next point'],
        ].map(([a, b]) => [h('dt', h('kbd', a)), h('dd', b)]),
      ),
    ),
    h(
      'section',
      h('h3.dlg-sub', `Commands (${cmds.length})`),
      h(
        'dl.kv.cmds',
        cmds.map((c) => [h('dt', h('code', c.name), c.aliases?.length ? h('small', ` ${c.aliases.filter((a) => a.length <= 4).join(', ')}`) : null), h('dd', c.label)]),
      ),
    ),
  );
  return openDialog({ title: 'Help', body, size: 'lg', actions: [{ label: 'Keyboard shortcuts', onClick: () => (setTimeout(() => shortcutsDialog()), true) }, { label: 'Close', primary: true }] });
}

// Command search ------------------------------------------------------------------------------------

export async function commandPalette(app) {
  const all = commandList(app.commands).filter((c) => !['GRIPEDIT', 'TEXTEDIT'].includes(c.name));
  const input = h('input.input.palette-input', { type: 'search', role: 'combobox', 'aria-expanded': 'true', 'aria-autocomplete': 'list', placeholder: 'Search commands', 'aria-label': 'Search commands', 'aria-controls': 'palette-list', autocomplete: 'off', spellcheck: 'false' });
  const list = h('ul.palette-list#palette-list', { role: 'listbox', 'aria-label': 'Commands' });
  let items = [];
  let index = 0;
  let chosen = null;
  const render = () => {
    const q = input.value.trim().toLowerCase();
    items = all
      .map((c) => {
        const hay = `${c.label} ${c.name} ${(c.aliases || []).join(' ')}`.toLowerCase();
        const score = !q ? 1 : c.name.toLowerCase() === q || c.aliases?.some((a) => a.toLowerCase() === q) ? 100 : c.label.toLowerCase().startsWith(q) ? 50 : hay.includes(q) ? 10 : 0;
        return { c, score };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || a.c.label.localeCompare(b.c.label))
      .slice(0, 50)
      .map((x) => x.c);
    index = Math.min(index, Math.max(0, items.length - 1));
    clear(list);
    items.forEach((c, i) =>
      list.append(
        h(
          'li.palette-item',
          { role: 'option', id: `pal-${i}`, 'aria-selected': String(i === index), onClick: () => pick(i) },
          icon(c.icon, 16),
          h('span.palette-label', c.label),
          h('span.palette-cmd', c.name),
        ),
      ),
    );
    input.setAttribute('aria-activedescendant', items.length ? `pal-${index}` : '');
    list.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  };
  const pick = (i) => {
    chosen = items[i];
    document.querySelector('dialog[open]')?._close(null);
  };
  input.addEventListener('input', () => ((index = 0), render()));
  input.addEventListener('keydown', (e) => {
    // Enter and the arrow keys belong to the input method while it composes.
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      index = Math.min(items.length - 1, index + 1);
      render();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      index = Math.max(0, index - 1);
      render();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (items.length) pick(index);
    }
  });
  render();
  await openDialog({ title: 'Search commands', body: h('div.palette', input, list), size: 'md', className: 'palette-dlg', initialFocus: 'input' });
  if (chosen) app.run(chosen.name);
}

// Phone tool sheet --------------------------------------------------------------------------------

/**
 * AutoCAD's ribbon tabs as a touch sheet. The tabs run across the top, each
 * page is its ribbon tab's panels, and split tools open their options before
 * running. Choosing a tool writes where it lives on the ribbon to the command
 * line ("Circle: 2-Point — Home ▸ Draw ▸ Circle ▸ 2-Point") and starts it.
 *
 * For speed on a phone the sheet searches every tab by English tool, command or
 * option name, keeps the last few tools picked in a Recent row, and remembers
 * the last tab opened. On a landscape touch screen the sheet becomes a full-height
 * side drawer with the tabs as a vertical rail (in CSS), so the tablist reports
 * its orientation and the arrow keys follow it.
 */
export async function toolSheet(app, tab) {
  const startId = tab?.id || loadPhoneTab() || PHONE_TABS[0].id;
  const first = buildPhoneSheet(app, startId);
  if (!first) return;
  let picked = null;
  let activeId = first.id;
  let recent = loadRecentTools();
  let catalog = null;
  savePhoneTab(activeId);

  const strip = h('div.ts-tabs', { role: 'tablist', 'aria-label': 'AutoCAD ribbon tabs' });
  // Matches the landscape drawer rules in dialogs.css (a touch screen held sideways).
  const isLandscapeDrawer = () =>
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(orientation: landscape) and (pointer: coarse) and (max-width: 1600px)').matches;
  const syncTabOrientation = () => strip.setAttribute('aria-orientation', isLandscapeDrawer() ? 'vertical' : 'horizontal');
  syncTabOrientation();
  // On a narrow upright phone the tab strip scrolls sideways and the last tab (Output)
  // waits off-screen. Edge fades and an arrow hint show that there are more tabs to the
  // side; the landscape drawer hides them because all six tabs are on its rail.
  const stripHint = h('span.ts-tabs-hint', { 'aria-hidden': 'true' }, icon('chevron-right', 16));
  const stripWrap = h('div.ts-tabs-wrap', strip, stripHint);
  const updateTabOverflow = () => {
    const cs = getComputedStyle(strip);
    const { canLeft, canRight } = tabOverflow({
      scrollLeft: strip.scrollLeft,
      scrollWidth: strip.scrollWidth,
      clientWidth: strip.clientWidth,
      padLeft: Number.parseFloat(cs.paddingLeft) || 0,
      padRight: Number.parseFloat(cs.paddingRight) || 0,
    });
    stripWrap.classList.toggle('can-left', canLeft);
    stripWrap.classList.toggle('can-right', canRight);
  };
  const revealActiveTab = () => {
    const active = strip.querySelector('.ts-tab[aria-selected="true"]');
    try {
      active?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    } catch {
      /* older browsers: the strip stays where it is */
    }
    updateTabOverflow();
  };
  strip.addEventListener('scroll', updateTabOverflow, { passive: true });
  const searchInput = h('input.ts-search-input', {
    type: 'search',
    placeholder: 'Search tools',
    'aria-label': 'Search tools',
    autocomplete: 'off',
    autocapitalize: 'off',
    spellcheck: 'false',
    enterkeyhint: 'search',
  });
  const searchClear = h(
    'button.icon-btn.sm.ts-search-clear',
    {
      type: 'button',
      'aria-label': 'Clear search',
      hidden: true,
      onClick: () => {
        searchInput.value = '';
        renderCurrent();
        content.scrollTop = 0;
        searchInput.focus();
      },
    },
    icon('x', 14),
  );
  const search = h('div.ts-search', icon('search', 16), searchInput, searchClear);
  const recentBar = h('div.ts-recent', { role: 'group', 'aria-label': 'Recent tools', hidden: true });
  const content = h('div.ts-content');
  const view = h('div.ts', search, stripWrap, recentBar, content);

  const closeSheet = () => document.querySelector('dialog.tool-sheet[open]')?._close?.(null);
  const finish = (tool, remember = true) => {
    if (remember) recent = rememberRecentTool(tool);
    picked = tool;
    closeSheet();
  };

  const runTile = (tabId, tabLabel, panelTitle, tile, variant) => {
    const label = variant && variant.label !== tile.label ? `${tile.label}: ${variant.label}` : tile.label;
    finish({
      cmd: variant ? variant.cmd : tile.cmd,
      args: variant ? variant.args : tile.args,
      label,
      icon: (variant && variant.icon) || tile.icon,
      trace: phoneTrace(tabLabel, panelTitle, tile.label, variant?.label),
      tab: tabId,
    });
  };

  const selectTab = (id, focusTab = false) => {
    if (!phoneTabById(id)) return;
    if (id !== activeId) {
      activeId = id;
      savePhoneTab(id);
    }
    // Choosing a tab leaves the search and shows that tab's panels.
    searchInput.value = '';
    renderTabs();
    renderCurrent();
    content.scrollTop = 0;
    if (focusTab) strip.querySelector(`#tstab-${activeId}`)?.focus({ preventScroll: true });
    else searchInput.blur?.();
  };

  const renderTabs = () => {
    clear(strip);
    for (const t of PHONE_TABS) {
      const selected = t.id === activeId;
      const btn = h(
        'button.ts-tab',
        {
          type: 'button',
          role: 'tab',
          id: `tstab-${t.id}`,
          'aria-selected': String(selected),
          tabindex: selected ? '0' : '-1',
          onClick: () => selectTab(t.id),
        },
        icon(t.icon, 16),
        h('span', t.label),
      );
      btn.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
        const ids = PHONE_TABS.map((x) => x.id);
        const i = ids.indexOf(activeId);
        const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1;
        const j = (i + step + ids.length) % ids.length;
        e.preventDefault();
        selectTab(ids[j], true);
      });
      strip.append(btn);
    }
    // Bring the selected tab fully into view (Output starts mostly off-screen on a phone).
    revealActiveTab();
  };

  const renderRecent = () => {
    clear(recentBar);
    recentBar.hidden = !recent.length || !!searchInput.value.trim();
    if (recentBar.hidden) return;
    recentBar.append(h('span.ts-recent-title', 'Recent'));
    for (const r of recent) {
      recentBar.append(
        h(
          'button.ts-recent-chip',
          { type: 'button', title: r.trace, 'aria-label': `Recent tool: ${r.label}`, onClick: () => finish(r) },
          icon(r.icon, 16),
          h('span', r.label),
        ),
      );
    }
  };

  const openOptions = (tabId, tabLabel, panelTitle, tile, backLabel = tabLabel) => {
    const scroll = content.scrollTop;
    const path = `${tabLabel} ▸ ${panelTitle} ▸ ${tile.label}`;
    const list = h(
      'div.ts-option-list',
      tile.variants.map((v) =>
        h(
          'button.ts-option',
          { type: 'button', onClick: () => runTile(tabId, tabLabel, panelTitle, tile, v) },
          icon(v.icon, 22),
          h('span.ts-option-label', v.label),
          h('span.ts-option-arrow', icon('chevron-right', 15)),
        ),
      ),
    );
    const back = h(
      'button.icon-btn.ts-back',
      {
        type: 'button',
        'aria-label': `Back to ${backLabel}`,
        onClick: () => {
          renderCurrent();
          content.scrollTop = scroll;
          [...content.querySelectorAll('.tool-tile')].find((b) => b.dataset.key === tile.key)?.focus({ preventScroll: true });
        },
      },
      icon('chevron-left', 20),
    );
    clear(content);
    content.append(h('div.ts-options', h('div.ts-options-head', back, h('div', h('h3.ts-options-title', tile.label), h('span.ts-options-path', path))), list));
    content.scrollTop = 0;
    back.focus({ preventScroll: true });
  };

  // tabLabel is the AutoCAD ribbon tab for traces and option paths; backLabel is where
  // the options view returns to (the Modify sheet returns to Modify, tracing Home ▸ Modify).
  const tileButton = (tabId, tabLabel, panelTitle, tile, backLabel = tabLabel) => {
    if (tile.kind === 'toggle') {
      const on = !!app.settings?.[tile.setting];
      const sub = h('span.tool-tile-sub', on ? 'On' : 'Off');
      const btn = h(
        'button.tool-tile.toggle',
        {
          type: 'button',
          'aria-pressed': String(on),
          onClick: () => {
            app.toggleSetting(tile.setting);
            const next = !!app.settings?.[tile.setting];
            btn.setAttribute('aria-pressed', String(next));
            sub.textContent = next ? 'On' : 'Off';
          },
        },
        icon(tile.icon, 24),
        h('span.tool-tile-label', tile.label),
        sub,
      );
      return btn;
    }
    if (tile.kind === 'theme') {
      const btn = h(
        'button.tool-tile.theme',
        {
          type: 'button',
          role: 'radio',
          'aria-checked': String(app.themePref === tile.value),
          onClick: () => {
            app.setTheme(tile.value);
            for (const b of content.querySelectorAll('.tool-tile.theme')) {
              b.setAttribute('aria-checked', String(b.dataset.theme === tile.value));
            }
          },
        },
        icon(tile.icon, 24),
        h('span.tool-tile-label', tile.label),
      );
      btn.dataset.theme = tile.value;
      return btn;
    }
    const variants = tile.variants?.length ? tile.variants : null;
    const key = `${tabId}/${panelTitle}/${tile.label}`;
    const btn = h(
      `button.tool-tile${variants ? '.has-options' : ''}`,
      {
        type: 'button',
        onClick: () => {
          if (variants) openOptions(tabId, tabLabel, panelTitle, { ...tile, variants, key }, backLabel);
          else runTile(tabId, tabLabel, panelTitle, tile);
        },
      },
      icon(tile.icon, 24),
      h('span.tool-tile-label', tile.label),
      variants ? h('span.tool-tile-sub', `${variants.length} options`, icon('chevron-down', 11)) : null,
    );
    btn.dataset.key = key;
    return btn;
  };

  const renderCurrent = () => {
    clear(content);
    const q = searchInput.value.trim();
    searchClear.hidden = !q;
    if (q) {
      clear(recentBar);
      recentBar.hidden = true;
      const results = searchPhoneTools(app, q, (catalog ||= phoneCatalog(app)));
      if (!results.length) {
        content.append(h('p.ts-empty', `No tools match "${q}". Try a tool or command name, such as LINE or CIRCLE.`));
        return;
      }
      for (const section of results) {
        const grid = h('div.tool-grid');
        for (const tile of section.tiles) grid.append(tileButton(section.tabId, section.tabLabel, section.panelTitle, tile));
        content.append(
          h('section.ts-panel', { 'aria-label': section.title }, h('h3.ts-panel-title', section.title), grid),
        );
      }
      return;
    }
    renderRecent();
    const sheet = buildPhoneSheet(app, activeId);
    if (!sheet) return;
    // A shortcut tab (Modify) shows its panel, while each tool traces AutoCAD's real tab (Home).
    const traceTab = sheet.ribbonLabel || sheet.label;
    for (const section of sheet.sections) {
      const grid = h('div.tool-grid');
      for (const tile of section.tiles) grid.append(tileButton(sheet.id, traceTab, section.title, tile, sheet.label));
      content.append(h('section.ts-panel', { 'aria-label': `${section.title} — ${sheet.label}` }, h('h3.ts-panel-title', section.title), grid));
    }
  };

  searchInput.addEventListener('input', () => {
    renderCurrent();
    content.scrollTop = 0;
  });
  searchInput.addEventListener('keydown', (e) => {
    // The first Escape clears what is typed; the next one closes the sheet.
    if (e.key === 'Escape' && searchInput.value) {
      e.preventDefault();
      e.stopPropagation();
      searchInput.value = '';
      renderCurrent();
      content.scrollTop = 0;
    }
  });

  renderTabs();
  renderCurrent();
  const onResize = () => {
    syncTabOrientation();
    updateTabOverflow();
  };
  window.addEventListener('resize', onResize);
  const done = openDialog({
    title: 'AutoCAD tools',
    body: view,
    size: 'sheet',
    className: 'sheet tool-sheet',
    initialFocus: '.ts-tab[aria-selected="true"]',
  });
  // The strip only has a width once the dialog is in the page.
  revealActiveTab();
  await done;
  window.removeEventListener('resize', onResize);
  if (picked) {
    app.cmdline?.log(picked.trace, 'muted');
    app.run(picked.cmd, picked.args);
  }
}

/** True when `id` is one of the rail's ribbon tabs. */
function phoneTabById(id) {
  return PHONE_TABS.some((t) => t.id === id);
}
