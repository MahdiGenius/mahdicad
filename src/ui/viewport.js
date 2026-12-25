/**
 * Keeps the app exactly as tall as the page the user can see when a phone
 * keyboard covers part of it (iOS Safari does not shrink the layout viewport
 * for the keyboard). Browsers that resize the page themselves (interactive-widget)
 * need nothing: the visible and layout heights match there.
 *
 * `--app-h` is the visible height, `--app-top` / `--app-bottom` are the parts
 * of the layout viewport hidden above and below it, and `keyboard-open` tells
 * top-layer dialogs (which are not inside .app-root) to stay inside that area.
 */

/**
 * The visible area while a keyboard is open, or null when the whole layout
 * viewport is visible (or the page is pinch-zoomed, which is not a keyboard).
 */
export function visibleAppArea(vv, layoutHeight) {
  if (!vv || Math.abs((vv.scale ?? 1) - 1) > 0.01) return null;
  const shrunk = vv.height > 120 && vv.height < layoutHeight - 1;
  if (!shrunk) return null;
  const top = Math.max(0, Math.round(vv.offsetTop || 0));
  const bottom = Math.max(0, Math.round(layoutHeight - top - vv.height));
  return { height: Math.round(vv.height), top, bottom };
}

export function bindViewportHeight() {
  const vv = window.visualViewport;
  const root = document.documentElement;
  if (!vv) return () => {};
  const sync = () => {
    const area = visibleAppArea(vv, window.innerHeight || 0);
    if (area) {
      root.style.setProperty('--app-h', `${area.height}px`);
      root.style.setProperty('--app-top', `${area.top}px`);
      root.style.setProperty('--app-bottom', `${area.bottom}px`);
      root.classList.add('keyboard-open');
    } else {
      root.style.removeProperty('--app-h');
      root.style.removeProperty('--app-top');
      root.style.removeProperty('--app-bottom');
      root.classList.remove('keyboard-open');
    }
  };
  vv.addEventListener('resize', sync);
  vv.addEventListener('scroll', sync);
  window.addEventListener('resize', sync);
  sync();
  return () => {
    vv.removeEventListener('resize', sync);
    vv.removeEventListener('scroll', sync);
    window.removeEventListener('resize', sync);
    root.style.removeProperty('--app-h');
    root.style.removeProperty('--app-top');
    root.style.removeProperty('--app-bottom');
    root.classList.remove('keyboard-open');
  };
}
