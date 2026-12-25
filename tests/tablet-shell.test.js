// @vitest-environment jsdom
/**
 * Tablet touch shell: tablets (coarse pointer up to 1600 px wide) use the same
 * touch layout as phones by default, and can switch to the classic AutoCAD
 * interface from Settings or the application menu.
 */
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PHONE_MEDIA, isPhoneLayout, tabOverflow } from '../src/ui/phone-tools.js';
import { DEFAULT_SETTINGS } from '../src/editor/editor.js';
import { settingsDialog } from '../src/ui/dialogs.js';

const css = (name) => readFileSync(resolve(process.cwd(), 'src/styles', name), 'utf8');
const TOUCH_SHELL = '(pointer: coarse) and (max-width: 1600px)';

describe('tablet touch shell media query', () => {
  it('covers phones, narrow windows and touch-first tablets up to 1600 px', () => {
    expect(PHONE_MEDIA).toBe('(max-width: 599px), (pointer: coarse) and (max-width: 1600px)');
    expect(PHONE_MEDIA).toContain(TOUCH_SHELL);
  });

  it('keeps the touch shell styles in step with the media query', () => {
    const chrome = css('chrome.css');
    // Touch shell defaults and the classic AutoCAD interface both cover tablets.
    expect(chrome).toContain(`@media (max-width: 599px), ${TOUCH_SHELL}`);
    expect(chrome).toMatch(/AutoCAD interface on a phone or tablet[\s\S]*?@media \(max-width: 599px\), \(pointer: coarse\) and \(max-width: 1600px\)/);
    // The tool bar stays centred on wide tablets instead of stretching edge to edge.
    expect(chrome).toMatch(/Tablet touch shell:[\s\S]*?\.phonebar\s*\{[^}]*justify-content: center/);
    expect(css('tokens.css')).toContain(`@media (max-width: 599px), ${TOUCH_SHELL}`);
    expect(css('panels.css')).toContain(`@media (max-width: 599px), ${TOUCH_SHELL}`);
    // Palettes and the welcome notice become bottom sheets on tablets unless the
    // classic AutoCAD interface is on (the classic layout keeps its side palette).
    const panels = css('panels.css');
    expect(panels).toMatch(/Tablets: like a phone, a palette opens as a centred bottom sheet[\s\S]*?html:not\(\.cad-ui\) \.dock\s*\{/);
    expect(panels).toContain('width: min(640px, 100%) !important');
    // Bottom sheets on tablets are held to a readable width.
    const dialogs = css('dialogs.css');
    expect(dialogs).toMatch(/Tablets: the phone bottom sheets[\s\S]*?\.dialog\.sheet\s*\{[^}]*width: min\(600px/);
    expect(dialogs).toMatch(/\.dialog\.sheet\.tool-sheet\s*\{[^}]*width: min\(720px/);
  });

  it('shows no tab-strip fades when all six tabs fit a tablet sheet', () => {
    expect(tabOverflow({ scrollLeft: 0, scrollWidth: 720, clientWidth: 720, padLeft: 8, padRight: 8 })).toEqual({ canLeft: false, canRight: false });
  });
});

describe('AutoCAD interface option on tablets', () => {
  beforeAll(() => {
    HTMLDialogElement.prototype.showModal = function () {
      this.setAttribute('open', '');
    };
    HTMLDialogElement.prototype.close = function () {
      this.removeAttribute('open');
    };
  });

  afterEach(() => {
    document.querySelectorAll('dialog').forEach((d) => d.remove());
    try {
      delete navigator.vibrate;
    } catch {
      /* ignore */
    }
    vi.unstubAllGlobals();
  });

  const stubMatchMedia = (tablet) => {
    vi.stubGlobal('matchMedia', (q) => ({
      matches: tablet && (q === PHONE_MEDIA || q === '(any-pointer: coarse)'),
      media: q,
      addEventListener() {},
      removeEventListener() {},
    }));
  };

  const makeApp = () => ({
    settings: { ...DEFAULT_SETTINGS, showUcs: true, showCmdLine: true, trackpadPan: true },
    themePref: 'dark',
    cadUi: false,
    setSetting: vi.fn(),
    setTheme: vi.fn(),
    setCadUi: vi.fn(),
  });

  const labels = (dlg) => [...dlg.querySelectorAll('label.check')];

  it('uses the touch shell and offers the classic AutoCAD interface on a tablet', async () => {
    stubMatchMedia(true);
    expect(isPhoneLayout()).toBe(true);
    Object.defineProperty(navigator, 'vibrate', { configurable: true, value: vi.fn(() => true) });
    const app = makeApp();
    const p = settingsDialog(app);
    const dlg = document.querySelector('dialog[open]');
    expect(labels(dlg).some((l) => l.textContent.includes('Vibrate on snaps and picks'))).toBe(true);
    const label = labels(dlg).find((l) => l.textContent.includes('AutoCAD interface'));
    expect(label).toBeTruthy();
    const box = label.querySelector('input');
    expect(box.checked).toBe(false);
    box.checked = true;
    [...dlg.querySelectorAll('.dialog-actions button')].find((b) => b.textContent === 'OK').click();
    await p;
    expect(app.setCadUi).toHaveBeenCalledWith(true);
  });

  it('keeps the desktop on the AutoCAD interface with no layout choice', async () => {
    stubMatchMedia(false);
    expect(isPhoneLayout()).toBe(false);
    const app = makeApp();
    const p = settingsDialog(app);
    const dlg = document.querySelector('dialog[open]');
    expect(labels(dlg).some((l) => l.textContent.includes('AutoCAD interface'))).toBe(false);
    [...dlg.querySelectorAll('.dialog-actions button')].find((b) => b.textContent === 'OK').click();
    await p;
    expect(app.setCadUi).not.toHaveBeenCalled();
  });
});
