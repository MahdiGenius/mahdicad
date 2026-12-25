/**
 * Phone and tablet tool rail. The touch shell gives phones and tablets
 * AutoCAD's ribbon tabs (Home, Insert, Annotate, View, Output) on its tool bar,
 * and opens each tab's ribbon panels as a sheet sized for a finger. Panel
 * names, tool names and where a tool lives on the ribbon stay the same as on a
 * computer, so the phone teaches the AutoCAD map while it is used for drawing.
 *
 * Modify also sits on the rail as a shortcut to Home's Modify panel: in AutoCAD
 * it is a panel inside Home, not a tab of its own, so its tools still trace
 * their real ribbon path ("Trim — Home ▸ Modify ▸ Trim") and search finds them once.
 */
import { RIBBON } from './ribbon-def.js';

/**
 * Media query for the touch shell: phones (upright or sideways), touch-first
 * tablets up to 1600 px wide (an iPad Pro 12.9" is 1366 px, a Galaxy Tab Ultra
 * 14.6" is 1480 px, a Surface Pro 1440 px) and any narrow window. Tablets can
 * switch to the classic AutoCAD chrome in Settings or the application menu.
 */
export const PHONE_MEDIA = '(max-width: 599px), (pointer: coarse) and (max-width: 1600px)';

/** Rail buttons in AutoCAD's order, with the icon for the rail button. `panel` marks a shortcut to one panel of another ribbon tab. */
const RAIL = [
  { id: 'home', icon: 'home' },
  { id: 'modify', icon: 'move', ribbonTab: 'home', panel: 'Modify' },
  { id: 'insert', icon: 'block-insert' },
  { id: 'annotate', icon: 'dim-linear' },
  { id: 'view', icon: 'eye' },
  { id: 'output', icon: 'printer' },
];

/**
 * Rail buttons: [{ id, label, icon, ribbonTab?, panel? }]. Labels come from the
 * ribbon, AutoCAD's own tab names (Modify takes its panel's name).
 */
export const PHONE_TABS = RAIL.map((entry) => {
  if (entry.panel) return { ...entry, label: entry.panel };
  const tab = RIBBON.find((t) => t.id === entry.id);
  return { id: entry.id, label: tab?.label || entry.id, icon: entry.icon };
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

/** True when the touch shell is active (a phone, a tablet or a narrow window). */
export function isPhoneLayout() {
  return typeof window !== 'undefined' && !!window.matchMedia?.(PHONE_MEDIA).matches;
}

/**
 * Which ends of the tool sheet's tab strip are hiding tabs: on a narrow phone
 * the last tab (Output) waits off-screen. Drives the edge fades and the arrow
 * hint that says the strip scrolls. Takes { scrollLeft, scrollWidth, clientWidth,
 * padLeft, padRight } (any element with those numbers, plus its inline paddings):
 * scrollWidth counts the padding, and a tab scrolled flush against an edge must
 * not claim that tabs hide under the padding.
 */
export function tabOverflow({ scrollLeft = 0, scrollWidth = 0, clientWidth = 0, padLeft = 0, padRight = 0 } = {}) {
  const padL = Number.isFinite(padLeft) && padLeft > 0 ? padLeft : 0;
  const padR = Number.isFinite(padRight) && padRight > 0 ? padRight : 0;
  const rightEdge = scrollWidth - padR;
  return {
    canLeft: scrollLeft > padL + 1,
    canRight: scrollLeft < rightEdge - clientWidth - 1,
  };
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
 * Returns { id, label, ribbonLabel, sections: [{ title, tiles }] }, or null for
 * an unknown tab. `label` is the rail button (Modify for its shortcut); `ribbonLabel`
 * is the AutoCAD tab the tools really live on (Home), used for traces and option paths.
 * Tiles are command ({ kind: 'cmd', cmd, args, label, icon, variants? }), setting
 * toggle ({ kind: 'toggle', setting, label, icon, on }) or theme choice
 * ({ kind: 'theme', value, label, icon, checked }).
 */
export function buildPhoneSheet(app, tabId) {
  const rail = PHONE_TABS.find((t) => t.id === tabId);
  const tab = RIBBON.find((t) => t.id === (rail?.ribbonTab || tabId));
  if (!tab) return null;
  let panels = tab.panels || [];
  if (rail?.panel) {
    const wanted = rail.panel;
    panels = panels.filter((p) => p.title === wanted);
    if (!panels.length) return null;
  }
  const sections = [];
  for (const panel of panels) {
    const tiles = panelTiles(app, panel);
    if (tiles.length) sections.push({ title: panel.title, tiles });
  }
  return { id: rail?.id || tab.id, label: rail?.label || tab.label, ribbonLabel: tab.label, sections };
}

// Recent tools and the last opened tab, kept on the device ----------------------------------

const RECENT_KEY = 'cad.phone.recent';
const TAB_KEY = 'cad.phone.tab';
export const MAX_RECENT_TOOLS = 8;

function cleanRecent(r) {
  if (!r || typeof r !== 'object' || typeof r.cmd !== 'string' || typeof r.trace !== 'string') return null;
  return {
    cmd: r.cmd,
    args: r.args,
    label: typeof r.label === 'string' && r.label ? r.label : r.cmd,
    icon: typeof r.icon === 'string' && r.icon ? r.icon : 'tool',
    trace: r.trace,
    tab: typeof r.tab === 'string' ? r.tab : null,
  };
}

/** Recently picked phone tools, newest first. Damaged or other-version records are ignored. */
export function loadRecentTools() {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_KEY) || 'null');
    if (!Array.isArray(raw)) return [];
    return raw.map(cleanRecent).filter(Boolean).slice(0, MAX_RECENT_TOOLS);
  } catch {
    return [];
  }
}

/** The recent list with `tool` first; the same command and arguments keeps one entry. */
export function withRecentTool(list, tool) {
  const entry = cleanRecent(tool);
  if (!entry) return Array.isArray(list) ? list : [];
  const key = (r) => `${r.cmd}:${JSON.stringify(r.args ?? null)}`;
  const k = key(entry);
  return [entry, ...(Array.isArray(list) ? list : []).filter((r) => key(r) !== k)].slice(0, MAX_RECENT_TOOLS);
}

/** Put a picked tool at the front of the stored recent list and return the new list. */
export function rememberRecentTool(tool) {
  const list = withRecentTool(loadRecentTools(), tool);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list));
  } catch {
    /* storage unavailable: recents last for this sheet only */
  }
  return list;
}

/** The rail tab last opened on this device, or null. */
export function loadPhoneTab() {
  try {
    const id = localStorage.getItem(TAB_KEY);
    return phoneTab(id)?.id ?? null;
  } catch {
    return null;
  }
}

export function savePhoneTab(id) {
  if (!phoneTab(id)) return;
  try {
    localStorage.setItem(TAB_KEY, id);
  } catch {
    /* ignore */
  }
}

// Sheet search ------------------------------------------------------------------------------

/** Names and aliases each command is known by in the registry. */
function commandAliases(commands) {
  const byDef = new Map();
  if (!commands?.entries) return byDef;
  for (const [key, def] of commands) {
    if (!def) continue;
    if (!byDef.has(def)) byDef.set(def, []);
    byDef.get(def).push(key);
  }
  return byDef;
}

function commandWords(app, aliases, name) {
  const def = app.commands?.get?.(name);
  return [name, def?.name, def?.label, ...(aliases.get(def) || [])].filter((s) => typeof s === 'string' && s);
}

/**
 * Every tool on the phone sheets, in rail order, each with its tab, panel and a
 * lowercase haystack (tool name, command name and aliases, options, tab, panel).
 */
export function phoneCatalog(app) {
  const aliases = commandAliases(app.commands);
  const items = [];
  for (const t of PHONE_TABS) {
    // Shortcut tabs (Modify) repeat a panel of another tab; its tools are listed once, under their ribbon tab.
    if (t.ribbonTab) continue;
    const sheet = buildPhoneSheet(app, t.id);
    if (!sheet) continue;
    for (const section of sheet.sections) {
      for (const tile of section.tiles) {
        const words = [sheet.label, section.title, tile.label, tile.setting, tile.value];
        if (tile.cmd) words.push(...commandWords(app, aliases, tile.cmd));
        for (const v of tile.variants || []) {
          words.push(v.label);
          if (v.cmd) words.push(...commandWords(app, aliases, v.cmd));
        }
        const haystack = words.filter(Boolean).join(' ').toLowerCase();
        items.push({ ...tile, tabId: t.id, tabLabel: sheet.label, panelTitle: section.title, haystack });
      }
    }
  }
  return items;
}

/**
 * Search the phone sheets by English tool, command or option name. Every word
 * typed must appear in the tool's name, command aliases, ribbon tab or panel.
 * Returns sections [{ title: 'Home ▸ Draw', tabId, tabLabel, panelTitle, tiles }].
 */
export function searchPhoneTools(app, query, catalog = phoneCatalog(app)) {
  const words = String(query || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const sections = [];
  for (const item of catalog) {
    if (!words.every((w) => item.haystack.includes(w))) continue;
    const { haystack, tabId, tabLabel, panelTitle, ...tile } = item;
    let section = sections.find((s) => s.tabId === tabId && s.panelTitle === panelTitle);
    if (!section) {
      section = { title: `${tabLabel} ▸ ${panelTitle}`, tabId, tabLabel, panelTitle, tiles: [] };
      sections.push(section);
    }
    section.tiles.push(tile);
  }
  return sections;
}
