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

  function setStatus(text, tone) {
    status = text;
    const el = document.getElementById('bod-trip-status');
    if (el) { el.textContent = text; el.dataset.tone = tone || ''; }
  }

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

  // A slim bar back to Bank of Dad, with the save status.
  function bar() {
    const b = document.createElement('div');
    b.id = 'bod-trip-bar';
    b.setAttribute('role', 'status');
    b.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);bottom:max(12px,env(safe-area-inset-bottom));z-index:2147483647;'
      + 'display:flex;align-items:center;gap:10px;padding:6px 6px 6px 14px;border-radius:999px;background:#1f2147;color:#fff;'
      + 'font:600 14px/1.2 system-ui,-apple-system,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.25);max-width:calc(100vw - 24px)';
    const s = document.createElement('span');
    s.id = 'bod-trip-status';
    s.style.cssText = 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis';
    s.textContent = loadError || (canEdit ? status : 'View only');
    const a = document.createElement('a');
    a.href = '/#/trips';
    a.textContent = 'Bank of Dad';
    a.style.cssText = 'flex:none;color:#1f2147;background:#fff;text-decoration:none;border-radius:999px;padding:8px 14px;font-weight:700';
    b.append(s, a);
    document.body.append(b);
    const pad = document.createElement('div');
    pad.style.height = '72px';
    document.body.append(pad);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bar);
  else bar();
})();
