// Runs first inside a trip page served by /api/trips/:id/view.
// The page's browser storage calls were renamed to __tripStorage on the server; this provides it,
// backed by the trip's shared state, so the whole family sees one plan and signs in with Bank of Dad.
(() => {
  const me = document.currentScript;
  const id = me && me.dataset.trip;
  const url = `/api/trips/${id}/state`;
  let data = {};
  let canEdit = false;
  let loadError = '';

  // Synchronous on purpose: the page reads its saved settings as soon as its script starts.
  try {
    const x = new XMLHttpRequest();
    x.open('GET', url, false);
    x.send();
    if (x.status === 401) { location.href = '/#/login'; return; }
    if (x.status !== 200) throw new Error(`HTTP ${x.status}`);
    const r = JSON.parse(x.responseText);
    for (const [k, v] of Object.entries(r.state || {})) data[k] = String(v);
    canEdit = !!r.can_edit;
  } catch (err) {
    loadError = 'Couldn’t load the saved plan. Check your connection and reload.';
  }

  const changed = new Set();
  const removed = new Set();
  let timer = null;
  let saving = false;
  let status = canEdit ? 'Saved' : 'View only';

  let setStatus = function setStatus(text, tone) {
    status = text;
    const el = document.getElementById('bod-trip-status');
    if (el) { el.textContent = text; el.dataset.tone = tone || ''; }
  };

  async function flush() {
    timer = null;
    if (saving || (!changed.size && !removed.size)) return;
    const set = {};
    for (const k of changed) if (k in data) set[k] = data[k];
    const del = [...removed];
    changed.clear(); removed.clear();
    saving = true;
    setStatus('Saving…');
    try {
      const res = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ set, del }) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setStatus('Saved', 'ok');
    } catch {
      for (const k of Object.keys(set)) changed.add(k);
      for (const k of del) removed.add(k);
      setStatus('Not saved yet, retrying…', 'warn');
      setTimeout(schedule, 4000);
    } finally {
      saving = false;
      if (changed.size || removed.size) schedule();
    }
  }
  function schedule() {
    if (!canEdit) return;
    clearTimeout(timer);
    timer = setTimeout(flush, 600);
  }
  // Save anything pending when the page is hidden or closed.
  addEventListener('pagehide', () => {
    if (!canEdit || (!changed.size && !removed.size)) return;
    const set = {};
    for (const k of changed) if (k in data) set[k] = data[k];
    fetch(url, { method: 'PUT', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ set, del: [...removed] }) });
  });

  const store = {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null),
    setItem: (k, v) => {
      k = String(k); v = String(v);
      if (data[k] === v) return;
      data[k] = v; changed.add(k); removed.delete(k); schedule();
    },
    removeItem: (k) => {
      k = String(k);
      if (!(k in data)) return;
      delete data[k]; removed.add(k); changed.delete(k); schedule();
    },
    clear: () => { for (const k of Object.keys(data)) store.removeItem(k); },
    key: (i) => Object.keys(data)[i] ?? null,
    get length() { return Object.keys(data).length; },
  };
  window.__tripStorage = store;

  // A small, quiet status pill: "View only" for kids, and a brief "Saved" after each save for parents.
  let fade = null;
  function pill() {
    const b = document.createElement('div');
    b.id = 'bod-trip-status';
    b.setAttribute('role', 'status');
    b.style.cssText = 'position:fixed;right:12px;bottom:max(12px,env(safe-area-inset-bottom));z-index:2147483647;padding:6px 12px;border-radius:999px;'
      + 'background:rgba(19,33,43,.88);color:#fff;font:600 13px/1.2 system-ui,-apple-system,sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.2);'
      + 'transition:opacity .4s;pointer-events:none';
    b.textContent = loadError || (canEdit ? '' : 'View only');
    b.style.opacity = loadError || !canEdit ? '1' : '0';
    if (loadError) b.style.background = '#b3261e';
    document.body.append(b);
    // A way back to the Wheatley App home from any trip.
    const home = document.createElement('a');
    home.id = 'bod-trip-home';
    home.href = '/#/home';
    home.setAttribute('aria-label', 'Back to the Wheatley App home');
    home.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
      + '<path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg><span>Home</span>';
    home.style.cssText = 'position:fixed;left:12px;bottom:max(12px,env(safe-area-inset-bottom));z-index:2147483647;display:inline-flex;align-items:center;gap:6px;'
      + 'min-height:44px;padding:0 16px 0 13px;border-radius:999px;background:#c2185b;color:#fff;text-decoration:none;'
      + 'font:700 15px/1 system-ui,-apple-system,sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.25)';
    document.body.append(home);
    // Room at the bottom so the Home button never hides the last row.
    document.body.style.paddingBottom = 'calc(76px + env(safe-area-inset-bottom))';
  }
  const shownStatus = setStatus;
  setStatus = (text, tone) => {
    shownStatus(text, tone);
    const el = document.getElementById('bod-trip-status');
    if (!el) return;
    el.style.opacity = '1';
    clearTimeout(fade);
    if (tone === 'ok') fade = setTimeout(() => { el.style.opacity = '0'; }, 1500);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', pill);
  else pill();
})();
