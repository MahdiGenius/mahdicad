// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { buildRegistry } from '../src/editor/commands/index.js';
import { DEFAULT_SETTINGS } from '../src/editor/editor.js';
import { RIBBON } from '../src/ui/ribbon-def.js';
import { PHONE_TABS, PHONE_MEDIA, phoneTab, phoneTrace, isPhoneLayout, buildPhoneSheet } from '../src/ui/phone-tools.js';
import { icon } from '../src/ui/icons.js';

function makeApp() {
  return {
    commands: buildRegistry(),
    settings: { ...DEFAULT_SETTINGS, showUcs: true, showCmdLine: true },
    themePref: 'dark',
  };
}

describe('phone tool rail', () => {
  it('carries AutoCAD’s ribbon tabs in order, with Modify as a shortcut to Home’s Modify panel', () => {
    expect(PHONE_TABS.map((t) => t.label)).toEqual(['Home', 'Modify', 'Insert', 'Annotate', 'View', 'Output']);
    expect(RIBBON.some((r) => r.id === 'modify')).toBe(false);
    // Every rail button either is a ribbon tab or mirrors one panel of a ribbon tab (Modify is a panel on Home in AutoCAD).
    expect(
      PHONE_TABS.every((t) => (t.ribbonTab ? RIBBON.some((r) => r.id === t.ribbonTab && r.panels.some((p) => p.title === t.panel)) : RIBBON.some((r) => r.id === t.id))),
    ).toBe(true);
    expect(phoneTab('view').label).toBe('View');
    expect(phoneTab('modify')).toMatchObject({ id: 'modify', label: 'Modify', icon: 'move', ribbonTab: 'home', panel: 'Modify' });
    expect(phoneTab('manage')).toBeNull();
  });

  it('opens Modify as Home’s Modify panel while tracing its real ribbon tab', () => {
    const app = makeApp();
    const home = buildPhoneSheet(app, 'home');
    const modify = buildPhoneSheet(app, 'modify');
    expect(modify.label).toBe('Modify');
    expect(modify.ribbonLabel).toBe('Home');
    expect(modify.sections.map((s) => s.title)).toEqual(['Modify']);
    expect(modify.sections[0].tiles).toEqual(home.sections.find((s) => s.title === 'Modify').tiles);
    expect(modify.sections[0].tiles.map((t) => t.label)).toEqual(
      expect.arrayContaining(['Move', 'Copy', 'Stretch', 'Rotate', 'Mirror', 'Scale', 'Trim', 'Fillet', 'Array', 'Erase', 'Explode', 'Offset', 'Join', 'Break', 'Lengthen', 'Align']),
    );
  });

  it('covers phones, narrow windows and touch-first tablets with one media query', () => {
    expect(PHONE_MEDIA).toContain('max-width: 599px');
    expect(PHONE_MEDIA).toContain('(pointer: coarse) and (max-width: 1600px)');
    const orig = window.matchMedia;
    try {
      window.matchMedia = (q) => ({ matches: q === PHONE_MEDIA });
      expect(isPhoneLayout()).toBe(true);
      window.matchMedia = () => ({ matches: false });
      expect(isPhoneLayout()).toBe(false);
    } finally {
      window.matchMedia = orig;
    }
  });

  it('lays Home out as AutoCAD’s ribbon panels', () => {
    const sheet = buildPhoneSheet(makeApp(), 'home');
    expect(sheet.label).toBe('Home');
    expect(sheet.sections.map((s) => s.title)).toEqual(['Draw', 'Modify', 'Annotation', 'Layers', 'Block', 'Properties', 'Utilities', 'Clipboard']);
    const draw = sheet.sections[0];
    expect(draw.tiles.find((t) => t.label === 'Line')).toMatchObject({ kind: 'cmd', cmd: 'LINE', icon: 'line' });
    const circle = draw.tiles.find((t) => t.label === 'Circle');
    expect(circle.variants.map((v) => v.label)).toEqual(['Center, Radius', 'Center, Diameter', '2-Point', '3-Point', 'Tan, Tan, Radius']);
    expect(circle.variants[2]).toMatchObject({ cmd: 'CIRCLE', args: { mode: '2p' }, icon: 'circle-2p' });
    // Commands that sit in a panel’s ribbon overflow menu are tiles on the phone sheet.
    expect(draw.tiles.map((t) => t.label)).toEqual(expect.arrayContaining(['Ray', 'Donut', 'Revision cloud', 'Polygon']));
    // Property dropdowns stay with the palettes; the layer commands are tiles.
    const layers = sheet.sections.find((s) => s.title === 'Layers');
    expect(layers.tiles.map((t) => t.label)).toEqual(expect.arrayContaining(['Layer Properties', 'Make Current', 'Match Layer']));
  });

  it('gives View its display toggles and theme choices', () => {
    const sheet = buildPhoneSheet(makeApp(), 'view');
    expect(sheet.sections.map((s) => s.title)).toEqual(['Navigate', 'Palettes', 'Display', 'Interface']);
    const display = sheet.sections.find((s) => s.title === 'Display');
    expect(display.tiles.filter((t) => t.kind === 'toggle').map((t) => t.setting)).toEqual(['grid', 'lwDisplay', 'showUcs', 'showCmdLine']);
    expect(display.tiles.find((t) => t.setting === 'grid')).toMatchObject({ label: 'Grid', on: true });
    const iface = sheet.sections.find((s) => s.title === 'Interface');
    expect(iface.tiles.map((t) => t.value)).toEqual(['system', 'light', 'dark']);
    expect(iface.tiles.find((t) => t.value === 'dark')).toMatchObject({ kind: 'theme', checked: true, icon: 'moon' });
  });

  it('has a usable tile and icon for every ribbon tab', () => {
    const app = makeApp();
    // Unknown icon names fall back to the point marker; the point tool draws that marker itself.
    const fallback = icon('__missing__').innerHTML;
    const drawn = (name) => name === 'point' || icon(name).innerHTML !== fallback;
    for (const tab of PHONE_TABS) {
      const sheet = buildPhoneSheet(app, tab.id);
      expect(sheet.sections.length, tab.label).toBeGreaterThan(0);
      expect(drawn(tab.icon), `rail icon ${tab.icon}`).toBe(true);
      for (const section of sheet.sections) {
        expect(section.tiles.length, `${tab.label} / ${section.title}`).toBeGreaterThan(0);
        for (const t of section.tiles) {
          if (t.kind === 'cmd') {
            expect(app.commands.get(t.cmd), `${tab.label} / ${section.title} / ${t.label}`).toBeTruthy();
            expect(drawn(t.icon), `${section.title} / ${t.label} (${t.icon})`).toBe(true);
            for (const v of t.variants || []) {
              expect(app.commands.get(v.cmd), `${section.title} / ${t.label} / ${v.label}`).toBeTruthy();
              expect(drawn(v.icon), `${section.title} / ${t.label} / ${v.label} (${v.icon})`).toBe(true);
            }
          } else if (t.kind === 'toggle') {
            expect(t.setting in app.settings, t.label).toBe(true);
            expect(drawn(t.icon), `${section.title} / ${t.label} (${t.icon})`).toBe(true);
          } else {
            expect(['system', 'light', 'dark']).toContain(t.value);
            expect(drawn(t.icon), `${section.title} / ${t.label} (${t.icon})`).toBe(true);
          }
        }
      }
    }
    expect(buildPhoneSheet(app, 'nope')).toBeNull();
  });

  it('writes the ribbon path of a tool for the command history', () => {
    expect(phoneTrace('Home', 'Draw', 'Line')).toBe('Line — Home ▸ Draw ▸ Line');
    expect(phoneTrace('Home', 'Draw', 'Circle', 'Center, Radius')).toBe('Circle: Center, Radius — Home ▸ Draw ▸ Circle ▸ Center, Radius');
    expect(phoneTrace('Home', 'Draw', 'Rectangle', 'Rectangle')).toBe('Rectangle — Home ▸ Draw ▸ Rectangle');
    expect(phoneTrace('Home', 'Draw', 'Rectangle', 'Polygon')).toBe('Rectangle: Polygon — Home ▸ Draw ▸ Rectangle ▸ Polygon');
    expect(phoneTrace('Home', 'Modify', 'Trim')).toBe('Trim — Home ▸ Modify ▸ Trim');
  });
});
