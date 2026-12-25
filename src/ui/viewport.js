/**
 * Keeps the app exactly as tall as the page the user can see when a phone
 * keyboard covers part of it (iOS Safari does not shrink the layout viewport
 * for the keyboard). Browsers that resize the page themselves (interactive-widget)
 * need nothing: the visible and layout heights match there.
 */
export function bindViewportHeight() {
  const vv = window.visualViewport;
  const root = document.documentElement;
  if (!vv) return () => {};
  const sync = () => {
    // Pinch zoom also shrinks the visible area; only a keyboard leaves the scale at 1.
    const zoomed = Math.abs(vv.scale - 1) > 0.01;
    const shrunk = vv.height > 120 && vv.height < window.innerHeight - 1;
    if (!zoomed && shrunk) root.style.setProperty('--app-h', `${Math.round(vv.height)}px`);
    else root.style.removeProperty('--app-h');
  };
  vv.addEventListener('resize', sync);
  window.addEventListener('resize', sync);
  sync();
  return () => {
    vv.removeEventListener('resize', sync);
    window.removeEventListener('resize', sync);
    root.style.removeProperty('--app-h');
  };
}
