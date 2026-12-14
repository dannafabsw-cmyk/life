/* Moving between reset's pages without reloading. A click on a link to another of its pages (Home, Launch, Explore, a
   coin, How it works) fetches that page, swaps its content in and runs its script, while the menu, the water, the snow
   and your wallet stay as they are. Pages are fetched while the pointer rests on a link, so most switches are instant.
   Back and forward work as usual. Anything else (another site, a new tab, the admin panel, an error) is left to the
   browser as an ordinary page load. */
const PAGES = new Set(['', 'index.html', 'how.html', 'launch.html', 'explore.html', 'coin.html']);
const pages = new Map();                                    // page address → Promise<html>
const scripts = new Map();                                  // script address → Promise<source>
let hooks = { leave() {}, warm() {} }, navId = 0, started = false;

const folder = () => location.pathname.replace(/[^/]*$/, '');
const keyOf = u => u.origin + u.pathname + u.search;
const fileOf = u => u.pathname.slice(folder().length);

/* one of the pages this works for, in this site's folder */
export function isPage(u) {
  return u.origin === location.origin && u.pathname.startsWith(folder()) && PAGES.has(fileOf(u));
}

function getText(map, url) {
  if (!map.has(url)) {
    map.set(url, fetch(url, { credentials: 'same-origin' })
      .then(r => { if (!r.ok) throw new Error(`${r.status}`); return r.text(); })
      .catch(e => { map.delete(url); throw e; }));
  }
  return map.get(url);
}
const pageScript = doc => [...doc.querySelectorAll('script[type="module"][src]')].pop();

/* fetch a page (and its script) ahead of a click, and let the page warm the data it shows */
function warm(u) {
  if (!isPage(u)) return;
  getText(pages, keyOf(u)).then(html => {
    const s = pageScript(new DOMParser().parseFromString(html, 'text/html'));
    if (s) getText(scripts, new URL(s.getAttribute('src'), u).href).catch(() => {});
  }).catch(() => {});
  try { hooks.warm(u); } catch { /* only a head start */ }
}

/* A page's script runs again on every visit. The browser runs a module once per address, so its source is run from
   a fresh blob, with its own imports pointed at the modules already loaded (one wallet, one water, one menu). */
async function run(src, base, id) {
  const code = (await getText(scripts, src)).replace(/(\bfrom\s*|\bimport\s*\(?\s*)(['"])(\.{1,2}\/[^'"]+)\2/g,
    (m, pre, q, spec) => `${pre}${q}${new URL(spec, src).href}${q}`);
  const url = URL.createObjectURL(new Blob([`${code}\n//# sourceURL=${src}#visit${id}`], { type: 'text/javascript' }));
  try { await import(url); } finally { URL.revokeObjectURL(url); }
}

const say = text => { const s = document.getElementById('navSay'); if (s) s.textContent = text; };

/* swap to another page; false when it couldn't (the caller then loads it the ordinary way) */
async function go(href, { push = true, y = 0 } = {}) {
  const u = new URL(href, location.href);
  const id = ++navId;
  const slow = setTimeout(() => document.documentElement.classList.add('nav-busy'), 120);
  try {
    const html = await getText(pages, keyOf(u));
    if (id !== navId) return true;                           // another click came after this one
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const main = doc.querySelector('main'), script = pageScript(doc), here = document.querySelector('main');
    if (!main || !script || !here || !document.querySelector('header.top')) return false;
    const src = new URL(script.getAttribute('src'), u).href;
    await getText(scripts, src);                             // fetched before anything changes, so a failure changes nothing
    if (id !== navId) return true;
    hooks.leave();
    if (push) {
      history.replaceState({ ...(history.state || {}), reset: 1, y: window.scrollY }, '');
      history.pushState({ reset: 1, y: 0 }, '', u.href);
    }
    document.title = doc.title;
    document.body.dataset.page = doc.body.dataset.page || '';
    const desc = doc.querySelector('meta[name="description"]'), mine = document.querySelector('meta[name="description"]');
    if (desc && mine) mine.setAttribute('content', desc.getAttribute('content') || '');
    // which menu link is the current page
    const now = document.querySelectorAll('header.top nav a'), next = doc.querySelectorAll('header.top nav a');
    now.forEach((a, i) => { const n = next[i]; if (n && n.hasAttribute('aria-current')) a.setAttribute('aria-current', n.getAttribute('aria-current')); else a.removeAttribute('aria-current'); });
    const fresh = document.adoptNode(main);
    fresh.classList.add('arrive');
    fresh.setAttribute('tabindex', '-1');
    here.replaceWith(fresh);
    const foot = doc.querySelector('footer.foot'), oldFoot = document.querySelector('footer.foot');
    if (foot && oldFoot && foot.innerHTML !== oldFoot.innerHTML) oldFoot.replaceWith(document.adoptNode(foot));
    const target = u.hash && u.hash.length > 1 && !/coin\.html$/.test(u.pathname) && document.getElementById(decodeURIComponent(u.hash.slice(1)));
    if (target) target.scrollIntoView(); else window.scrollTo(0, y);
    fresh.focus({ preventScroll: true });
    say(doc.title);
    await run(src, u, id);
    document.dispatchEvent(new CustomEvent('reset:page'));
    return true;
  } catch (e) {
    console.warn('reset: loading the page the ordinary way', e);
    return false;
  } finally {
    clearTimeout(slow);
    if (id === navId) document.documentElement.classList.remove('nav-busy');
  }
}

/* go to one of reset's pages: in place when it can, the ordinary way otherwise */
export async function navigate(href) {
  const u = new URL(href, location.href);
  if (!started || !isPage(u) || !(await go(u.href))) location.assign(u.href);
}

export function startNav(h = {}) {
  if (started || !window.history || !history.pushState || !window.DOMParser || !window.fetch || !window.URL || !URL.createObjectURL) return;
  started = true;
  hooks = { ...hooks, ...h };
  history.replaceState({ ...(history.state || {}), reset: 1, y: window.scrollY }, '');
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  const live = document.createElement('div');
  live.id = 'navSay'; live.className = 'sr'; live.setAttribute('aria-live', 'polite');
  document.body.append(live);

  document.addEventListener('click', e => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = e.target.closest && e.target.closest('a[href]');
    if (!a || (a.target && a.target !== '_self') || a.hasAttribute('download')) return;
    const u = new URL(a.href, location.href);
    if (!isPage(u)) return;
    const same = keyOf(u) === keyOf(new URL(location.href));
    if (same && u.hash && !/coin\.html$/.test(u.pathname)) return;   // a jump within this page: the browser's job
    if (same && !u.hash && !location.hash) { e.preventDefault(); window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
    e.preventDefault();
    navigate(u.href);
  });
  window.addEventListener('popstate', e => {
    const st = e.state || {};
    if (!st.reset) return;
    go(location.href, { push: false, y: st.y || 0 }).then(ok => { if (!ok) location.reload(); });
  });
  // fetch ahead: the pointer resting on a link, a finger landing on one, or keyboard focus
  let hoverT = 0;
  const near = e => { const a = e.target.closest && e.target.closest('a[href]'); if (a) warm(new URL(a.href, location.href)); };
  document.addEventListener('pointerover', e => { clearTimeout(hoverT); hoverT = setTimeout(() => near(e), 60); }, { passive: true });
  document.addEventListener('touchstart', near, { passive: true });
  document.addEventListener('focusin', near);
  // keep where you were, for coming back
  let saveT = 0;
  window.addEventListener('scroll', () => {
    clearTimeout(saveT);
    saveT = setTimeout(() => { try { history.replaceState({ ...(history.state || {}), reset: 1, y: window.scrollY }, ''); } catch { /* too many */ } }, 150);
  }, { passive: true });
}
