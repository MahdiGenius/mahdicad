// @vitest-environment jsdom
/**
 * Command suggestions on the touch shell: every suggestion row is finger-sized
 * (44 px) and the list is bounded to the visible page. The old numeric
 * quick-entry keypad has been removed from the touch shell.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const css = (name) => readFileSync(resolve(process.cwd(), 'src/styles', name), 'utf8');
const compact = (text) => text.replace(/\s+/g, ' ');

describe('44 px command suggestions on touch screens', () => {
  const chrome = compact(css('chrome.css'));
  const touchAt = chrome.indexOf('/* Touch shell ---');
  const touch = chrome.slice(touchAt, chrome.indexOf('/* Portrait phones:'));

  it('gives every suggestion row a finger-sized height and bounds the list to the visible page', () => {
    expect(touch).toMatch(/\.cmd-suggest \{ max-height: calc\(var\(--app-h, 100dvh\) \* 0\.55\); overflow-y: auto; overscroll-behavior: contain; touch-action: pan-y; \}/);
    expect(touch).toMatch(/\.cmd-sug \{ min-height: 44px; padding: 8px 10px; \}/);
  });

  it('keeps the desktop suggestion rows as they were and the sideways list scrollable', () => {
    // Base rows stay compact for a mouse; only the touch shell overrides them.
    expect(chrome).toMatch(/\.cmd-sug \{ display: flex; align-items: center; gap: 8px; padding: 5px 8px; border-radius: var\(--r-sm\); cursor: pointer; \}/);
    const landscape = chrome.slice(chrome.indexOf('@media (orientation: landscape) and (max-height: 560px) and (pointer: coarse)'));
    expect(landscape).toMatch(/\.cmd-suggest \{ max-height: 46vh; overflow-y: auto; \}/);
  });
});

describe('the numeric keypad is gone', () => {
  const chrome = compact(css('chrome.css'));

  it('has no keypad styles left in the stylesheet', () => {
    expect(chrome).not.toMatch(/\.keypad\b/);
    expect(chrome).not.toMatch(/\.keypad-keys\b/);
    expect(chrome).not.toMatch(/\.cmdline\.keypad-open/);
    expect(chrome).not.toMatch(/\.key-enter\b/);
    expect(chrome).not.toMatch(/\.key-sym\b/);
  });

  it('still hides phone-only chrome in the classic AutoCAD interface', () => {
    expect(chrome).toMatch(/html\.cad-ui \.only-phone, html\.cad-ui \.aids-btn, html\.cad-ui \.selbar \{ display: none !important; \}/);
  });
});
