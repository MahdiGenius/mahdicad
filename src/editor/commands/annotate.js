/**
 * Annotation commands: text, multiline text, dimensions, leaders, hatching.
 */
import { opts } from '../input.js';
import { closestPoint, intersectPrims, toPrims } from '../../core/geom/index.js';
import RBush from 'rbush';
import { findBoundary, toHatchLoops } from '../../core/hatch/boundary.js';
import { loopsToRings, pointInRing } from '../../core/hatch/fill.js';
import { getPattern, patternNames } from '../../core/hatch/patterns.js';
import { tessellate, transformEntity } from '../../core/geom/index.js';
import { insertMatrix } from '../../core/tessellate.js';
import { drawBands } from '../../core/display.js';
import { angleOf, loopFromEntity } from './util.js';
import { tableKey } from '../../core/schema.js';
import { layoutText, layoutMText, measureText } from '../../core/text/layout.js';
import { buildLeader, dimStyleOf } from '../../core/dims.js';
import { colorCss } from '../../core/colors.js';

/** CSS colour the renderer will draw this entity's text in, for the editor. */
export function textColorCss(ed, ent) {
  const d = ed.drawing;
  const layer = d.layers.get(ent.layer ?? '0') ?? d.layers.get('0');
  const layerColor = layer?.color ?? 7;
  const fg = ed.renderer?.theme?.fg ?? [255, 255, 255];
  return colorCss(ent.color ?? 256, layerColor, `rgb(${fg.join(',')})`);
}

/** Closed polyline around a text entity's box, for edit previews. */
export function textFrameEntity(ed, ent) {
  const style = ed.drawing.textStyles.get(ent.style);
  const lay = ent.type === 'mtext' ? layoutMText(ent, style) : layoutText(ent, style);
  const pts = [];
  for (let i = 0; i < lay.box.length; i += 2) pts.push(lay.box[i], lay.box[i + 1], 0);
  return ed.make('polyline', { pts, closed: true, width: 0, linetype: 'Continuous' });
}

/** Closed polyline from a flat world box [BL, BR, TR, TL], for edit previews. */
export function boxFrameEntity(ed, box) {
  const pts = [];
  for (let i = 0; i < box.length; i += 2) pts.push(box[i], box[i + 1], 0);
  return ed.make('polyline', { pts, closed: true, width: 0, linetype: 'Continuous' });
}

/** The laid-out text of a leader (geometry + world box), or null when it has none. */
export function leaderTextLayout(ed, ent) {
  const ds = dimStyleOf(ed.drawing, ent.style);
  const g = buildLeader(ent, ds);
  if (!g.text || !g.text.value) return null;
  const t = { type: 'text', widthFactor: 1, oblique: 0, ...g.text };
  return { text: t, box: layoutText(t, ed.drawing.textStyles.get(ds.textStyle)).box };
}

const JUSTIFY = [
  { key: 'L', label: 'Left', value: 'left|baseline' },
  { key: 'C', label: 'Center', value: 'center|baseline' },
  { key: 'R', label: 'Right', value: 'right|baseline' },
  { key: 'A', label: 'Align', value: 'align' },
  { key: 'F', label: 'Fit', value: 'fit' },
  // Middle centres on the whole text including descenders; MC on the cap
  // height. Both are stored as center|middle (as in DXF): Middle only
  // shifts the insertion point AutoCAD-style at creation time.
  { key: 'M', label: 'Middle', value: 'center|midall' },
  { key: 'TL', label: 'Top left', value: 'left|top' },
  { key: 'TC', label: 'Top center', value: 'center|top' },
  { key: 'TR', label: 'Top right', value: 'right|top' },
  { key: 'ML', label: 'Middle left', value: 'left|middle' },
  { key: 'MC', label: 'Middle center', value: 'center|middle' },
  { key: 'MR', label: 'Middle right', value: 'right|middle' },
  { key: 'BL', label: 'Bottom left', value: 'left|bottom' },
  { key: 'BC', label: 'Bottom center', value: 'center|bottom' },
  { key: 'BR', label: 'Bottom right', value: 'right|bottom' },
];

/** MTEXT attachment keywords, as offered at its Justify prompt. */
const ATTACH = [
  { key: 'TL', label: 'Top left', value: 'tl' },
  { key: 'TC', label: 'Top center', value: 'tc' },
  { key: 'TR', label: 'Top right', value: 'tr' },
  { key: 'ML', label: 'Middle left', value: 'ml' },
  { key: 'MC', label: 'Middle center', value: 'mc' },
  { key: 'MR', label: 'Middle right', value: 'mr' },
  { key: 'BL', label: 'Bottom left', value: 'bl' },
  { key: 'BC', label: 'Bottom center', value: 'bc' },
  { key: 'BR', label: 'Bottom right', value: 'br' },
];

export const TEXT = {
  name: 'TEXT',
  aliases: ['DT', 'DTEXT'],
  label: 'Single line text',
  icon: 'text',
  async run(ed) {
    let just = ed.textJustify ?? 'left|baseline';
    // Enter at the start point repeats under the last line (AutoCAD): only
    // straight after TEXT, and only for the ordinary justifications.
    const repeat = ed._textRepeat && just !== 'align' && just !== 'fit' ? ed._textRepeat : null;
    let mode = just === 'align' ? 'align' : just === 'fit' ? 'fit' : 'normal';
    let repeatSkip = false;
    let p;
    for (;;) {
      p = await ed.getPoint(`Start point of text (justify: ${JUSTIFY.find((j) => j.value === just)?.label ?? 'Left'})`, { options: opts('Justify', 'Style') });
      if (!p && repeat) {
        repeatSkip = true;
        p = { ...repeat.pos };
        break;
      }
      if (!p) return;
      if (p.option === 'justify') {
        const j = await ed.getKeyword('Justification', JUSTIFY, just);
        if (j) just = ed.textJustify = j;
        mode = just === 'align' ? 'align' : just === 'fit' ? 'fit' : 'normal';
        // Align/Fit continue with their baseline endpoints, no start point.
        if (mode !== 'normal') {
          p = null;
          break;
        }
        continue;
      }
      if (p.option === 'style') {
        const names = [...ed.drawing.textStyles.keys()];
        const s = await ed.getString(`Text style name (${names.join(', ')})`, { default: ed.header.textStyle });
        // Style names ignore letter case, as in DXF and DWG.
        const key = s ? tableKey(ed.drawing.textStyles, s) : null;
        if (key) ed.commit('Text style', () => ed.drawing.setHeader({ textStyle: key }));
        else if (s) ed.ui.log(`There is no text style named "${s}".`, 'error');
        continue;
      }
      break;
    }
    const style = ed.drawing.textStyles.get(repeatSkip ? repeat.style : ed.header.textStyle) ?? ed.drawing.textStyles.get(ed.header.textStyle);
    const wfStyle = style?.widthFactor > 0 ? style.widthFactor : 1;
    let h, rot, halign = 'left', valign = 'baseline', pos;
    let baseLen = 0;
    let annotPaper = 0;
    const annotScale = () => (ed.header.annotScale > 0 ? ed.header.annotScale : 1);
    if (repeatSkip) {
      h = repeat.h;
      rot = repeat.rot;
      annotPaper = repeat.paperH || 0;
      just = repeat.just;
      const [ha, va] = just.split('|');
      halign = ha;
      valign = va === 'midall' ? 'middle' : va;
      pos = p;
    } else if (mode !== 'normal') {
      // Align/Fit: two baseline endpoints give the orientation and length.
      // Align scales the height to fit; Fit keeps the prompted height and
      // condenses/stretches the width to fit (both computed per typed line).
      const p1 = p ?? (await ed.getPoint('Specify first endpoint of text baseline'));
      if (!p1 || p1.option) return;
      const p2 = await ed.getPoint('Specify second endpoint of text baseline', {
        base: p1,
        preview: (cur) => [ed.make('polyline', { pts: [p1.x, p1.y, 0, cur.x, cur.y, 0], closed: false, width: 0, linetype: 'Continuous' })],
      });
      if (!p2 || p2.option) return;
      baseLen = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      if (!(baseLen > 0)) return;
      rot = Math.atan2(p2.y - p1.y, p2.x - p1.x);
      pos = p1;
      if (mode === 'fit') {
        h = await ed.getDistance(style?.annotative ? 'Paper text height' : 'Height', { base: p1, default: style?.annotative ? (style.height > 0 ? style.height : ed.header.textHeight * annotScale()) : ed.header.textHeight, rubber: false, noReadout: true });
        if (typeof h !== 'number' || h <= 0) return;
        if (style?.annotative) annotPaper = h;
        if (style?.annotative) h = annotPaper / annotScale();
        else if (h !== ed.header.textHeight) ed.commit('Text height', () => ed.drawing.setHeader({ textHeight: h }));
      } else {
        h = ed.header.textHeight; // placeholder until a value gives the fit height
      }
    } else if (style?.annotative) {
      // Annotative style: ask the paper height and scale it to drawing units.
      const paperH = await ed.getDistance('Paper text height', { base: p, default: style.height > 0 ? style.height : ed.header.textHeight * annotScale(), rubber: false, noReadout: true });
      if (typeof paperH !== 'number' || paperH <= 0) return;
      annotPaper = paperH;
      h = paperH / annotScale();
    } else {
      h = style?.height > 0 ? style.height : null;
      if (!h) {
        // No rubber line or readout here: with the cursor far from the insertion
        // point they stretch across the screen and only distract from typing
        // the height (or pressing Enter for the default).
        h = await ed.getDistance('Height', { base: p, default: ed.header.textHeight, rubber: false, noReadout: true });
        if (typeof h !== 'number' || h <= 0) return;
        if (h !== ed.header.textHeight) ed.commit('Text height', () => ed.drawing.setHeader({ textHeight: h }));
      }
    }
    if (mode === 'normal' && !repeatSkip) {
      // Every new text starts unrotated: remembering the last rotation turned a
      // single accidental 180-degree pick into upside-down text forever.
      rot = await ed.getAngle('Rotation angle of text', { base: p, default: 0, rubber: false, noReadout: true });
      if (typeof rot !== 'number') return;
      const [ha, va] = just.split('|');
      halign = ha;
      valign = va === 'midall' ? 'middle' : va;
      pos = p;
      // Middle: the picked point is the midpoint of all the text including
      // descenders (0.35h above the baseline), MC's is the cap midpoint
      // (0.5h). Both store as center|middle, so shift the insertion point.
      if (va === 'midall') pos = { x: p.x - Math.sin(rot) * 0.15 * h, y: p.y + Math.cos(rot) * 0.15 * h };
    }
    const unitsOf = (v) => measureText(v, 1, wfStyle, style?.font) / wfStyle;
    const hFor = (v) => (mode === 'align' && unitsOf(v) > 0 ? baseLen / unitsOf(v) : h);
    const wfFor = (v) => (mode === 'fit' && unitsOf(v) > 0 ? baseLen / (unitsOf(v) * h) : wfStyle);
    const below = (pnt, hgt) => ({ x: pnt.x + Math.sin(rot) * hgt * 1.6667, y: pnt.y - Math.cos(rot) * hgt * 1.6667 });
    // Rows belong to sets (AutoCAD): Enter continues below in the same set,
    // clicking elsewhere starts a new set there, Tab moves between sets.
    const sets = [{ pos: { ...pos } }];
    let setIdx = 0;
    let endInfo = null;
    for (;;) {
      const cur = sets[setIdx].pos;
      // New text takes the style's width factor and obliquing, like AutoCAD
      // (Align/Fit replace one of them with the fitted value instead).
      const base = ed.make('text', {
        x: cur.x,
        y: cur.y,
        h: hFor(''),
        rot,
        value: '',
        style: ed.header.textStyle,
        halign,
        valign,
        widthFactor: wfFor(''),
        oblique: style?.oblique || 0,
        ...(annotPaper > 0 ? { annotative: true, paperH: annotPaper } : {}),
      });
      const entFor = (v) => ({ ...base, value: v, h: hFor(v), widthFactor: wfFor(v) });
      endInfo = null;
      const value = await ed.editText({
        anchor: cur,
        height: mode === 'align' ? 0 : h,
        rot,
        multiline: false,
        widthFactor: mode === 'fit' ? (v) => wfFor(v) : wfStyle,
        oblique: style?.oblique || 0,
        halign,
        valign,
        font: style?.font,
        color: textColorCss(ed, base),
        onEnd: (info) => {
          endInfo = info;
        },
        boxFor: (v) => layoutText(entFor(v), style).box,
        onChange: (v) => {
          if (!v) return ed.renderer.setPreview([]);
          // The editor box itself shows the typed glyphs; the canvas preview
          // only carries the frame, so nothing is drawn twice.
          ed.renderer.setPreview([textFrameEntity(ed, entFor(v))]);
        },
      });
      ed.renderer.setPreview([]);
      const ent = value ? entFor(value) : null;
      if (ent) ed.commit('Text', () => ed.drawing.add(ent));
      if (mode === 'normal' && ent) {
        // Remember the line below for Enter-repeat at the next TEXT start.
        ed._textRepeat = { pos: below(cur, ent.h), h, rot, just, style: ed.header.textStyle, paperH: annotPaper };
      }
      if (mode === 'normal' && endInfo?.type === 'click' && Number.isFinite(endInfo.x)) {
        if (ent) sets[setIdx].pos = below(cur, ent.h);
        sets.push({ pos: { x: endInfo.x, y: endInfo.y } });
        setIdx = sets.length - 1;
        continue;
      }
      if (mode === 'normal' && endInfo?.type === 'tab') {
        if (ent) sets[setIdx].pos = below(cur, ent.h);
        setIdx = (setIdx + (endInfo.dir || 1) + sets.length) % sets.length;
        continue;
      }
      if (!value) return;
      // Next line goes below, like a typewriter.
      sets[setIdx].pos = below(cur, ent.h);
    }
  },
};

export const MTEXT = {
  name: 'MTEXT',
  aliases: ['T', 'MT'],
  label: 'Multiline text',
  icon: 'mtext',
  async run(ed) {
    // Like AutoCAD: Height/Justify/Rotation/Line spacing/Style/Columns can be
    // changed at the prompts, starting at the first corner. The default height
    // is the style's fixed height, else the stored text height.
    const annotScale = () => (ed.header.annotScale > 0 ? ed.header.annotScale : 1);
    const styleHeight = () => {
      const s = ed.drawing.textStyles.get(ed.header.textStyle);
      if (s?.annotative) return (s.height > 0 ? s.height : ed.header.textHeight * annotScale()) / annotScale();
      return s?.height > 0 ? s.height : ed.header.textHeight;
    };
    let h = styleHeight();
    let heightChosen = false;
    let attach = null;
    let rot = 0;
    let lineSpacing = 1;
    let columns = null;
    const optionList = opts('Height', 'Justify', 'Rotation', { key: 'LS', label: 'Line spacing', value: 'linespacing' }, { key: 'ST', label: 'Style', value: 'style' }, { key: 'CO', label: 'Columns', value: 'columns' });
    const handleOption = async (option, base) => {
      if (option === 'height') {
        const stNow = ed.drawing.textStyles.get(ed.header.textStyle);
        if (stNow?.annotative) {
          const v = await ed.getDistance('Paper text height', { default: h * annotScale() });
          if (typeof v === 'number' && v > 0) {
            h = v / annotScale();
            heightChosen = true;
          }
        } else {
          const v = await ed.getDistance('Height', { default: h });
          if (typeof v === 'number' && v > 0) {
            h = v;
            heightChosen = true;
            ed.commit('Text height', () => ed.drawing.setHeader({ textHeight: h }));
          }
        }
      } else if (option === 'justify') {
        const j = await ed.getKeyword('Justification', ATTACH, attach);
        if (j) attach = j;
      } else if (option === 'rotation') {
        const v = await ed.getAngle('Rotation angle of text', { base: base || { x: 0, y: 0 }, default: rot, rubber: false, noReadout: true });
        if (typeof v === 'number') rot = v;
      } else if (option === 'linespacing') {
        const v = await ed.getNumber('Line spacing factor', { default: lineSpacing, min: 0.25, max: 4 });
        if (typeof v === 'number' && v > 0) lineSpacing = v;
      } else if (option === 'style') {
        const names = [...ed.drawing.textStyles.keys()];
        const s = await ed.getString(`Text style name (${names.join(', ')})`, { default: ed.header.textStyle });
        const key = s ? tableKey(ed.drawing.textStyles, s) : null;
        if (key) {
          ed.commit('Text style', () => ed.drawing.setHeader({ textStyle: key }));
          if (!heightChosen) h = styleHeight();
        } else if (s) ed.ui.log(`There is no text style named "${s}".`, 'error');
      } else if (option === 'columns') {
        const mode = await ed.getKeyword('Columns', [
          { key: 'N', label: 'No columns', value: 'none' },
          { key: 'S', label: 'Static', value: 'static' },
          { key: 'D', label: 'Dynamic', value: 'dynamic' },
        ], columns?.mode);
        if (mode === 'none') columns = null;
        else if (mode === 'static' || mode === 'dynamic') {
          const count = mode === 'static' ? Math.max(1, Math.round((await ed.getNumber('Number of columns', { default: 2, min: 1, max: 20 })) || 2)) : 0;
          const gutter = await ed.getNumber('Gutter width', { default: 2.5 * h, min: 0 });
          const colHeight = await ed.getNumber('Column height (0 = auto)', { default: 0, min: 0 });
          const colWidth = mode === 'dynamic' ? await ed.getNumber('Column width', { default: 12 * h, min: h }) : 0;
          columns = { mode, count, width: colWidth > 0 ? colWidth : 0, gutter: gutter > 0 ? gutter : 0, height: colHeight > 0 ? colHeight : 0 };
        }
      }
    };
    // AutoCAD shows the sample abc attached to the cursor from the very first
    // corner prompt on. Keep it legible on screen even at a far zoom.
    const cursorSample = (p) => {
      const sc = ed.camera?.scale || 1;
      const sh = Math.min(Math.max(h, 12 / sc), 64 / sc);
      return ed.make('text', {
        x: p.x + sh * 0.15,
        y: p.y - sh * 0.1,
        h: sh,
        rot: 0,
        value: 'abc',
        style: ed.header.textStyle,
        halign: 'left',
        valign: 'top',
        widthFactor: 1,
        oblique: 0,
      });
    };
    let a;
    for (;;) {
      const p = await ed.getPoint('First corner of the text box', { options: optionList, preview: (cur) => [cursorSample(cur)] });
      if (!p) return;
      if (p.option) {
        await handleOption(p.option, null);
        continue;
      }
      a = p;
      break;
    }
    const box = (b) => ed.make('polyline', { pts: [a.x, a.y, 0, b.x, a.y, 0, b.x, b.y, 0, a.x, b.y, 0], closed: true, width: 0, linetype: 'Continuous' });
    let b;
    for (;;) {
      b = await ed.getPoint('Opposite corner', {
        base: a,
        rubber: false,
        boxDims: true,
        options: optionList,
        // AutoCAD shows the boundary box with sample abc text and a flow
        // arrow while the opposite corner is picked — not just a line.
        preview: (p) => {
          const bx0 = Math.min(a.x, p.x),
            bx1 = Math.max(a.x, p.x),
            by0 = Math.min(a.y, p.y),
            by1 = Math.max(a.y, p.y);
          const cx = (bx0 + bx1) / 2,
            cy = (by0 + by1) / 2;
          const alen = Math.min(bx1 - bx0, by1 - by0) * 0.18;
          // Hollow downward flow arrow, drawn like AutoCAD's MTEXT box.
          const ah = alen / 2,
            aw = alen * 0.32,
            sw = alen * 0.11;
          const arrow = ed.make('polyline', {
            pts: [
              cx - sw, cy + ah, 0,
              cx + sw, cy + ah, 0,
              cx + sw, cy - ah * 0.1, 0,
              cx + aw, cy - ah * 0.1, 0,
              cx, cy - ah, 0,
              cx - aw, cy - ah * 0.1, 0,
              cx - sw, cy - ah * 0.1, 0,
            ],
            closed: true,
            width: 0,
            linetype: 'Continuous',
          });
          // Sample glyphs at the text height, but never below a legible size
          // on screen (zoomed far out they would vanish, and so would the box).
          const sampleH = Math.max(h, Math.min(12 / (ed.camera?.scale || 1), (by1 - by0) * 0.25 || h));
          const sample = ed.make('text', {
            x: bx0 + sampleH * 0.15,
            y: by1 - sampleH * 0.1,
            h: sampleH,
            rot: 0,
            value: 'abc',
            style: ed.header.textStyle,
            halign: 'left',
            valign: 'top',
            widthFactor: 1,
            oblique: 0,
          });
          return [box(p), sample, arrow];
        },
      });
      if (!b) return;
      if (b.option) {
        await handleOption(b.option, a);
        continue;
      }
      break;
    }
    const width = Math.abs(b.x - a.x);
    const x0 = Math.min(a.x, b.x),
      x1 = Math.max(a.x, b.x),
      y0 = Math.min(a.y, b.y),
      y1 = Math.max(a.y, b.y);
    // Default justification follows the first corner picked (AutoCAD); the
    // insertion point is that corner of the rectangle for the chosen attach.
    if (!attach) attach = (a.y >= b.y ? 't' : 'b') + (a.x <= b.x ? 'l' : 'r');
    const x = attach[1] === 'l' ? x0 : attach[1] === 'r' ? x1 : (x0 + x1) / 2;
    const y = attach[0] === 't' ? y1 : attach[0] === 'b' ? y0 : (y0 + y1) / 2;
    const style = ed.drawing.textStyles.get(ed.header.textStyle);
    if (columns && columns.mode === 'static' && !(columns.width > 0)) {
      const inner = width - columns.gutter * (columns.count - 1);
      columns = { ...columns, width: inner > 0 ? inner / columns.count : width / columns.count };
    }
    const base = ed.make('mtext', { x, y, h, rot, value: '', style: ed.header.textStyle, width, attach, lineSpacing, ...(columns ? { columns } : {}), ...(style?.annotative ? { annotative: true, paperH: h * annotScale() } : {}) });
    const value = await ed.editText({
      anchor: { x, y },
      height: h,
      rot,
      multiline: true,
      width,
      attach,
      lineSpacing,
      columns,
      widthFactor: style?.widthFactor > 0 ? style.widthFactor : 1,
      oblique: style?.oblique || 0,
      font: style?.font,
      color: textColorCss(ed, base),
      boxFor: (v) => layoutMText({ ...base, value: v }, style).box,
      onChange: (v) => {
        if (!v) return ed.renderer.setPreview([box(b)]);
        ed.renderer.setPreview([textFrameEntity(ed, { ...base, value: v })]);
      },
    });
    ed.renderer.setPreview([]);
    if (!value) return;
    ed.commit('Multiline text', () => ed.drawing.add({ ...base, value }));
  },
};

export const ANNOTSCALE = {
  name: 'ANNOTSCALE',
  label: 'Annotation scale',
  icon: 'text-style',
  async run(ed) {
    const cur = ed.header.annotScale > 0 ? ed.header.annotScale : 1;
    const v = await ed.getNumber('Annotation scale', { default: cur, min: 0.0001 });
    if (typeof v !== 'number' || !(v > 0) || v === cur) return;
    ed.commit('Annotation scale', () => {
      ed.drawing.setHeader({ annotScale: v });
      for (const e of ed.drawing.entities.values()) {
        if (e.annotative && e.paperH > 0) ed.drawing.update(e.id, { h: e.paperH / v });
      }
    });
    ed.ui.log(`Annotation scale: ${v}`, 'muted');
  },
};

const dimBase = (ed, fields) => ed.make('dimension', { style: ed.header.dimStyle, text: '', rot: 0, x3: 0, y3: 0, x4: 0, y4: 0, ...fields });

/** Two extension origins, either picked or taken from a line/arc/circle. */
async function dimOrigins(ed) {
  const p1 = await ed.getPoint('First extension line origin (Enter to select an object)');
  if (p1 === null) {
    const pick = await ed.getEntity('Select object to dimension', { filter: (e) => ['line', 'arc', 'polyline', 'circle'].includes(e.type) });
    if (!pick || pick.option) return null;
    const e = pick.ent;
    if (e.type === 'line') return [{ x: e.x1, y: e.y1 }, { x: e.x2, y: e.y2 }];
    if (e.type === 'arc') return [{ x: e.cx + e.r * Math.cos(e.start), y: e.cy + e.r * Math.sin(e.start) }, { x: e.cx + e.r * Math.cos(e.end), y: e.cy + e.r * Math.sin(e.end) }];
    if (e.type === 'circle') return Object.assign([{ x: e.cx - e.r, y: e.cy }, { x: e.cx + e.r, y: e.cy }], { circle: e });
    if (e.type === 'polyline') {
      // The segment under the pick.
      const p = e.pts;
      const n = p.length / 3;
      const near = closestPoint(e, pick.x, pick.y);
      let best = near?.prim?.seg ?? 0;
      if (near?.prim?.seg === undefined) {
        let bd = Infinity;
        for (let i = 0; i < (e.closed ? n : n - 1); i++) {
          const j = (i + 1) % n;
          const ax = p[i * 3],
            ay = p[i * 3 + 1],
            dx = p[j * 3] - ax,
            dy = p[j * 3 + 1] - ay;
          const l2 = dx * dx + dy * dy || 1;
          const t = Math.max(0, Math.min(1, ((pick.x - ax) * dx + (pick.y - ay) * dy) / l2));
          const d = Math.hypot(ax + dx * t - pick.x, ay + dy * t - pick.y);
          if (d < bd) {
            bd = d;
            best = i;
          }
        }
      }
      const j = (best + 1) % n;
      return [{ x: p[best * 3], y: p[best * 3 + 1] }, { x: p[j * 3], y: p[j * 3 + 1] }];
    }
    return null;
  }
  if (p1.option) return null;
  const p2 = await ed.getPoint('Second extension line origin', { base: p1 });
  if (!p2 || p2.option) return null;
  return [p1, p2];
}

/** Ask for the dimension line location with the common text options. */
async function placeDim(ed, make) {
  let text = '';
  let fixedRot = null;
  for (;;) {
    const r = await ed.getPoint('Dimension line location', {
      options: opts('Text', 'Angle', 'Horizontal', 'Vertical'),
      preview: (p) => [make(p, text, fixedRot)],
    });
    if (!r) return null;
    if (r.option === 'text') {
      const t = await ed.getString('Dimension text (<> stands for the measured value)', { default: '<>', spaces: true });
      text = t === '<>' ? '' : t;
      continue;
    }
    if (r.option === 'angle') {
      ed.ui.log('Text angle follows the dimension style.', 'muted');
      continue;
    }
    if (r.option === 'horizontal') {
      fixedRot = 0;
      continue;
    }
    if (r.option === 'vertical') {
      fixedRot = Math.PI / 2;
      continue;
    }
    return make(r, text, fixedRot);
  }
}

export const DIMLINEAR = {
  name: 'DIMLINEAR',
  aliases: ['DLI', 'DIMLIN'],
  label: 'Linear dimension',
  icon: 'dim-linear',
  async run(ed) {
    const o = await dimOrigins(ed);
    if (!o) return;
    const [a, b] = o;
    const c = o.circle;
    const make = (p, text, fixedRot) => {
      let rot = fixedRot;
      if (c) {
        // A circle's diameter along the dimension: horizontal above or below it, vertical beside it.
        if (rot === null) rot = Math.abs(p.y - c.cy) >= Math.abs(p.x - c.cx) ? 0 : Math.PI / 2;
        const ux = Math.cos(rot) * c.r,
          uy = Math.sin(rot) * c.r;
        return dimBase(ed, { dimType: 'linear', x1: c.cx - ux, y1: c.cy - uy, x2: c.cx + ux, y2: c.cy + uy, lx: p.x, ly: p.y, rot, text });
      }
      if (rot === null) {
        const inX = p.x > Math.min(a.x, b.x) && p.x < Math.max(a.x, b.x);
        const inY = p.y > Math.min(a.y, b.y) && p.y < Math.max(a.y, b.y);
        rot = inX && !inY ? 0 : inY && !inX ? Math.PI / 2 : Math.abs(b.x - a.x) >= Math.abs(b.y - a.y) ? 0 : Math.PI / 2;
      }
      return dimBase(ed, { dimType: 'linear', x1: a.x, y1: a.y, x2: b.x, y2: b.y, lx: p.x, ly: p.y, rot, text });
    };
    const d = await placeDim(ed, make);
    if (d) {
      ed.commit('Linear dimension', () => (ed.lastDim = ed.drawing.add(d)));
    }
  },
};

export const DIMALIGNED = {
  name: 'DIMALIGNED',
  aliases: ['DAL', 'DIMALI'],
  label: 'Aligned dimension',
  icon: 'dim-aligned',
  async run(ed) {
    const o = await dimOrigins(ed);
    if (!o) return;
    const [a, b] = o;
    const make = (p, text) => dimBase(ed, { dimType: 'aligned', x1: a.x, y1: a.y, x2: b.x, y2: b.y, lx: p.x, ly: p.y, rot: angleOf(a, b), text });
    const d = await placeDim(ed, make);
    if (d) {
      ed.commit('Aligned dimension', () => (ed.lastDim = ed.drawing.add(d)));
    }
  },
};

export const DIMANGULAR = {
  name: 'DIMANGULAR',
  aliases: ['DAN', 'DIMANG'],
  label: 'Angular dimension',
  icon: 'dim-angular',
  async run(ed) {
    const pick = await ed.getEntity('Select arc, circle or line (Enter to specify the vertex)', { filter: (e) => ['line', 'arc', 'circle'].includes(e.type) });
    let v, p1, p2, locate;
    if (pick === null) {
      v = await ed.getPoint('Angle vertex');
      if (!v || v.option) return;
      p1 = await ed.getPoint('First angle end point', { base: v });
      if (!p1 || p1.option) return;
      p2 = await ed.getPoint('Second angle end point', { base: v });
      if (!p2 || p2.option) return;
    } else {
      if (pick.option) return;
      const e = pick.ent;
      if (e.type === 'arc') {
        v = { x: e.cx, y: e.cy };
        p1 = { x: e.cx + e.r * Math.cos(e.start), y: e.cy + e.r * Math.sin(e.start) };
        p2 = { x: e.cx + e.r * Math.cos(e.end), y: e.cy + e.r * Math.sin(e.end) };
      } else if (e.type === 'circle') {
        v = { x: e.cx, y: e.cy };
        const c = closestPoint(e, pick.x, pick.y);
        p1 = { x: c.x, y: c.y };
        const q = await ed.getPoint('Second angle end point', { base: v });
        if (!q || q.option) return;
        p2 = q;
      } else {
        let second;
        for (;;) {
          second = await ed.getEntity('Select second line', { filter: (x) => x.type === 'line' });
          if (!second || second.option) return;
          if (second.id !== pick.id) break;
          ed.ui.log('That line is already picked. Select a different line.', 'error');
        }
        const f = second.ent;
        const ip = intersectPrims(toPrims(e)[0], toPrims(f)[0], { extA: true, extB: true });
        if (!ip || !ip.length) {
          ed.ui.log('The lines are parallel.', 'error');
          return;
        }
        v = ip[0];
        // Each line gives a ray on both sides of the vertex: its endpoint
        // there, or else its far endpoint mirrored through the vertex.
        const rays = (ln) => {
          const a = { x: ln.x1, y: ln.y1 },
            b = { x: ln.x2, y: ln.y2 };
          const da = Math.hypot(a.x - v.x, a.y - v.y),
            db = Math.hypot(b.x - v.x, b.y - v.y);
          const [far, near, dn] = da >= db ? [a, b, db] : [b, a, da];
          const opposite = (near.x - v.x) * (far.x - v.x) + (near.y - v.y) * (far.y - v.y) < 0;
          const mirrored = { x: 2 * v.x - far.x, y: 2 * v.y - far.y };
          const back = opposite && dn > 1e-9 * da ? near : mirrored;
          return [far, back];
        };
        const r1 = rays(e),
          r2 = rays(f);
        // Like AutoCAD, the location picks which of the four angles (all
        // under 180 degrees) between the lines is dimensioned.
        locate = (p) => {
          const ux = r1[0].x - v.x,
            uy = r1[0].y - v.y,
            wx = r2[0].x - v.x,
            wy = r2[0].y - v.y;
          const px = p.x - v.x,
            py = p.y - v.y;
          const det = ux * wy - uy * wx;
          p1 = (px * wy - py * wx) / det >= 0 ? r1[0] : r1[1];
          p2 = (ux * py - uy * px) / det >= 0 ? r2[0] : r2[1];
        };
      }
    }
    const make = (p, text) => {
      locate?.(p);
      const pts = { x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y, x3: v.x, y3: v.y, lx: p.x, ly: p.y };
      return dimBase(ed, { dimType: 'angular', ...pts, text });
    };
    const d = await placeDim(ed, make);
    if (d) ed.commit('Angular dimension', () => (ed.lastDim = ed.drawing.add(d)));
  },
};

async function radial(ed, type) {
  const pick = await ed.getEntity('Select arc or circle', { filter: (e) => e.type === 'arc' || e.type === 'circle' || (e.type === 'polyline' && e.pts.some((v, i) => i % 3 === 2 && v)) });
  if (!pick || pick.option) return;
  const e = pick.ent;
  let cx = e.cx,
    cy = e.cy,
    r = e.r;
  if (e.type === 'polyline') {
    // The arc segment under the pick.
    const arc = closestPoint(e, pick.x, pick.y)?.prim;
    if (arc?.t !== 'arc') {
      ed.ui.log('Select an arc segment of the polyline.', 'error');
      return;
    }
    ({ cx, cy, r } = arc);
  }
  const make = (p, text) => {
    const a = Math.atan2(p.y - cy, p.x - cx);
    return dimBase(ed, { dimType: type, x1: cx, y1: cy, x2: cx + r * Math.cos(a), y2: cy + r * Math.sin(a), lx: p.x, ly: p.y, text });
  };
  const d = await placeDim(ed, make);
  if (d) ed.commit(type === 'radius' ? 'Radius dimension' : 'Diameter dimension', () => ed.drawing.add(d));
}

export const DIMRADIUS = { name: 'DIMRADIUS', aliases: ['DRA', 'DIMRAD'], label: 'Radius dimension', icon: 'dim-radius', run: (ed) => radial(ed, 'radius') };
export const DIMDIAMETER = { name: 'DIMDIAMETER', aliases: ['DDI', 'DIMDIA'], label: 'Diameter dimension', icon: 'dim-diameter', run: (ed) => radial(ed, 'diameter') };

export const DIMORDINATE = {
  name: 'DIMORDINATE',
  aliases: ['DOR', 'DIMORD'],
  label: 'Ordinate dimension',
  icon: 'dim-ordinate',
  async run(ed) {
    const f = await ed.getPoint('Feature location');
    if (!f || f.option) return;
    const make = (p, text, fixed) => {
      const axis = fixed === 0 ? 'y' : fixed === Math.PI / 2 ? 'x' : Math.abs(p.x - f.x) > Math.abs(p.y - f.y) ? 'y' : 'x';
      return dimBase(ed, { dimType: 'ordinate', x1: f.x, y1: f.y, x2: p.x, y2: p.y, lx: p.x, ly: p.y, ordAxis: axis, text });
    };
    const d = await placeDim(ed, make);
    if (d) ed.commit('Ordinate dimension', () => ed.drawing.add(d));
  },
};

async function chainDims(ed, baseline) {
  let last = ed.lastDim && ed.drawing.get(ed.lastDim.id);
  if (!last || (last.dimType !== 'linear' && last.dimType !== 'aligned')) {
    const pick = await ed.getEntity('Select a linear or aligned dimension', { filter: (e) => e.type === 'dimension' && (e.dimType === 'linear' || e.dimType === 'aligned') });
    if (!pick || pick.option) return;
    last = pick.ent;
  }
  const ds = ed.drawing.dimStyles.get(last.style) ?? ed.drawing.dimStyles.get('Standard');
  const step = (ds?.textHeight ?? 2.5) * (ds?.scale ?? 1) * 3;
  const first = { x: last.x1, y: last.y1 };
  let prev = { x: last.x2, y: last.y2 };
  let line = { x: last.lx, y: last.ly };
  for (;;) {
    const ux = last.dimType === 'linear' ? -Math.sin(last.rot) : -(last.y2 - last.y1);
    const uy = last.dimType === 'linear' ? Math.cos(last.rot) : last.x2 - last.x1;
    const ul = Math.hypot(ux, uy) || 1;
    const make = (p) => {
      const o = baseline ? first : prev;
      let lx = line.x,
        ly = line.y;
      if (baseline) {
        // Each baseline dimension steps away from the previous one.
        const side = (line.x - o.x) * ux + (line.y - o.y) * uy >= 0 ? 1 : -1;
        lx += (ux / ul) * step * side;
        ly += (uy / ul) * step * side;
      }
      return dimBase(ed, { dimType: last.dimType, x1: o.x, y1: o.y, x2: p.x, y2: p.y, lx, ly, rot: last.dimType === 'linear' ? last.rot : angleOf(o, p), style: last.style });
    };
    const p = await ed.getPoint('Second extension line origin (Enter to finish)', { preview: (c) => [make(c)] });
    if (!p || p.option) return;
    const d = make(p);
    ed.commit(baseline ? 'Baseline dimension' : 'Continued dimension', () => (ed.lastDim = ed.drawing.add(d)));
    prev = p;
    line = { x: d.lx, y: d.ly };
    last = d;
  }
}

export const DIMCONTINUE = { name: 'DIMCONTINUE', aliases: ['DCO', 'DIMCONT'], label: 'Continue dimension', icon: 'dim-continue', run: (ed) => chainDims(ed, false) };
export const DIMBASELINE = { name: 'DIMBASELINE', aliases: ['DBA', 'DIMBASE'], label: 'Baseline dimension', icon: 'dim-baseline', run: (ed) => chainDims(ed, true) };

export const DIM = {
  name: 'DIM',
  label: 'Dimension',
  icon: 'dim-quick',
  async run(ed) {
    const kind = await ed.getKeyword(
      'Dimension type',
      [
        { key: 'L', label: 'Linear', value: 'DIMLINEAR' },
        { key: 'AL', label: 'Aligned', value: 'DIMALIGNED' },
        { key: 'AN', label: 'Angular', value: 'DIMANGULAR' },
        { key: 'R', label: 'Radius', value: 'DIMRADIUS' },
        { key: 'D', label: 'Diameter', value: 'DIMDIAMETER' },
        { key: 'O', label: 'Ordinate', value: 'DIMORDINATE' },
      ],
      'DIMLINEAR',
    );
    if (kind) await ed.find(kind).run(ed);
  },
};

export const LEADER = {
  name: 'LEADER',
  aliases: ['LE', 'MLEADER', 'MLD'],
  label: 'Leader',
  icon: 'leader',
  async run(ed) {
    const a = await ed.getPoint('Arrowhead location');
    if (!a || a.option) return;
    const pts = [a.x, a.y];
    const mk = (extra) => ed.make('leader', { pts: extra ? pts.concat([extra.x, extra.y]) : pts.slice(), text: '', h: ed.header.textHeight, style: ed.header.dimStyle });
    for (;;) {
      const last = { x: pts.at(-2), y: pts.at(-1) };
      const p = await ed.getPoint(pts.length < 4 ? 'Leader landing location' : 'Next point (Enter to add text)', { base: last, preview: (c) => [mk(c)] });
      if (!p) break;
      if (p.option) return;
      pts.push(p.x, p.y);
      if (pts.length >= 6) break;
    }
    if (pts.length < 4) return;
    const base = mk(null);
    const end = { x: pts.at(-2), y: pts.at(-1) };
    const boxOf = (v) => (v ? leaderTextLayout(ed, { ...base, text: v })?.box : null);
    const text = await ed.editText({
      anchor: end,
      height: base.h,
      rot: 0,
      multiline: false,
      widthFactor: 1,
      oblique: 0,
      halign: end.x >= (pts.at(-4) ?? end.x) ? 'left' : 'right',
      valign: 'middle',
      color: textColorCss(ed, base),
      boxFor: boxOf,
      onChange: (v) => {
        // The leader line without its text glyphs (the editor box shows those),
        // plus the frame around the text being typed.
        const lay = leaderTextLayout(ed, { ...base, text: v });
        ed.renderer.setPreview(lay ? [{ ...base, text: '' }, boxFrameEntity(ed, lay.box)] : [{ ...base, text: '' }]);
      },
    });
    ed.renderer.setPreview([]);
    ed.commit('Leader', () => ed.drawing.add({ ...base, text: text || '' }));
  },
};

// Hatching ------------------------------------------------------------------

/**
 * Curves (polylines in world space) of visible geometry in rect, for boundary
 * detection. Block references contribute their objects; construction lines
 * and rays are cut to a segment that spans the rectangle. Each curve carries
 * the id of the object it came from.
 */
function curvesNear(ed, rect) {
  const out = [];
  const d = ed.drawing;
  const tol = 0.5 / ed.camera.scale;
  const cx = (rect[0] + rect[2]) / 2,
    cy = (rect[1] + rect[3]) / 2;
  const reach = Math.hypot(rect[2] - rect[0], rect[3] - rect[1]);
  const blocks = new Set();
  let top = null;
  const add = (e, depth) => {
    switch (e.type) {
      case 'hatch':
      case 'text':
      case 'mtext':
      case 'dimension':
      case 'point':
        return;
      case 'line':
        out.push({ pts: [e.x1, e.y1, e.x2, e.y2], closed: false, id: top });
        return;
      case 'xline':
      case 'ray': {
        const l = Math.hypot(e.dx, e.dy);
        if (!(l > 0)) return;
        const ux = e.dx / l,
          uy = e.dy / l;
        const far = Math.hypot(e.x - cx, e.y - cy) + reach;
        const t0 = e.type === 'ray' ? 0 : -far;
        const pts = [e.x + ux * t0, e.y + uy * t0, e.x + ux * far, e.y + uy * far];
        out.push({ pts, closed: false, id: top });
        return;
      }
      case 'insert': {
        const b = d.blocks.get(e.name);
        if (!b || depth >= 8 || blocks.has(e.name)) return;
        const m = insertMatrix(e, b);
        blocks.add(e.name);
        for (const sub of b.entities) {
          if (sub.layer !== '0' && !d.layerVisible(sub.layer)) continue;
          add(transformEntity(sub, m), depth + 1);
        }
        blocks.delete(e.name);
        return;
      }
      default:
        try {
          const curved = e.type !== 'leader' && (e.type !== 'polyline' || e.pts.some((v, i) => i % 3 === 2 && v));
          for (const p of tessellate(e, tol)) out.push(curved ? { ...p, id: top, src: e } : { ...p, id: top });
        } catch {
          /* skip */
        }
    }
  };
  for (const id of ed.doc.index.search(rect[0], rect[1], rect[2], rect[3])) {
    const e = d.get(id);
    top = id;
    if (e && d.layerVisible(e.layer)) add(e, 0);
  }
  weldEndsOnCurves(out);
  return out;
}

/**
 * Curves are flattened to chords, which run inside the true curve, so an
 * object that ends exactly on a curve from its outer side stops short of the
 * chord and would leave the boundary open. Each such end is added to the
 * curve's chords as a vertex. Ends that only come near a curve are left
 * alone: real gaps stay open.
 */
function weldEndsOnCurves(curves) {
  const items = [];
  for (const c of curves) {
    if (!c.src) continue;
    const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity, c };
    const p = c.pts;
    for (let i = 0; i + 1 < p.length; i += 2) {
      if (p[i] < b.minX) b.minX = p[i];
      if (p[i] > b.maxX) b.maxX = p[i];
      if (p[i + 1] < b.minY) b.minY = p[i + 1];
      if (p[i + 1] > b.maxY) b.maxY = p[i + 1];
    }
    // The curve bulges out of its chords by at most the largest chord's sagitta.
    const pad = Math.max(b.maxX - b.minX, b.maxY - b.minY) * 0.25;
    b.minX -= pad;
    b.minY -= pad;
    b.maxX += pad;
    b.maxY += pad;
    items.push(b);
  }
  if (!items.length) return;
  const tree = new RBush();
  tree.load(items);
  const adds = new Map();
  const probe = { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  const end = (own, x, y) => {
    probe.minX = probe.maxX = x;
    probe.minY = probe.maxY = y;
    const eps = 1e-9 * Math.max(1, Math.abs(x), Math.abs(y));
    for (const it of tree.search(probe)) {
      const c = it.c;
      if (c === own) continue;
      let q = null;
      try {
        q = closestPoint(c.src, x, y);
      } catch {
        /* skip */
      }
      if (!q || Math.hypot(q.x - x, q.y - y) > eps) continue;
      // Nearest chord, and where along it the end falls.
      const p = c.pts;
      const n = p.length >> 1;
      let best = Infinity,
        at = -1,
        bt = 0;
      for (let i = 0, m = c.closed ? n : n - 1; i < m; i++) {
        const j = (i + 1) % n;
        const ax = p[i * 2],
          ay = p[i * 2 + 1];
        const ex = p[j * 2] - ax,
          ey = p[j * 2 + 1] - ay;
        const l2 = ex * ex + ey * ey;
        let u = l2 > 0 ? ((x - ax) * ex + (y - ay) * ey) / l2 : 0;
        u = u < 0 ? 0 : u > 1 ? 1 : u;
        const d2 = (ax + u * ex - x) ** 2 + (ay + u * ey - y) ** 2;
        if (d2 < best) {
          best = d2;
          at = i;
          bt = u;
        }
      }
      if (at < 0 || !(best > eps * eps)) continue;
      let list = adds.get(c);
      if (!list) adds.set(c, (list = []));
      list.push({ at, t: bt, x, y });
    }
  };
  for (const c of curves) {
    const p = c.pts;
    if (c.closed || p.length < 4) continue;
    end(c, p[0], p[1]);
    end(c, p[p.length - 2], p[p.length - 1]);
  }
  for (const [c, list] of adds) {
    list.sort((a, b) => b.at - a.at || b.t - a.t);
    const pts = c.pts.slice();
    for (const a of list) pts.splice(a.at * 2 + 2, 0, a.x, a.y);
    c.pts = pts;
  }
}

/** Ids of the objects that the edges of picked loops (straight edges) lie on. */
function boundaryIds(ed, loops) {
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (const l of loops) {
    for (let i = 0; i < l.length; i += 3) {
      x0 = Math.min(x0, l[i]);
      y0 = Math.min(y0, l[i + 1]);
      x1 = Math.max(x1, l[i]);
      y1 = Math.max(y1, l[i + 1]);
    }
  }
  const tol = 2 / ed.camera.scale;
  const curves = curvesNear(ed, [x0 - tol, y0 - tol, x1 + tol, y1 + tol]).map((c) => {
    let bx0 = Infinity,
      by0 = Infinity,
      bx1 = -Infinity,
      by1 = -Infinity;
    for (let i = 0; i < c.pts.length; i += 2) {
      bx0 = Math.min(bx0, c.pts[i]);
      by0 = Math.min(by0, c.pts[i + 1]);
      bx1 = Math.max(bx1, c.pts[i]);
      by1 = Math.max(by1, c.pts[i + 1]);
    }
    return { ...c, box: [bx0 - tol, by0 - tol, bx1 + tol, by1 + tol] };
  });
  const ids = new Set();
  const onCurve = (c, x, y) => {
    const p = c.pts,
      n = p.length >> 1;
    const m = c.closed ? n : n - 1;
    for (let i = 0; i < m; i++) {
      const j = (i + 1) % n;
      const ax = p[i * 2],
        ay = p[i * 2 + 1],
        dx = p[j * 2] - ax,
        dy = p[j * 2 + 1] - ay;
      const l2 = dx * dx + dy * dy;
      const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2)) : 0;
      if (Math.hypot(ax + dx * t - x, ay + dy * t - y) <= tol) return true;
    }
    return false;
  };
  for (const l of loops) {
    const n = l.length / 3;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const x = (l[i * 3] + l[j * 3]) / 2,
        y = (l[i * 3 + 1] + l[j * 3 + 1]) / 2;
      for (const c of curves) {
        if (c.id == null || ids.has(c.id)) continue;
        const b = c.box;
        if (x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3] && onCurve(c, x, y)) ids.add(c.id);
      }
    }
  }
  return ids;
}

/**
 * Put a new hatch behind its boundary objects, as AutoCAD does by default
 * (HPDRAWORDER). Fills already go beneath lines within a draw-order band, so
 * this only moves it when the boundary lies in an earlier band than the end
 * of the drawing, where the hatch would otherwise cover it.
 */
function placeBehindBoundary(ed, id, loops, selected) {
  const d = ed.drawing;
  const bands = drawBands(d.entities.values());
  if (!bands.band) return;
  const ids = boundaryIds(ed, loops);
  for (const k of selected) ids.add(k);
  const mine = bands.of.get(id) ?? 0;
  for (const k of d.entities.keys()) {
    if (!ids.has(k)) continue;
    if ((bands.of.get(k) ?? 0) < mine) d.moveBefore([id], k);
    return;
  }
}

/** True when (x, y) lies in the area of the picked loops (even-odd). */
function insideLoops(loops, x, y) {
  let n = 0;
  for (const r of loopsToRings(loops)) if (pointInRing(x, y, r) === 1) n++;
  return n % 2 === 1;
}

/** True when two straight-edged loops have the same vertices, in any order and direction. */
function sameLoop(a, b, tol) {
  if (a.length !== b.length) return false;
  const pts = (l) => {
    const out = [];
    for (let i = 0; i < l.length; i += 3) {
      if (l[i + 2]) return null;
      out.push([l[i], l[i + 1]]);
    }
    return out.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  };
  const pa = pts(a),
    pb = pts(b);
  if (!pa || !pb) return false;
  return pa.every((p, i) => Math.abs(p[0] - pb[i][0]) <= tol && Math.abs(p[1] - pb[i][1]) <= tol);
}

export const HATCH = {
  name: 'HATCH',
  aliases: ['H', 'BH', 'BHATCH'],
  label: 'Hatch',
  icon: 'hatch',
  async run(ed) {
    const st = (ed.hatchSettings ??= { pattern: 'SOLID', scale: 1, angle: 0 });
    const preview = () => ed.renderer.setPreview(pendingPreview());
    const showPanel = () => ed.ui.showHatchPanel?.(st, preview);
    showPanel();
    let loops = [];
    // Loops before each pick, so Undo takes back a whole pick with its islands.
    const history = [];
    const pendingPreview = () => (loops.length ? [ed.make('hatch', { loops, pattern: st.pattern, scale: st.scale, angle: st.angle })] : []);
    let mode = 'pick';
    // Boundary objects chosen with Select objects.
    const selected = new Set();
    try {
      for (;;) {
        if (mode === 'pick') {
          const p = await ed.getPoint(loops.length ? 'Pick another internal point (Enter to finish)' : 'Pick an internal point', {
            options: [...opts('Select objects', 'Undo'), { key: 'T', label: 'Settings', value: 'settings' }],
            noSnap: true,
            rubber: false,
          });
          if (p === null) break;
          if (p.option === 'select objects') {
            mode = 'select';
            continue;
          }
          if (p.option === 'undo') {
            if (history.length) loops = history.pop();
            ed.renderer.setPreview(pendingPreview());
            continue;
          }
          if (p.option === 'settings') {
            await hatchSettingsPrompt(ed, st);
            showPanel();
            ed.renderer.setPreview(pendingPreview());
            continue;
          }
          if (insideLoops(loops, p.x, p.y)) {
            ed.ui.log('That area is already in the hatch.', 'muted');
            continue;
          }
          const v = ed.camera.bounds();
          const curves = curvesNear(ed, v);
          const res = findBoundary(p.x, p.y, curves, { gapTol: 0 });
          if (!res) {
            ed.ui.log('No closed boundary was found around that point. Zoom out so the whole boundary is visible, or select objects instead.', 'error');
            continue;
          }
          history.push(loops);
          loops = loops.slice();
          // A boundary shared whole with an earlier pick (an island picked
          // inside, or the area around one) merges the two areas.
          const tol = 1e-9 * Math.max(1, Math.abs(p.x), Math.abs(p.y), v[2] - v[0], v[3] - v[1]);
          for (const l of toHatchLoops(res)) {
            const k = loops.findIndex((m) => sameLoop(m, l, tol));
            if (k >= 0) loops.splice(k, 1);
            else loops.push(l);
          }
          ed.renderer.setPreview(pendingPreview());
        } else {
          const ids = await ed.getSelection('Select closed objects', { fresh: true });
          ed.clearSelection();
          for (const id of ids) {
            const l = loopFromEntity(ed.drawing.get(id));
            if (l) {
              loops.push(l);
              selected.add(id);
            }
          }
          if (!loops.length) {
            ed.ui.log('Select closed polylines, circles, ellipses or splines.', 'error');
            mode = 'pick';
            continue;
          }
          break;
        }
      }
      if (!loops.length) return;
      ed.commit('Hatch', () => {
        const { pattern, scale, angle } = st;
        const h = ed.drawing.add(ed.make('hatch', { loops, pattern, scale, angle }));
        placeBehindBoundary(ed, h.id, loops, selected);
      });
    } finally {
      ed.ui.showHatchPanel?.(null);
    }
  },
};

async function hatchSettingsPrompt(ed, st) {
  const name = await ed.getString('Pattern name', { default: st.pattern });
  const pat = name ? getPattern(name) : null;
  if (pat) st.pattern = pat.name;
  else if (name) {
    const list = patternNames().join(', ');
    ed.ui.log(`There is no hatch pattern named "${name}". Patterns: ${list}.`, 'error');
  }
  const s = await ed.getNumber('Pattern scale', { default: st.scale });
  if (Number.isFinite(s) && s > 0) st.scale = s;
  const a = await ed.getAngle('Pattern angle', { default: st.angle });
  if (typeof a === 'number') st.angle = a;
}
