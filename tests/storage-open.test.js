// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { deviceOpen } from '../src/io/storage.js';

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('opening a file on a phone', () => {
  it('keeps the file input in the page while the picker is open and removes it after a pick', async () => {
    let clicked = null;
    vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function () {
      clicked = this;
    });
    const pending = deviceOpen();
    expect(clicked).toBeTruthy();
    expect(clicked.type).toBe('file');
    expect(clicked.accept).toContain('.dwg');
    // Safari only opens the picker for an input that is in the document.
    expect(clicked.isConnected).toBe(true);
    const buffer = new Uint8Array([1, 2, 3]).buffer;
    Object.defineProperty(clicked, 'files', { configurable: true, value: [{ name: 'plan.dxf', arrayBuffer: async () => buffer }] });
    clicked.dispatchEvent(new Event('change'));
    const result = await pending;
    expect(result).toEqual({ name: 'plan.dxf', buffer });
    expect(clicked.isConnected).toBe(false);
  });

  it('removes the input when the picker is cancelled or closed without a file', async () => {
    let clicked = null;
    vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function () {
      clicked = this;
    });
    const cancelled = deviceOpen();
    clicked.dispatchEvent(new Event('cancel'));
    expect(await cancelled).toBeNull();
    expect(clicked.isConnected).toBe(false);

    const empty = deviceOpen();
    clicked.dispatchEvent(new Event('change'));
    expect(await empty).toBeNull();
    expect(clicked.isConnected).toBe(false);
  });
});
