// @vitest-environment jsdom
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { PHONE_MEDIA } from '../src/ui/phone-tools.js';
import { closeMenus } from '../src/ui/menu.js';

vi.mock('../src/io/storage.js', () => ({ recovery: {} }));
const { App } = await import('../src/app.js');

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    disconnect() {}
  };
});

afterEach(() => {
  closeMenus();
  localStorage.clear();
  document.body.replaceChildren();
  document.documentElement.classList.remove('cad-ui');
  vi.unstubAllGlobals();
});

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('AutoCAD interface on phones', () => {
  it('defaults to the tabbed touch sheets', () => {
    const { cadUi } = new App(document.body);
    expect(cadUi).toBe(false);
    expect(document.documentElement.classList.contains('cad-ui')).toBe(false);
  });

  it('restores the stored classic interface and ignores damaged values', () => {
    localStorage.setItem('cad.interface', 'weird');
    expect(new App(document.body).cadUi).toBe(false);
    expect(document.documentElement.classList.contains('cad-ui')).toBe(false);
    localStorage.setItem('cad.interface', 'cad');
    expect(new App(document.body).cadUi).toBe(true);
    expect(document.documentElement.classList.contains('cad-ui')).toBe(true);
  });

  it('remembers the choice and reports it in the command line', () => {
    const app = new App(document.body);
    const logs = [];
    app.cmdline = { log: (text, kind) => logs.push({ text, kind }) };
    app.setCadUi(true);
    expect(app.cadUi).toBe(true);
    expect(localStorage.getItem('cad.interface')).toBe('cad');
    expect(document.documentElement.classList.contains('cad-ui')).toBe(true);
    expect(logs.at(-1)).toEqual({ text: 'AutoCAD interface on: ribbon, status bar and ViewCube.', kind: 'muted' });
    app.setCadUi(false);
    expect(app.cadUi).toBe(false);
    expect(localStorage.getItem('cad.interface')).toBe('touch');
    expect(document.documentElement.classList.contains('cad-ui')).toBe(false);
    expect(logs.at(-1).text).toMatch(/^AutoCAD interface off/);
  });

  it('offers the switch in the phone application menu, checked with the current layout', async () => {
    vi.stubGlobal('matchMedia', (q) => ({ matches: q === PHONE_MEDIA }));
    const app = new App(document.body);
    app.cmdline = { log() {} };

    app.appMenu(document.body);
    await tick();
    const item = [...document.querySelectorAll('.menu-item')].find((b) => b.textContent.includes('AutoCAD interface'));
    expect(item).toBeTruthy();
    expect(item.getAttribute('aria-checked')).toBe('false');
    item.click();
    expect(app.cadUi).toBe(true);
    expect(localStorage.getItem('cad.interface')).toBe('cad');
    expect(document.documentElement.classList.contains('cad-ui')).toBe(true);

    app.appMenu(document.body);
    await tick();
    const again = [...document.querySelectorAll('.menu-item')].find((b) => b.textContent.includes('AutoCAD interface'));
    expect(again.getAttribute('aria-checked')).toBe('true');
  });

  it('leaves the computer application menu untouched', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    const app = new App(document.body);
    app.appMenu(document.body);
    await tick();
    expect([...document.querySelectorAll('.menu-item')].some((b) => b.textContent.includes('AutoCAD interface'))).toBe(false);
  });
});
