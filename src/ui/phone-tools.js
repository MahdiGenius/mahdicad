/**
 * Phone tool rail. The touch shell gives a phone AutoCAD's ribbon tabs (Home,
 * Insert, Annotate, View, Output) on its tool bar, and opens each tab's ribbon
 * panels as a sheet sized for a finger. Panel names, tool names and where a
 * tool lives on the ribbon stay the same as on a computer, so the phone teaches
 * the AutoCAD map while it is used for drawing.
 */
import { RIBBON } from './ribbon-def.js';

/** Media query for the phone touch shell (upright, or sideways with no room for the desktop chrome). */
export const PHONE_MEDIA = '(max-width: 599px), (orientation: landscape) and (max-height: 560px) and (pointer: coarse)';

/** Ribbon tabs on the rail, in AutoCAD's order, with the icon for the rail button. */
const RAIL = [
  { id: 'home', icon: 'home' },
  { id: 'insert', icon: 'block-insert' },
  { id: 'annotate', icon: 'dim-linear' },
  { id: 'view', icon: 'eye' },
  { id: 'output', icon: 'printer' },
];

/** Rail buttons: [{ id, label, icon }]. Labels come from the ribbon, AutoCAD's own tab names. */
export const PHONE_TABS = RAIL.map(({ id, icon: iconName }) => {
  const tab = RIBBON.find((t) => t.id === id);
  return { id, label: tab?.label || id, icon: iconName };
});

const THEMES = [
  { value: 'system', label: 'System', icon: 'monitor' },
  { value: 'light', label: 'Light', icon: 'sun' },
  { value: 'dark', label: 'Dark', icon: 'moon' },
];

/** The rail tab with this id, or null. */
export function phoneTab(id) {
  return PHONE_TABS.find((t) => t.id === id) || null;
}

/** True when the phone touch shell is active (upright, or on its side with no room for the desktop chrome). */
export function isPhoneLayout() {
  return typeof window !== 'undefined' && !!window.matchMedia?.(PHONE_MEDIA).matches;
}

/**
 * Where a tool lives on the AutoCAD ribbon, as written to the command history:
 * "Circle: 2-Point — Home ▸ Draw ▸ Circle ▸ 2-Point". A split tool that runs
 * its first option just names the tile once.
 */
export function phoneTrace(tabLabel, panelTitle, tileLabel, variantLabel) {
  const variant = variantLabel && variantLabel !== tileLabel ? variantLabel : null;
  const leaf = variant ? `${tileLabel}: ${variant}` : tileLabel;
  return `${leaf} — ${tabLabel} ▸ ${panelTitle} ▸ ${tileLabel}${variant ? ` ▸ ${variant}` : ''}`;
}

/** A ribbon item as a sheet tile; split buttons keep their variants for the options view. */
function commandTile(app, item) {
  const def = app.commands.get(item.cmd);
  if (!def) return null;
  const first = item.variants?.[0];
  const cmd = first?.cmd || item.cmd;
  const args = first ? first.args : item.args;
  const label = item.label || def.label || cmd;
  const iconName = item.icon || first?.icon || def.icon;
  let variants = null;
  if (item.variants?.length > 1) {
    variants = item.variants.map((v) => {
      const vcmd = v.cmd || item.cmd;
      const vdef = app.commands.get(vcmd);
      return { cmd: vcmd, args: v.args, label: v.label || vdef?.label || vcmd, icon: v.icon || vdef?.icon || iconName };
    });
  }
  return { kind: 'cmd', cmd, args, label, icon: iconName, variants };
}

/** The tiles of one ribbon panel, in the order its buttons appear on the ribbon. */
function panelTiles(app, panel) {
  const tiles = [];
  for (const it of panel.items || []) {
    // Property dropdowns (layer, color, linetype ...) belong to the palettes, not to a sheet of tools.
    if (it.type === 'combo') continue;
    if (it.type === 'theme') {
      for (const t of THEMES) tiles.push({ kind: 'theme', value: t.value, label: t.label, icon: t.icon, checked: app.themePref === t.value });
      continue;
    }
    if (it.type === 'toggle') {
      tiles.push({ kind: 'toggle', setting: it.setting, label: it.label, icon: it.icon, on: !!app.settings?.[it.setting] });
      continue;
    }
    if (it.type === 'row') {
      for (const x of it.items) {
        const t = commandTile(app, x);
        if (t) tiles.push(t);
      }
      continue;
    }
    const t = commandTile(app, it);
    if (t) tiles.push(t);
  }
  // Commands that only sit in a panel's overflow menu on the ribbon are tiles here too: a phone sheet has no overflow arrow.
  for (const m of panel.more || []) {
    const t = commandTile(app, typeof m === 'string' ? { cmd: m } : m);
    if (t) tiles.push(t);
  }
  // The same command twice in one panel adds nothing on a touch screen.
  const seen = new Set();
  return tiles.filter((t) => {
    const key = `${t.kind}:${t.cmd ?? ''}:${JSON.stringify(t.args ?? null)}:${t.setting ?? ''}:${t.value ?? ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * The sheet for a rail tab: AutoCAD's panel titles and tools for that tab.
 * Returns { id, label, sections: [{ title, tiles }] }, or null for an unknown tab.
 * Tiles are command ({ kind: 'cmd', cmd, args, label, icon, variants? }), setting
 * toggle ({ kind: 'toggle', setting, label, icon, on }) or theme choice
 * ({ kind: 'theme', value, label, icon, checked }).
 */
export function buildPhoneSheet(app, tabId) {
  const tab = RIBBON.find((t) => t.id === tabId);
  if (!tab) return null;
  const sections = [];
  for (const panel of tab.panels || []) {
    const tiles = panelTiles(app, panel);
    if (tiles.length) sections.push({ title: panel.title, tiles });
  }
  return { id: tab.id, label: tab.label, sections };
}
