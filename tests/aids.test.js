// @vitest-environment jsdom
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { DraftingAids } from '../src/ui/aids.js';
import { PHONE_AIDS } from '../src/ui/statusbar.js';
import { DEFAULT_SETTINGS } from '../src/editor/editor.js';
import { installBack, resetBack } from '../src/ui/back.js';

const tick = () => new Promise((r) => setTimeout(r, 0));

function makeApp(settings = {}) {
  const app = {
    settings: { ...DEFAULT_SETTINGS, ...settings },
    toggled: [],
    menus: [],
    toggleSetting(key) {
      app.toggled.push(key);
      app.settings[key] = !app.settings[key];
      aids.refresh();
    },
    status: {
      menu(kind, anchor) {
        app.menus.push({ kind, anchor });
      },
    },
  };
  const aids = new DraftingAids(app);
  document.body.append(aids.button, aids.panel);
  return { app, aids };
}

afterEach(() => {
  document.querySelectorAll('.aids-panel, .aids-btn').forEach((el) => el.remove());
  resetBack();
});

describe('phone drafting aids panel', () => {
  it('builds the eight status bar switches in order, with settings arrows on Snap, Polar and OSnap', () => {
    const { app, aids } = makeApp();
    expect(aids.panel.hidden).toBe(true);
    expect(aids.button.getAttribute('aria-expanded')).toBe('false');
    expect([...aids.panel.querySelectorAll('.aid-chip')].map((b) => b.dataset.key)).toEqual(PHONE_AIDS.map((t) => t.key));
    expect([...aids.panel.querySelectorAll('.aid-chip')].map((b) => b.textContent.trim())).toEqual(['Grid', 'Snap', 'Ortho', 'Polar', 'OSnap', 'Otrack', 'Dyn', 'Lwt']);
    expect([...aids.panel.querySelectorAll('.aid-more')].map((b) => b.getAttribute('aria-label'))).toEqual([
      'Snap to grid settings',
      'Polar tracking settings',
      'Object snap settings',
    ]);
    for (const t of PHONE_AIDS) {
      expect(aids.buttons.get(t.key).getAttribute('aria-pressed')).toBe(String(!!app.settings[t.key]));
    }
    // The command line button carries a dot while any aid is on.
    expect(aids.button.classList.contains('has-active')).toBe(true);
    expect(aids.panel.querySelector('.aids-panel-head').textContent).toBe('Drafting aids');
  });

  it('toggles a setting from its switch and keeps the switches and active dot in step', () => {
    const { app, aids } = makeApp();
    const ortho = aids.panel.querySelector('.aid-chip[data-key="ortho"]');
    expect(ortho.getAttribute('aria-pressed')).toBe('false');
    ortho.click();
    expect(app.toggled).toEqual(['ortho']);
    expect(app.settings.ortho).toBe(true);
    expect(ortho.getAttribute('aria-pressed')).toBe('true');

    for (const t of PHONE_AIDS) app.settings[t.key] = false;
    aids.refresh();
    expect(aids.button.classList.contains('has-active')).toBe(false);
    app.settings.grid = true;
    aids.refresh();
    expect(aids.button.classList.contains('has-active')).toBe(true);
  });

  it('opens from its button, closes on an outside tap, and Escape returns focus to the button', async () => {
    const { aids } = makeApp();
    aids.button.click();
    expect(aids.panel.hidden).toBe(false);
    expect(aids.button.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(aids.panel.querySelector('.aid-chip'));
    await tick();
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(aids.panel.hidden).toBe(true);
    expect(aids.button.getAttribute('aria-expanded')).toBe('false');

    // The button closes the panel when tapped again.
    aids.button.click();
    await tick();
    aids.button.click();
    expect(aids.panel.hidden).toBe(true);

    aids.button.click();
    await tick();
    const chip = aids.panel.querySelector('.aid-chip');
    chip.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(aids.panel.hidden).toBe(true);
    expect(document.activeElement).toBe(aids.button);
  });

  it('hands an arrow to the settings menu at its own box and closes the panel first', () => {
    const { app, aids } = makeApp();
    const arrow = aids.panel.querySelector('.aid-more');
    arrow.getBoundingClientRect = () => ({ left: 100, right: 130, top: 500, bottom: 536, width: 30, height: 36, x: 100, y: 500 });
    aids.toggle(true);
    expect(aids.panel.hidden).toBe(false);
    arrow.click();
    expect(aids.panel.hidden).toBe(true);
    expect(aids.button.getAttribute('aria-expanded')).toBe('false');
    expect(app.menus).toEqual([{ kind: 'snap', anchor: { rect: { left: 100, right: 130, top: 500, bottom: 536 } } }]);
  });
});

describe('phone drafting aids back gesture', () => {
  let original;
  beforeAll(() => {
    original = window.matchMedia;
    window.matchMedia = (q) => ({ matches: q === '(pointer: coarse)', media: q, addEventListener() {}, removeEventListener() {} });
    installBack();
  });
  afterAll(() => {
    window.matchMedia = original;
  });
  afterEach(() => {
    history.replaceState(null, '');
  });

  it('closes the open panel on the phone back gesture', () => {
    const backSpy = vi.spyOn(history, 'back').mockImplementation(() => {});
    const { aids } = makeApp();
    aids.toggle(true);
    expect(history.state.__mahdicadBack).toBe(true);
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(aids.panel.hidden).toBe(true);
    expect(aids.button.getAttribute('aria-expanded')).toBe('false');
    backSpy.mockRestore();
  });
});
