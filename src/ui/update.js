/**
 * Keeps an installed app current without interrupting drawing. The service
 * worker's own script rarely changes while every build gives its script and
 * style sheet new hashed names, so an update is detected by comparing the
 * build files this page runs with the deployed index.html when the app comes
 * back to the foreground or the connection returns.
 */

const CHECK_PARAM = '__mahdicad_check';
const MIN_CHECK_MS = 5000;

function attr(tag, name) {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(tag);
  return m ? (m[1] ?? m[2] ?? m[3]) : null;
}

/** Build files are the hashed assets and, while developing, the main module. */
function isBuildRef(ref) {
  return typeof ref === 'string' && (/\/assets\//.test(ref) || /\/src\/main\.js(?:[?#]|$)/.test(ref));
}

/** The build files an index.html loads: its module script and its style sheets. */
export function buildRefsFromHtml(html) {
  const refs = [];
  for (const m of String(html).matchAll(/<(script|link)\b[^>]*>/gi)) {
    const tag = m[0];
    if (m[1].toLowerCase() === 'script') {
      if (attr(tag, 'type')?.toLowerCase() !== 'module') continue;
      const src = attr(tag, 'src');
      if (isBuildRef(src)) refs.push(src);
    } else {
      const rel = attr(tag, 'rel');
      if (!rel || !rel.toLowerCase().split(/\s+/).includes('stylesheet')) continue;
      const href = attr(tag, 'href');
      if (isBuildRef(href)) refs.push(href);
    }
  }
  return [...new Set(refs)].sort().join('|');
}

/** The same list for the page that is open now. */
export function pageBuildRefs(doc = document) {
  const refs = [];
  for (const el of doc.querySelectorAll('script[type="module"][src]')) refs.push(el.getAttribute('src'));
  for (const el of doc.querySelectorAll('link[rel="stylesheet"][href]')) refs.push(el.getAttribute('href'));
  return [...new Set(refs.filter(isBuildRef))].sort().join('|');
}

/**
 * Check the deployed index.html when the app returns to the foreground, is
 * restored from the back/forward cache, or comes back online. Calls onChange
 * once when the deployed build differs from the one this page is running.
 */
export function watchForUpdates({ win = window, fetcher, onChange, minInterval = MIN_CHECK_MS, now = () => Date.now() } = {}) {
  const doc = win.document;
  const load = fetcher || ((url, opts) => win.fetch(url, opts));
  let stopped = false;
  let busy = false;
  let offered = false;
  let last = -Infinity;

  async function check() {
    if (stopped || busy || doc.visibilityState === 'hidden') return false;
    const t = now();
    if (t - last < minInterval) return false;
    busy = true;
    try {
      // The service worker lets this request go straight to the network (never its cache).
      const res = await load(`./index.html?${CHECK_PARAM}=${t}`, { cache: 'no-store' });
      if (!res?.ok) return false;
      const html = await res.text();
      last = t;
      const latest = buildRefsFromHtml(html);
      const current = pageBuildRefs(doc);
      if (!latest || !current || latest === current) return false;
      if (!offered) {
        offered = true;
        onChange?.();
      }
      return true;
    } catch {
      return false;
    } finally {
      busy = false;
    }
  }

  const onVisible = () => {
    if (doc.visibilityState === 'visible') check();
  };
  const onOnline = () => check();
  const onPageShow = (e) => {
    if (e.persisted) check();
  };
  doc.addEventListener('visibilitychange', onVisible);
  win.addEventListener('online', onOnline);
  win.addEventListener('pageshow', onPageShow);

  return {
    check,
    stop() {
      stopped = true;
      doc.removeEventListener('visibilitychange', onVisible);
      win.removeEventListener('online', onOnline);
      win.removeEventListener('pageshow', onPageShow);
    },
  };
}
