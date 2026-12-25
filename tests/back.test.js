// @vitest-environment jsdom
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { touchBack, pushBack, installBack, resetBack } from '../src/ui/back.js';

let coarse = true;

beforeAll(() => {
  window.matchMedia = (q) => ({
    matches: q === '(pointer: coarse)' ? coarse : false,
    media: q,
    addEventListener() {},
    removeEventListener() {},
  });
  installBack();
});

let backSpy;
beforeEach(() => {
  coarse = true;
  resetBack();
  backSpy = vi.spyOn(history, 'back').mockImplementation(() => {});
});

afterEach(() => {
  backSpy.mockRestore();
  history.replaceState(null, '');
});

describe('back gesture', () => {
  it('does nothing on a computer with a mouse', () => {
    coarse = false;
    expect(touchBack()).toBe(false);
    let closed = 0;
    const release = pushBack(() => closed++);
    expect(history.state?.__mahdicadBack).toBeFalsy();
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(closed).toBe(0);
    release();
    expect(backSpy).not.toHaveBeenCalled();
  });

  it('closes the top overlay on back and claims the next press for the one beneath', () => {
    coarse = true;
    expect(touchBack()).toBe(true);
    const calls = [];
    pushBack(() => calls.push('a'));
    pushBack(() => calls.push('b'));
    expect(history.state.__mahdicadBack).toBe(true);

    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(calls).toEqual(['b']);
    // An overlay is still open, so the gesture stays with the app.
    expect(history.state.__mahdicadBack).toBe(true);

    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(calls).toEqual(['b', 'a']);

    // With nothing left open the press goes back to the browser.
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(calls).toEqual(['b', 'a']);

    // A later overlay claims the back gesture again.
    let again = 0;
    pushBack(() => again++);
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(again).toBe(1);
  });

  it('removes its history entry when an overlay is closed by its own button', () => {
    let closed = 0;
    const release = pushBack(() => closed++);
    expect(history.state.__mahdicadBack).toBe(true);
    release();
    expect(backSpy).toHaveBeenCalledTimes(1);
    // The popstate caused by our own history.back() is not a back press.
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(closed).toBe(0);
    // Releasing twice does nothing more.
    release();
    expect(backSpy).toHaveBeenCalledTimes(1);
  });

  it('keeps the history entry while another overlay is still open', () => {
    const calls = [];
    const releaseA = pushBack(() => calls.push('a'));
    pushBack(() => calls.push('b'));
    releaseA();
    expect(backSpy).not.toHaveBeenCalled();
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(calls).toEqual(['b']);
  });
});
