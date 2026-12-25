import './styles/tokens.css';
import './styles/base.css';
import './styles/chrome.css';
import './styles/panels.css';
import './styles/dialogs.css';
import { App } from './app.js';
import { showWelcomeNotice } from './ui/welcome.js';
import { toast } from './ui/dialog.js';
import { watchForUpdates } from './ui/update.js';

const root = document.getElementById('app');
const app = new App(root);
if (import.meta.env.DEV) window.cad = app;
app
  .start()
  .catch((err) => {
    console.error(err);
    if (app.shell) app.fatal('Something went wrong while starting. Reload the page to try again.', err);
  })
  .finally(() => showWelcomeNotice());

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    const sw = navigator.serviceWorker;
    sw.register('./sw.js')
      .then(() => sw.ready)
      .then((reg) => {
        // Hand the worker this build's files so they work offline.
        const urls = performance
          .getEntriesByType('resource')
          .map((e) => e.name)
          .filter((u) => u.startsWith(location.origin) && u.includes('/assets/'));
        reg.active?.postMessage({ type: 'precache', urls });
      })
      .catch(() => {});

    // A newly deployed build changes the hashed script and style sheet, not sw.js:
    // offer a reload when the app comes back rather than leaving it on an old build.
    let notice = null;
    watchForUpdates({
      onChange: () => {
        if (notice?.isConnected) return;
        notice = toast('A new version of MahdiCAD is ready.', {
          timeout: 0,
          action: { label: 'Reload', run: () => location.reload() },
        });
      },
    });

    // Ask the browser to look for a new worker when the app wakes up, too.
    const refreshWorker = () => sw.getRegistration?.().then((reg) => reg?.update()).catch(() => {});
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') refreshWorker();
    });
    window.addEventListener('online', refreshWorker);
  });
}
