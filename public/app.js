import { columnChart, barChart, donutChart, swatch } from './charts.js';
import { icon } from './icons.js';
import { avatar, avatarName, isPhoto, PHOTO_BGS, photoWithBg, photoBg, PEOPLE_KEYS, ANIMAL_KEYS } from './avatars.js';
import { deriveKey, newCredential } from './kdf.js';

// ---------------------------------------------------------------------------
// Tiny helpers
// ---------------------------------------------------------------------------
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
const raw = (s) => new Raw(s);
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ESC[c]);
const flat = (v) => (v == null || v === false ? '' : Array.isArray(v) ? v.map(flat).join('') : v instanceof Raw ? v.s : esc(v));
/** Tagged template that HTML-escapes every interpolation unless wrapped in raw()/html``. */
function html(strings, ...vals) {
  let out = strings[0];
  vals.forEach((v, i) => { out += flat(v) + strings[i + 1]; });
  return raw(out);
}

const state = { me: null, categories: [], methods: [], currencies: [], children: [], people: [], pendingCount: 0 };

/** An icon as markup that html`` won't escape. */
const I = (name, opts) => raw(icon(name, opts));
const CAT_ICON = {
  'Food & snacks': 'utensils', Transport: 'bus', School: 'book-open', Clothes: 'shirt', Entertainment: 'clapperboard',
  Gifts: 'gift', 'Hobbies & sport': 'volleyball', 'Tech & games': 'gamepad-2', Toiletries: 'spray-can', Other: 'receipt',
};
const catIcon = (c, opts) => I(CAT_ICON[c] || 'receipt', opts);
const STATUS = {
  pending: { label: 'Waiting', icon: 'hourglass' },
  approved: { label: 'Approved', icon: 'check' },
  paid: { label: 'Paid', icon: 'banknote' },
  rejected: { label: 'Not approved', icon: 'x' },
};
const pill = (s) => html`<span class="pill ${s}">${I(STATUS[s].icon, { size: 14 })}${STATUS[s].label}</span>`;

/** Family members' animal avatars. */
const personOf = (id) => (id === state.me?.id ? state.me : state.people.find((p) => p.id === id));
const av = (id, size = 36) => raw(avatar(personOf(id)?.avatar || 'bear', { size }));
const firstName = (n) => String(n || '').split(/\s+/)[0];
/** An empty-state block: a soft icon circle and a line of text. */
const emptyBlock = (name, text, extra = '') => html`<div class="big">${I(name, { size: 28 })}</div><p>${text}</p>${extra}`;
/** A page title with its icon. */
const pageTitle = (name, text) => html`<h1><span class="head-ico">${I(name, { size: 22 })}</span>${text}</h1>`;

const todayISO = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
};
const isoOf = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);

const homeCurrency = () => state.me?.family.currency || 'AUD';
/** Format an amount; in the family's home currency unless another currency code is given. */
function money(v, compact = false, currency = homeCurrency()) {
  const opts = { style: 'currency', currency };
  if (compact) Object.assign(opts, { maximumFractionDigits: v >= 100 || v === 0 ? 0 : 2, minimumFractionDigits: 0 });
  return new Intl.NumberFormat(undefined, opts).format(v);
}
/**
 * Format in a specific currency with its own sign (€, £, ¥…). A "$" is ambiguous (AUD? USD? NZD?),
 * so a foreign dollar currency shows its code instead ("USD 12.00").
 */
const displayFor = (currency) => {
  if (currency === homeCurrency()) return 'symbol';
  const sym = new Intl.NumberFormat(undefined, { style: 'currency', currency, currencyDisplay: 'narrowSymbol' })
    .formatToParts(0).find((p) => p.type === 'currency')?.value || '';
  return sym.includes('$') || /^[A-Z]{3}$/.test(sym) ? 'code' : 'narrowSymbol';
};
function inCurrency(v, currency) {
  return new Intl.NumberFormat(undefined, { style: 'currency', currency, currencyDisplay: displayFor(currency) }).format(v);
}
const currencySymbol = (currency = homeCurrency()) => {
  const parts = new Intl.NumberFormat(undefined, { style: 'currency', currency, currencyDisplay: displayFor(currency) }).formatToParts(0);
  return parts.find((p) => p.type === 'currency')?.value || currency;
};
const currencyDecimals = (currency) => new Intl.NumberFormat(undefined, { style: 'currency', currency }).resolvedOptions().maximumFractionDigits;
const currencyName = (code) => {
  try { return new Intl.DisplayNames(undefined, { type: 'currency' }).of(code); } catch { return code; }
};
const currencyOption = (code, selected) => html`<option value="${code}" ${raw(code === selected ? 'selected' : '')}>${code} · ${currencyName(code)}</option>`;
const isForeign = (e) => e.currency && e.currency !== homeCurrency();
/** "€5.00" for a claim made in another currency, else ''. */
const spentNote = (e) => (isForeign(e) ? inCurrency(e.original_amount, e.currency) : '');
const fmtRate = (r) => (r >= 100 ? r.toFixed(2) : r >= 1 ? r.toFixed(4) : r.toPrecision(4));
const fmtDate = (iso) => (iso ? new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const fmtMonth = (ym, long = false) => new Date(`${ym}-15T12:00:00`).toLocaleDateString(undefined, { month: 'short', ...(long ? { year: 'numeric' } : {}) });
const pct = (v) => (v == null ? '–' : `${Math.round(v * 100)}%`);

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  if (res.status === 401 && !url.startsWith('/api/login')) {
    state.me = null;
    go('/login');
    throw new Error('Please log in');
  }
  if (!res.ok) throw new Error(data?.error || `Request failed (${res.status})`);
  return data;
}
const GET = (u) => api('GET', u);
const POST = (u, b = {}) => api('POST', u, b);
const PATCH = (u, b) => api('PATCH', u, b);
const DEL = (u) => api('DELETE', u);
const PUT = (u, b) => api('PUT', u, b);

function toast(msg, kind = '') {
  const t = document.createElement('div');
  t.className = `toast ${kind}`;
  t.textContent = msg;
  $('#toasts').appendChild(t);
  setTimeout(() => t.remove(), kind === 'error' ? 5000 : 2800);
}
const fail = (err) => toast(err.message || String(err), 'error');

// Passwords are stretched here in the browser (see kdf.js); only the stretched key goes to the server.
const MIN_PASSWORD = { parent: 8, child: 4 };
function checkPassword(pw, role) {
  const min = MIN_PASSWORD[role] || 8;
  if (String(pw || '').length < min) throw new Error(`Password must be at least ${min} characters${role === 'child' ? ' (a 4-digit PIN is fine)' : ''}`);
  if (String(pw).length > 200) throw new Error('Password is too long');
}
async function loginKey(username, password) {
  const { salt, iterations } = await POST('/api/login/salt', { username });
  return deriveKey(password, salt, iterations);
}
const browserTimeZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Australia/Sydney'; } catch { return 'Australia/Sydney'; } };

/** Disable a button while an async action runs. */
async function busy(btn, fn) {
  if (btn) btn.disabled = true;
  try { return await fn(); } catch (e) { fail(e); return undefined; } finally { if (btn) btn.disabled = false; }
}

function modal(content, { onClose } = {}) {
  const back = document.createElement('div');
  back.className = 'modal-backdrop';
  back.innerHTML = `<div class="modal" role="dialog" aria-modal="true">${content}</div>`;
  const prevFocus = document.activeElement;
  const close = () => { back.remove(); document.removeEventListener('keydown', onKey); prevFocus?.focus?.(); onClose?.(); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  back.addEventListener('click', (e) => { if (e.target === back || e.target.closest('[data-close]')) close(); });
  document.addEventListener('keydown', onKey);
  document.body.appendChild(back);
  ($('input, select, textarea, button:not(.close)', back) || $('.modal', back)).focus();
  return { root: $('.modal', back), close };
}
const modalHead = (title) => html`<div class="modal-head"><h2>${title}</h2><button class="close" data-close aria-label="Close">×</button></div>`;

function confirmBox(message, { ok = 'Yes', danger = false } = {}) {
  return new Promise((resolve) => {
    let answered = false;
    const m = modal(`${modalHead('Are you sure?')}<p>${esc(message)}</p>
      <div class="row"><button class="btn ${danger ? 'danger solid' : 'primary'}" data-ok>${esc(ok)}</button>
      <button class="btn" data-close>Cancel</button></div>`, { onClose: () => { if (!answered) resolve(false); } });
    $('[data-ok]', m.root).addEventListener('click', () => { answered = true; m.close(); resolve(true); });
  });
}

/** Shrink a photo to a sensible size before uploading. */
function readReceipt(file) {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) { reject(new Error('Please choose a photo or image')); return; }
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const max = 1600;
      const scale = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * scale);
      c.height = Math.round(img.height * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', 0.82));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("Couldn't read that image")); };
    img.src = url;
  });
}

// ---------------------------------------------------------------------------
// Push notifications
// ---------------------------------------------------------------------------
const push = {
  supported: 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window,
  isIOS: /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1),
  standalone: matchMedia('(display-mode: standalone)').matches || navigator.standalone === true,
};
const b64urlToBytes = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));

async function pushSubscription() {
  if (!push.supported) return null;
  const reg = await navigator.serviceWorker.getRegistration();
  return reg ? reg.pushManager.getSubscription() : null;
}

/** Ask permission, subscribe this device and register it with the server. */
async function enablePush() {
  if (!push.supported) {
    throw new Error(push.isIOS && !push.standalone
      ? 'On iPhone/iPad, first add the Wheatley App to your Home Screen (Share → Add to Home Screen), then open it from there.'
      : "This browser can't do notifications.");
  }
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error(permission === 'denied'
      ? 'Notifications are blocked for this site. Allow them in your browser or phone settings, then try again.'
      : 'Notifications were not switched on.');
  }
  const { publicKey } = await GET('/api/push/config');
  const reg = await navigator.serviceWorker.ready;
  const key = b64urlToBytes(publicKey);
  let sub = await reg.pushManager.getSubscription();
  const sameKey = (a, b) => a && a.byteLength === b.byteLength && new Uint8Array(a).every((v, i) => v === b[i]);
  if (sub && !sameKey(sub.options?.applicationServerKey, key)) { await sub.unsubscribe(); sub = null; }
  if (!sub) {
    try {
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    } catch (err) {
      throw new Error(`This browser wouldn't set up notifications. If it's a private/incognito window, try a normal one. (${err.message})`);
    }
  }
  await POST('/api/push/subscribe', { subscription: sub.toJSON() });
  localStorage.removeItem('bod_push_dismissed');
}

async function disablePush() {
  const sub = await pushSubscription();
  if (!sub) return;
  await POST('/api/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => {});
  await sub.unsubscribe();
}

/** After login, make sure this device's subscription belongs to whoever is logged in now. */
async function syncPush() {
  if (!push.supported || Notification.permission !== 'granted') return;
  const sub = await pushSubscription().catch(() => null);
  if (sub) await POST('/api/push/subscribe', { subscription: sub.toJSON() }).catch(() => {});
}

/** A dismissible prompt to switch notifications on, shown on the home screens. */
function pushBanner() {
  if (localStorage.getItem('bod_push_dismissed')) return '';
  const parent = state.me.role === 'parent';
  const why = parent ? 'Get a ping when a claim comes in, plus reminders about what you still owe.'
    : 'Get a ping when your claims are approved and when you get paid.';
  if (push.isIOS && !push.standalone) {
    return html`<div class="banner" id="push-banner"><span class="banner-icon">${I('bell')}</span>
      <div class="grow"><b>Want notifications?</b> ${why}<br><span class="small">On iPhone/iPad: tap <b>Share</b> → <b>Add to Home Screen</b>, then open the Wheatley App from your Home Screen.</span></div>
      <button class="close" data-dismiss-push aria-label="Dismiss">×</button></div>`;
  }
  if (!push.supported || Notification.permission !== 'default') return '';
  return html`<div class="banner" id="push-banner"><span class="banner-icon">${I('bell')}</span>
    <div class="grow"><b>Turn on notifications?</b> ${why}</div>
    <button class="btn primary small" data-enable-push>Turn on</button>
    <button class="close" data-dismiss-push aria-label="Dismiss">×</button></div>`;
}
function wirePushBanner(root) {
  root.addEventListener('click', async (e) => {
    if (e.target.closest('[data-dismiss-push]')) {
      localStorage.setItem('bod_push_dismissed', '1');
      $('#push-banner')?.remove();
    }
    const btn = e.target.closest('[data-enable-push]');
    if (btn) {
      await busy(btn, async () => {
        await enablePush();
        $('#push-banner')?.remove();
        toast('Notifications are on');
      });
    }
  });
}

const LOGO = `<svg viewBox="0 0 64 64" aria-hidden="true"><path d="M7 29 32 8l25 21" fill="none" stroke="currentColor" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/><path d="M44 12h6v10" fill="none" stroke="currentColor" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/><path d="M12 31v10M52 31v10" stroke="currentColor" stroke-width="5" stroke-linecap="round"/><circle cx="21" cy="31" r="4.6" fill="currentColor"/><path d="M13.5 50.5c0-6.8 3.4-10.5 7.5-10.5s7.5 3.7 7.5 10.5z" fill="currentColor"/><circle cx="43" cy="31" r="4.6" fill="#ec4f9c"/><path d="M35.5 50.5c0-6.8 3.4-10.5 7.5-10.5s7.5 3.7 7.5 10.5z" fill="#ec4f9c"/><circle cx="27.6" cy="38.2" r="3.6" fill="#f59ac2" stroke="#fff" stroke-width="1.2"/><path d="M21.6 51c0-5.3 2.6-8 6-8s6 2.7 6 8z" fill="#f59ac2" stroke="#fff" stroke-width="1.2" stroke-linejoin="round"/><circle cx="36.4" cy="38.2" r="3.6" fill="#9b7bf0" stroke="#fff" stroke-width="1.2"/><path d="M30.4 51c0-5.3 2.6-8 6-8s6 2.7 6 8z" fill="#9b7bf0" stroke="#fff" stroke-width="1.2" stroke-linejoin="round"/><path d="M9 55q23 -8 46 0" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round"/></svg>`;

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------
const go = (path) => { if (location.hash !== `#${path}`) location.hash = path; else render(); };
const currentPath = () => location.hash.replace(/^#/, '') || '/';

const ROUTES = [
  { re: /^\/login$/, view: viewLogin, public: true },
  { re: /^\/setup$/, view: viewSetup, public: true },
  { re: /^\/home$/, view: viewHome },
  { re: /^\/mine$/, view: viewKidHome, role: 'child' },
  { re: /^\/new$/, view: () => viewClaimForm() },
  { re: /^\/claims\/(\d+)\/edit$/, view: (id) => viewClaimForm(Number(id)) },
  { re: /^\/review$/, view: viewReview, role: 'parent' },
  { re: /^\/pay$/, view: viewPay, role: 'parent' },
  { re: /^\/claims$/, view: viewAllClaims, role: 'parent' },
  { re: /^\/payments$/, view: viewPayments },
  { re: /^\/insights$/, view: viewInsights },
  { re: /^\/family$/, view: viewFamily, role: 'parent' },
  { re: /^\/taxi$/, view: viewTaxi },
  { re: /^\/cabana$/, view: viewCabana },
  { re: /^\/driving$/, view: viewDriving },
  { re: /^\/bookings(?:\/(taxi|cabana))?$/, view: (tab) => go(`/${tab || 'taxi'}`) },
  { re: /^\/shopping$/, view: viewShopping },
  { re: /^\/account$/, view: viewAccount },
  { re: /^\/trips$/, view: viewTrips, role: 'parent' },
  { re: /^\/holidays$/, view: viewHolidays },
];

// Renders run one at a time; a navigation during a render queues one more pass, so the
// page on screen always matches the latest URL even if an earlier view loaded slowly.
let rendering = null;
let renderAgain = false;
function render() {
  if (rendering) { renderAgain = true; return rendering; }
  rendering = (async () => {
    try {
      do { renderAgain = false; await renderOnce(); } while (renderAgain);
    } finally { rendering = null; }
  })();
  return rendering;
}

let renderSeq = 0;
async function renderOnce() {
  const seq = ++renderSeq;
  const path = currentPath();
  const route = ROUTES.find((r) => r.re.test(path));
  if (!route || (route.role && state.me?.role !== route.role)) {
    go(state.me ? '/home' : '/login');
    return;
  }
  if (!route.public && !state.me) { go('/login'); return; }
  if (route.public && state.me) { go('/'); return; }
  await renderChrome(path);
  if (seq !== renderSeq) return;
  // A fresh <main> for every page, so event listeners from the previous page don't pile up.
  const main = $('#main').cloneNode(false);
  $('#main').replaceWith(main);
  try {
    await route.view(...path.match(route.re).slice(1));
  } catch (e) {
    if (seq === renderSeq && e.message !== 'Please log in') main.innerHTML = html`<div class="card empty">${emptyBlock('circle-alert', e.message)}</div>`.s;
  }
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', render);

async function refreshMeta() {
  const [counts, people, bal] = await Promise.all([
    state.me ? GET('/api/counts').catch(() => ({})) : {},
    GET('/api/people').catch(() => state.people),
    state.me?.role === 'parent' ? GET('/api/balances') : null,
  ]);
  if (bal) {
    state.children = bal;
    state.pendingCount = bal.reduce((s, b) => s + b.pending_count, 0);
  }
  state.people = people || [];
  // Lift requests and late checkouts waiting for a parent; shopping items waiting for whoever runs the list.
  state.pendingTaxi = counts.taxi || 0;
  state.pendingCabana = counts.cabana || 0;
  if (state.me?.role === 'parent' && counts.claims !== undefined) state.pendingCount = counts.claims;
  state.pendingShopping = counts.shopping || 0;
  state.pendingDriving = counts.driving || 0;
}

async function renderChrome(path) {
  const chrome = $('#chrome');
  if (!state.me) { chrome.innerHTML = ''; return; }
  await refreshMeta().catch(() => {});
  const me = state.me;
  const parent = me.role === 'parent';
  // Expenses pages share one bottom button and get their own row of buttons at the top.
  const expenseTabs = parent
    ? [['/review', 'inbox', 'To review', state.pendingCount, 'Review'], ['/pay', 'hand-coins', 'Pay up', 0, 'Pay'], ['/claims', 'receipt', 'All claims', 0, 'Claims'],
      ['/payments', 'wallet', 'Payments', 0, 'Paid'], ['/insights', 'chart-column', 'Stats', 0, 'Stats']]
    : [['/mine', 'receipt', 'My claims', 0, 'Claims'], ['/new', 'plus', 'New claim', 0, 'New'], ['/payments', 'wallet', 'Payments', 0, 'Paid'],
      ['/insights', 'chart-column', 'My spending', 0, 'Spending']];
  const inExpenses = /^\/(review|pay|claims|payments|insights|mine|new)(\/|$)/.test(path);
  if (inExpenses) state.lastExpense = path;
  const current = (href) => path === href || path.startsWith(`${href}/`) || (href === '/claims' && /^\/claims\/\d+\/edit$/.test(path) && parent)
    || (href === '/mine' && /^\/claims\/\d+\/edit$/.test(path) && !parent) || (href === '/claims' && path === '/new' && parent);
  const sec = sectionOf(path);
  document.body.dataset.section = sec ? Object.keys(SECTIONS).find((k) => SECTIONS[k] === sec) : 'home';
  const badge = (n) => (n ? html`<span class="badge" aria-label="${n} waiting">${n}</span>` : '');
  const meLink = html`<a class="me-link ${path === '/account' ? 'on' : ''}" href="#/account" title="My account, avatar and notifications">
        <span class="name">${firstName(me.name)}</span>${raw(avatar(me.avatar, { size: 38, label: `${me.name}: my account` }))}</a>`;
  chrome.innerHTML = html`
    <header class="topbar"><div class="topbar-inner">
      ${sec ? html`<a class="home-btn" href="#/home" aria-label="Back to the Wheatley App home">${I('house', { size: 20 })}<span>Home</span></a>
        <span class="section-name ${sec.tone}"><span class="section-ico${sec.logo ? ' has-logo' : ''}">${sec.logo ? raw(sec.logo) : I(sec.icon, { size: 18 })}</span>${sec.short || sec.name}</span>`
        : html`<a class="logo" href="#/home">${raw(LOGO)}<span>Wheatley App<small>${me.family.name}</small></span></a>`}
      <span class="spacer"></span>
      ${meLink}
    </div></header>
    ${inExpenses ? html`<nav class="tabs" aria-label="Bank of Dad"><div class="tabs-inner">
      ${expenseTabs.map(([href, ico, label, count, short]) => html`<a href="#${href}" ${raw(current(href) ? 'aria-current="page"' : '')}>
        ${I(ico, { size: 18 })}<span class="lbl">${label}</span><span class="lbl-short" aria-hidden="true">${short || label}</span>${badge(count)}</a>`)}
    </div></nav>` : ''}`.s;
}

// The original Bank of Dad logo: a gold bank building on pink.
const BANK_LOGO = '<svg viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" rx="14" fill="#be185d"/><path d="M32 11 10 23v4h44v-4L32 11Z" fill="#c99a2e"/><circle cx="32" cy="20" r="3" fill="#be185d"/><g fill="#fff"><rect x="15" y="30" width="6" height="17" rx="1.5"/><rect x="29" y="30" width="6" height="17" rx="1.5"/><rect x="43" y="30" width="6" height="17" rx="1.5"/></g><rect x="10" y="49" width="44" height="5" rx="1.5" fill="#c99a2e"/></svg>';
// Dad's Taxi: yellow cab sign with a steering wheel and checker strip.
const TAXI_LOGO = '<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><defs><clipPath id="dtq"><rect width="64" height="64" rx="14"/></clipPath></defs><g clip-path="url(#dtq)"><rect width="64" height="64" fill="#f2b51d"/><rect y="50" width="64" height="14" fill="#fff"/><g fill="#1d2228"><rect x="0" y="50" width="8" height="7"/><rect x="16" y="50" width="8" height="7"/><rect x="32" y="50" width="8" height="7"/><rect x="48" y="50" width="8" height="7"/><rect x="8" y="57" width="8" height="7"/><rect x="24" y="57" width="8" height="7"/><rect x="40" y="57" width="8" height="7"/><rect x="56" y="57" width="8" height="7"/><rect y="45.5" width="64" height="2.6"/><path d="M26.2 9.2q5.8-2.4 11.6 0l-.6 1.9q-2.4-.6-3.3.6l-.9 4.9h-2l-.9-4.9q-.9-1.2-3.3-.6z"/><path d="M14.73 29.50L9.73 29.50L9.73 28L10.85 27.73L10.85 20.62L9.73 20.34L9.73 18.84L14.73 18.84Q16.17 18.84 17.28 19.51Q18.40 20.18 19.03 21.36Q19.66 22.54 19.66 24.09L19.66 24.26Q19.66 25.80 19.03 26.98Q18.40 28.17 17.28 28.83Q16.17 29.50 14.73 29.50M13.42 20.79L13.42 27.55L14.59 27.55Q15.41 27.55 15.96 27.14Q16.51 26.73 16.79 25.99Q17.07 25.24 17.07 24.26L17.07 24.08Q17.07 23.09 16.79 22.35Q16.51 21.61 15.96 21.20Q15.41 20.79 14.59 20.79L13.42 20.79M23.97 29.50L19.98 29.50L19.98 28L20.72 27.89L23.90 18.84L26.69 18.84L29.87 27.89L30.62 28L30.62 29.50L26.64 29.50L26.64 28L27.33 27.87L27.01 26.71L23.58 26.71L23.27 27.87L23.97 28L23.97 29.50M25.13 21.71L24.12 24.91L26.46 24.91L25.42 21.68L25.30 21.30L25.26 21.30L25.13 21.71M36.08 29.50L31.08 29.50L31.08 28L32.20 27.73L32.20 20.62L31.08 20.34L31.08 18.84L36.08 18.84Q37.52 18.84 38.63 19.51Q39.75 20.18 40.38 21.36Q41.01 22.54 41.01 24.09L41.01 24.26Q41.01 25.80 40.38 26.98Q39.75 28.17 38.63 28.83Q37.52 29.50 36.08 29.50M34.77 20.79L34.77 27.55L35.94 27.55Q36.76 27.55 37.31 27.14Q37.86 26.73 38.14 25.99Q38.42 25.24 38.42 24.26L38.42 24.08Q38.42 23.09 38.14 22.35Q37.86 21.61 37.31 21.20Q36.76 20.79 35.94 20.79L34.77 20.79M43.25 22.40L42.05 21.80Q42.30 21.30 42.44 20.76Q42.58 20.21 42.58 19.49L42.58 18.07L44.59 18.07L44.59 19.50Q44.59 19.99 44.40 20.54Q44.21 21.08 43.91 21.57Q43.61 22.06 43.25 22.40M50.20 29.65Q48.90 29.65 47.89 29.40Q46.88 29.16 45.88 28.47L45.88 25.70L47.86 25.70L48.08 27.12Q48.31 27.38 48.91 27.56Q49.50 27.74 50.20 27.74Q50.70 27.74 51.02 27.62Q51.35 27.50 51.52 27.27Q51.69 27.03 51.69 26.70Q51.69 26.39 51.53 26.14Q51.38 25.89 51.02 25.67Q50.66 25.44 50.05 25.21Q48.68 24.77 47.80 24.31Q46.92 23.86 46.49 23.24Q46.07 22.62 46.07 21.69Q46.07 20.81 46.57 20.14Q47.08 19.48 47.96 19.10Q48.85 18.72 49.99 18.70Q51.30 18.67 52.30 18.96Q53.30 19.25 54.07 19.83L54.07 22.40L52.17 22.40L51.87 20.97Q51.62 20.85 51.16 20.75Q50.70 20.65 50.18 20.65Q49.73 20.65 49.38 20.76Q49.03 20.88 48.83 21.11Q48.63 21.35 48.63 21.70Q48.63 21.99 48.80 22.21Q48.97 22.43 49.39 22.66Q49.82 22.88 50.58 23.17Q52.39 23.71 53.34 24.51Q54.28 25.31 54.28 26.69Q54.28 27.63 53.76 28.30Q53.25 28.96 52.34 29.31Q51.42 29.65 50.20 29.65"/><path d="M21.23 42.50L16.44 42.50L16.44 41L17.55 40.76L17.55 33.83L15.90 33.83L15.84 34.98L13.89 34.98L13.89 31.84L23.80 31.84L23.80 34.98L21.84 34.98L21.78 33.83L20.12 33.83L20.12 40.76L21.23 41L21.23 42.50M27 42.50L23.01 42.50L23.01 41L23.76 40.89L26.94 31.84L29.72 31.84L32.91 40.89L33.66 41L33.66 42.50L29.67 42.50L29.67 41L30.37 40.87L30.04 39.71L26.62 39.71L26.31 40.87L27 41L27 42.50M28.17 34.71L27.16 37.91L29.50 37.91L28.46 34.68L28.34 34.30L28.29 34.30L28.17 34.71M38.39 42.50L33.88 42.50L33.88 41L34.83 40.81L37.66 37.30L34.95 33.54L34.13 33.34L34.13 31.84L38.74 31.84L38.74 33.34L37.71 33.44L39.22 35.56L40.79 33.44L39.81 33.34L39.81 31.84L44.31 31.84L44.31 33.34L43.39 33.54L40.76 36.99L43.73 40.80L44.79 41L44.79 42.50L40.04 42.50L40.04 41L40.89 40.91L39.25 38.67L37.54 40.91L38.39 41L38.39 42.50M49.92 42.50L45.14 42.50L45.14 41L46.25 40.76L46.25 33.58L45.14 33.34L45.14 31.84L49.92 31.84L49.92 33.34L48.81 33.58L48.81 40.76L49.92 41"/></g><circle cx="32" cy="10.5" r="6.2" fill="none" stroke="#1d2228" stroke-width="2.4"/><circle cx="32" cy="10.8" r="1.3" fill="#f2b51d"/></g></svg>';
// Holidays: a plane over the beach. Shopping: a trolley full of groceries. Cabana: our own cabana, fairy lights and all.
const HOLIDAY_LOGO = '<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><defs><clipPath id="holc"><rect width="64" height="64" rx="14"/></clipPath><linearGradient id="holsky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2b8ae0"/><stop offset="1" stop-color="#7cc7f5"/></linearGradient></defs><g clip-path="url(#holc)"><rect width="64" height="64" fill="url(#holsky)"/> <circle cx="49" cy="15" r="8" fill="#ffd23f"/><circle cx="49" cy="15" r="11.5" fill="#ffd23f" opacity=".25"/> <path d="M6 22c3-3 7-3 9 0 2-2 6-2 7 1H4c0-1 1-1.5 2-1z" fill="#fff" opacity=".9"/> <path d="M0 46q8-3 16 0t16 0 16 0 16 0V64H0z" fill="#1667b8"/> <path d="M0 50q8-3 16 0t16 0 16 0 16 0" fill="none" stroke="#fff" stroke-width="1.2" opacity=".55"/> <path d="M0 56q20-6 40-1t24 1V64H0z" fill="#f6d79a"/> <path d="M4 40q10-4 18-9" fill="none" stroke="#fff" stroke-width="1.6" stroke-dasharray="2.2 2.6" stroke-linecap="round" opacity=".9"/> <g transform="translate(34 27) rotate(-28)" fill="#fff"> <path d="M-13 0q0-2.4 3-2.4h17q5 0 6.5 2.4-1.5 2.4-6.5 2.4h-17q-3 0-3-2.4z"/> <path d="M-2-2 4-13h3.2L4.5-2z"/><path d="M-2 2 4 13h3.2L4.5 2z"/> <path d="M-12-2-15-8h2.4l4 6z"/><path d="M-12 2-15 7h2.4l4-5z"/> <circle cx="9.5" cy="-.6" r=".9" fill="#2b8ae0"/><circle cx="6.5" cy="-.6" r=".9" fill="#2b8ae0"/><circle cx="3.5" cy="-.6" r=".9" fill="#2b8ae0"/> </g></g></svg>';
const SHOP_LOGO = '<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><defs><clipPath id="shpc"><rect width="64" height="64" rx="14"/></clipPath><linearGradient id="shpbg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#b78cf2"/><stop offset="1" stop-color="#7c4ddb"/></linearGradient></defs><g clip-path="url(#shpc)"><rect width="64" height="64" fill="url(#shpbg)"/> <path d="M50 9.5c-1.7-2.6-6-1.6-6 1.5 0 2.6 4 5 6 6.5 2-1.5 6-3.9 6-6.5 0-3.1-4.3-4.1-6-1.5z" fill="#ff5c8a"/> <rect x="20" y="13" width="5" height="18" rx="2.5" fill="#e9b26b" transform="rotate(-14 22 22)"/> <path d="M19 14.5l2.5 1M18.6 18l2.5 1M18.3 21.5l2.5 1" stroke="#c98a3d" stroke-width="1" transform="rotate(-14 22 22)"/> <path d="M38 14c4 3 3 12 0 17l-3-1c2-5 2-11 0-15z" fill="#ff8a1f"/><path d="M38 14l2-4M38 14l-1-4.5M38 14l3.5-2" stroke="#2fa84f" stroke-width="1.8" stroke-linecap="round"/> <circle cx="31" cy="25" r="5.2" fill="#e8343f"/><path d="M31 20c.3-2 1.5-3 3-3.2" stroke="#5a3a1a" stroke-width="1.1" fill="none"/><ellipse cx="33.6" cy="18.4" rx="2.2" ry="1.1" fill="#2fa84f" transform="rotate(-25 33.6 18.4)"/> <circle cx="42.5" cy="27" r="4.2" fill="#ffd23f"/><circle cx="24.5" cy="28.5" r="3.6" fill="#47b25b"/> <path d="M7 18h6l5 22h28l4-14" fill="none" stroke="#fff" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/> <path d="M15.5 29h34" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/> <path d="M16.5 30.5h32.5l-3 9.5H18.6z" fill="#ff5c8a"/> <path d="M23 31v8M29 31v8M35 31v8M41 31v8" stroke="#fff" stroke-width="1.3" opacity=".7"/> <circle cx="21" cy="48" r="4" fill="#2a1a4d" stroke="#fff" stroke-width="2"/><circle cx="43" cy="48" r="4" fill="#2a1a4d" stroke="#fff" stroke-width="2"/></g></svg>';
const CABANA_LOGO = '<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><defs><clipPath id="cabc"><rect width="64" height="64" rx="14"/></clipPath><linearGradient id="cabsky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3d8fe0"/><stop offset="1" stop-color="#9fd3f7"/></linearGradient></defs><g clip-path="url(#cabc)"> <rect width="64" height="64" fill="url(#cabsky)"/> <g fill="#3f8a3a"><circle cx="8" cy="9" r="9"/><circle cx="20" cy="4" r="8"/><circle cx="44" cy="3" r="8"/><circle cx="57" cy="9" r="9"/></g> <g fill="#2f7330"><circle cx="2" cy="20" r="7"/><circle cx="63" cy="21" r="7"/></g> <path d="M57 44q-1-12 1-21" stroke="#8a6a3b" stroke-width="1.8" fill="none" stroke-linecap="round"/><g fill="#2c9a45"><ellipse cx="53" cy="23" rx="5.5" ry="2" transform="rotate(25 53 23)"/><ellipse cx="63" cy="23" rx="5.5" ry="2" transform="rotate(-25 63 23)"/><ellipse cx="54" cy="19" rx="5.5" ry="2" transform="rotate(-30 54 19)"/><ellipse cx="62" cy="19" rx="5.5" ry="2" transform="rotate(30 62 19)"/><ellipse cx="58" cy="17" rx="5.5" ry="2" transform="rotate(90 58 17)"/></g> <path d="M5 44q1-10 0-16" stroke="#8a6a3b" stroke-width="1.8" fill="none" stroke-linecap="round"/><g fill="#2c9a45"><ellipse cx="0" cy="28" rx="5.5" ry="2" transform="rotate(25 0 28)"/><ellipse cx="10" cy="28" rx="5.5" ry="2" transform="rotate(-25 10 28)"/><ellipse cx="1" cy="24" rx="5.5" ry="2" transform="rotate(-30 1 24)"/><ellipse cx="9" cy="24" rx="5.5" ry="2" transform="rotate(30 9 24)"/><ellipse cx="5" cy="22" rx="5.5" ry="2" transform="rotate(90 5 22)"/></g> <rect y="50" width="64" height="14" fill="#cfd3d6"/><path d="M0 55h64M0 60h64M14 50v5M34 50v5M54 50v5M24 55v5M44 55v5M8 60v4M30 60v4M50 60v4" stroke="#b5babe" stroke-width=".7"/> <g transform="translate(32 51) scale(1.12) translate(-32 -51)"><rect x="10" y="47" width="44" height="4" fill="#6b7275"/><path d="M13 47v4M17 47v4M21 47v4M25 47v4M29 47v4M33 47v4M37 47v4M41 47v4M45 47v4M49 47v4" stroke="#575d60" stroke-width=".6"/> <rect x="15" y="27" width="34" height="20" fill="#eef1f2"/> <path d="M15 31h34M15 35h34M15 39h34M15 43h34" stroke="#d5dadd" stroke-width=".7"/> <path d="M32 13 8 28.5h4L32 16l20 12.5h4z" fill="#f8f9fa" stroke="#c9ced2" stroke-width=".6"/> <path d="M32 16 12 28.5h40z" fill="#dfe4e7"/><path d="M32 16v12.5M22 22.3l2 6.2M42 22.3l-2 6.2" stroke="#c9ced2" stroke-width=".8"/> <rect x="11" y="28" width="2.4" height="19" fill="#f8f9fa" stroke="#c9ced2" stroke-width=".5"/><rect x="50.6" y="28" width="2.4" height="19" fill="#f8f9fa" stroke="#c9ced2" stroke-width=".5"/> <rect x="19" y="29.5" width="8" height="17.5" fill="#fff" stroke="#c9ced2" stroke-width=".5"/><rect x="20.4" y="31" width="5.2" height="14.5" fill="#43515a"/><path d="M21 32l3 3" stroke="#8aa3b3" stroke-width=".8"/><circle cx="25.9" cy="39" r=".6" fill="#9aa3a8"/> <rect x="31" y="29.5" width="11" height="10" fill="#fff" stroke="#c9ced2" stroke-width=".5"/><rect x="32.2" y="30.7" width="8.6" height="7.6" fill="#43515a"/><path d="M36.5 30.7v7.6M32.2 34.5h8.6" stroke="#fff" stroke-width="1"/><path d="M33 31.5l2 2" stroke="#8aa3b3" stroke-width=".7"/> <rect x="42" y="39" width="7" height="8" rx=".5" fill="#a85f2c"/><path d="M42 43h7M45.5 39v8" stroke="#7c4320" stroke-width=".6"/><ellipse cx="46" cy="38.2" rx="1.5" ry="1" fill="#b97a4b"/><path d="M45.3 37.5l-.3-1.6M46 37.4l.2-1.6" stroke="#b97a4b" stroke-width=".7" stroke-linecap="round"/> <path d="M14.5 45q2-4 4-.5" fill="#4b9a46"/><ellipse cx="16.2" cy="46.4" rx="1.8" ry="1.2" fill="#fff" stroke="#c9ced2" stroke-width=".4"/> <rect x="20" y="46.3" width="6" height="1" rx=".4" fill="#b2825a"/> <g fill="#ffd84d"><circle cx="30.3" cy="15.2" r=".75"/><circle cx="26.9" cy="17.4" r=".75"/><circle cx="23.4" cy="19.6" r=".75"/><circle cx="20.0" cy="21.9" r=".75"/><circle cx="16.6" cy="24.1" r=".75"/><circle cx="13.1" cy="26.3" r=".75"/><circle cx="9.7" cy="28.5" r=".75"/><circle cx="33.7" cy="15.2" r=".75"/><circle cx="37.1" cy="17.4" r=".75"/><circle cx="40.6" cy="19.6" r=".75"/><circle cx="44.0" cy="21.9" r=".75"/><circle cx="47.4" cy="24.1" r=".75"/><circle cx="50.9" cy="26.3" r=".75"/><circle cx="54.3" cy="28.5" r=".75"/></g></g> </g></svg>';
// A learner's L plate: black L on yellow.
const L_PLATE = '<svg viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" rx="14" fill="#ffd400"/><rect x="6" y="6" width="52" height="52" rx="9" fill="none" stroke="#1a1a1a" stroke-width="2.5"/><path d="M23 14h9v27h13v8H23z" fill="#1a1a1a"/></svg>';
// The sections of the Wheatley App, as the Home page shows them.
const SECTIONS = {
  bank: { name: 'Bank of Dad', icon: 'piggy-bank', tone: 'pink', logo: BANK_LOGO },
  taxi: { name: 'Dad’s Taxi', icon: 'car-taxi-front', tone: 'peach', logo: TAXI_LOGO },
  shopping: { name: 'Mum’s Shopping List', icon: 'shopping-cart', tone: 'lilac', logo: SHOP_LOGO },
  cabana: { name: 'The Cabana', icon: 'tree-palm', tone: 'blue', logo: CABANA_LOGO },
  driving: { name: 'Mum & Dad’s Driving School', short: 'Driving School', icon: 'car', tone: 'peach', logo: L_PLATE },
  holidays: { name: 'Holidays', icon: 'plane', tone: 'mint', logo: HOLIDAY_LOGO },
  family: { name: 'Family & settings', icon: 'users', tone: 'lilac' },
  account: { name: 'My account', icon: 'user-round', tone: 'pink' },
};
function sectionOf(path) {
  if (/^\/(review|pay|claims|payments|insights|mine|new)(\/|$)/.test(path)) return SECTIONS.bank;
  const key = { '/taxi': 'taxi', '/shopping': 'shopping', '/cabana': 'cabana', '/driving': 'driving', '/holidays': 'holidays', '/trips': 'holidays', '/family': 'family', '/account': 'account' }[path];
  return key ? SECTIONS[key] : null;
}

async function logout() {
  const sub = await pushSubscription().catch(() => null);
  if (sub) await POST('/api/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => {});
  await POST('/api/logout').catch(() => {});
  state.me = null;
  go('/login');
}

// ---------------------------------------------------------------------------
// Home
// ---------------------------------------------------------------------------
const ACTIVITY = {
  claim: ['receipt', (a) => html`<b>${a.name}</b> claimed ${money(a.amount)} for ${a.what}`],
  approved: ['check', (a) => html`<b>${a.name}</b> approved ${a.other ? html`${a.other}’s ` : ''}${a.what} (${money(a.amount)})`],
  declined: ['x', (a) => html`<b>${a.name}</b> declined ${a.other ? html`${a.other}’s ` : ''}${a.what}`],
  payment: ['banknote', (a) => html`<b>${a.name}</b> paid ${a.other || ''} ${money(a.amount)} by ${a.what.toLowerCase()}`],
  shopping: ['shopping-cart', (a) => html`<b>${a.name}</b> added ${a.what}${a.other ? html` × ${a.other}` : ''} to the shopping list`],
  lift: ['car-taxi-front', (a) => html`<b>${a.name}</b> booked a lift${a.other && a.other !== a.name ? html` for ${a.other}` : ''}: ${a.what}`],
  cabana: ['tree-palm', (a) => html`<b>${a.name}</b> booked the Cabana${a.other && a.other !== a.name ? html` for ${a.other}` : ''} from ${fmtDay(a.what)}`],
};
const ACTIVITY_LINK = { claim: '/claims', approved: '/claims', declined: '/claims', payment: '/payments', shopping: '/shopping', lift: '/taxi', cabana: '/cabana' };

function ago(iso) {
  const mins = Math.round((Date.now() - Date.parse(iso)) / 6e4);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? 'yesterday' : `${days} days ago`;
}

async function viewHome() {
  const parent = state.me.role === 'parent';
  const [activity, shopping, bal] = await Promise.all([
    GET('/api/activity').catch(() => []),
    GET('/api/shopping').catch(() => []),
    parent ? state.children : GET('/api/balances').then((b) => b[0]),
  ]);
  const onList = shopping.filter((i) => i.status === 'included').length;
  const hour = new Date().getHours();
  const hello = hour < 12 ? 'Good morning' : hour < 18 ? 'Hi' : 'Good evening';
  const owed = parent ? bal.reduce((s, b) => s + b.owed, 0) : bal?.owed || 0;
  const [trips, drv] = await Promise.all([GET('/api/trips').catch(() => []), parent ? null : GET('/api/driving').catch(() => null)]);
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const bankLine = parent
    ? [state.pendingCount ? plural(state.pendingCount, 'claim to approve', 'claims to approve') : 'No claims waiting', owed ? `${money(owed, true)} owed to the kids` : '']
    : [owed ? `${money(owed, true)} owed to you` : 'Nothing owed right now', bal?.pending_count ? plural(bal.pending_count, 'claim waiting', 'claims waiting') : ''];
  const items = [
    ['/' + (parent ? 'review' : 'mine'), SECTIONS.bank, bankLine, parent ? state.pendingCount : 0],
    ['/taxi', SECTIONS.taxi, [state.pendingTaxi ? plural(state.pendingTaxi, 'lift request', 'lift requests') : (parent ? 'No lift requests' : 'Ask Dad for a lift')], parent ? state.pendingTaxi : 0],
    ['/shopping', SECTIONS.shopping, [plural(onList, 'item on the list', 'items on the list'),
      state.pendingShopping ? `${state.pendingShopping} waiting for ${state.me.shopping.can_decide ? 'you' : firstName(state.me.shopping.approver_name) || 'a parent'}` : ''], state.me.shopping.can_decide ? state.pendingShopping : 0],
    ['/cabana', SECTIONS.cabana, [state.pendingCabana ? plural(state.pendingCabana, 'late checkout request', 'late checkout requests') : 'Book a night'], parent ? state.pendingCabana : 0],
    ['/driving', SECTIONS.driving, parent
      ? [state.pendingDriving ? `${state.pendingDriving} waiting for you` : 'Lessons and the learner logbook']
      : [!drv?.totals[0] ? 'Book a lesson' : drv.totals[0].can_drive || drv.totals[0].minutes ? `${hoursOf(drv.totals[0].minutes)} of ${hoursOf(drv.target.minutes)} logged`
        : drv.totals[0].lessons_from ? `Lessons from ${fmtLongDate(drv.totals[0].lessons_from)}` : 'Lessons from your 16th birthday'], parent ? state.pendingDriving : 0],
    ['/holidays', SECTIONS.holidays, [trips.length ? trips.map((t) => t.name).join(', ') : 'No trips yet'], 0],
    ...(parent ? [['/family', SECTIONS.family, ['People, logins and settings'], 0]] : []),
  ];
  const sectionTiles = items.map(([href, sec, lines, count]) => html`<a class="app-tile ${sec.tone}" href="#${href}">
      <span class="app-ico${sec.logo ? ' has-logo' : ''}">${sec.logo ? raw(sec.logo) : I(sec.icon, { size: 30 })}${count ? html`<span class="badge" aria-label="${count} waiting">${count}</span>` : ''}</span>
      <span class="app-text"><strong>${sec.name}</strong>${lines.filter(Boolean).map((l) => html`<span>${l}</span>`)}</span>
    </a>`);
  const others = state.people.filter((p) => p.id !== state.me.id);
  $('#main').innerHTML = html`
    <section class="hello">
      <div class="hello-text"><h1>${hello}, ${firstName(state.me.name)}!</h1>
        <p class="muted">Here’s what’s happening in the ${state.me.family.name.replace(/^the\s+/i, '')} house.</p></div>
      <div class="team" aria-label="Your family">${state.people.map((p) => html`<span class="team-member" title="${p.name}">${raw(avatar(p.avatar, { size: 44 }))}<span>${firstName(p.name)}</span></span>`)}</div>
    </section>
    <nav class="app-tiles" aria-label="Wheatley App">${sectionTiles}</nav>
    ${pushBanner()}
    <div class="home-grid one">
      <section class="card"><div class="row between"><h2>Recent activity</h2></div>
        ${activity.length ? html`<ul class="list activity">${activity.slice(0, 8).map((a) => {
          const who = personOf(a.actor_id);
          const [ico, text] = ACTIVITY[a.kind];
          const link = parent || !['claim', 'approved', 'declined'].includes(a.kind) ? ACTIVITY_LINK[a.kind] : '/mine';
          return html`<li><a class="activity-item" href="#${link}">${av(a.actor_id, 40)}
            <span class="main"><span class="title">${text({ ...a, name: who ? (who.id === state.me.id ? 'You' : firstName(who.name)) : 'Someone' })}</span>
              <span class="meta">${ago(a.at)}</span></span>
            <span class="activity-ico">${I(ico, { size: 16 })}</span></a></li>`;
        })}</ul>` : html`<div class="empty">${emptyBlock('sparkles', others.length ? 'Nothing new in the last few weeks.' : 'Add your family on the Family page to get going.')}</div>`}
      </section>
    </div>`.s;
  wirePushBanner($('#main'));
}

const tripHref = (t) => `/trip/${t.id}`;
const tripLink = (t) => `${location.origin}${tripHref(t)}`;
function tripRow(t, manage) {
  const parent = state.me.role === 'parent';
  return html`<li class="trip-row">
    <a class="trip-open" ${raw(t.has_page ? `href="${tripHref(t)}"` : 'aria-disabled="true"')}>
      <span class="trip-ico">${I('plane', { size: 22 })}</span>
      <span class="trip-text"><strong>${t.name}</strong>
        <span class="muted small">${t.has_page ? html`${manage ? html`${tripLink(t).replace(/^https?:\/\//, '')}<br>` : ''}${t.updated_by_name ? html`Last changed by ${firstName(t.updated_by_name)} · ${ago(t.updated_at)}` : ''}` : (parent ? 'Add its planner page to open it' : 'Not ready yet')}</span></span>
      ${t.has_page ? html`<span class="trip-go" aria-hidden="true">›</span>` : ''}
    </a>
    ${manage && parent ? html`<div class="row trip-actions">
      <label class="btn small">${I('file-text', { size: 16 })} ${t.has_page ? 'Replace page' : 'Add planner page'}<input type="file" accept=".html,.htm,text/html" data-trip-page="${t.id}" hidden></label>
      ${t.has_page ? html`<button type="button" class="btn small" data-trip-copy="${tripLink(t)}">${I('copy', { size: 16 })} Copy link</button><button type="button" class="btn small" data-trip-import="${t.id}">Import settings</button>` : ''}
      <button type="button" class="btn small" data-trip-rename="${t.id}">Rename</button>
      <button type="button" class="btn small danger" data-trip-delete="${t.id}">Delete</button>
    </div>` : ''}
  </li>`;
}

async function viewHolidays() {
  const parent = state.me.role === 'parent';
  const trips = await GET('/api/trips');
  $('#main').innerHTML = html`<div class="page-head">${pageTitle('plane', 'Holidays')}
      ${parent ? html`<a class="btn small" href="#/trips">${I('settings', { size: 16 })} Manage trips</a>` : ''}</div>
    <section class="card">
      ${trips.length ? html`<ul class="trip-list">${trips.map((t) => tripRow(t, false))}</ul>`
        : html`<div class="empty">${emptyBlock('plane', parent ? 'No trips yet. Add one with Manage trips.' : 'No trips yet.')}</div>`}
    </section>`.s;
}

async function viewTrips() {
  const parent = state.me.role === 'parent';
  $('#main').innerHTML = html`<div class="page-head">${pageTitle('plane', 'Manage trips')}<a class="btn small" href="#/holidays">Back to Holidays</a></div><div id="trips-body"><p class="muted">Loading…</p></div>`.s;
  const draw = async () => {
    const trips = await GET('/api/trips');
    $('#trips-body').innerHTML = html`
      <section class="card">
        ${trips.length ? html`<ul class="trip-list">${trips.map((t) => tripRow(t, true))}</ul>`
          : html`<div class="empty">${emptyBlock('plane', parent ? 'No trips yet. Add one below.' : 'No trips yet.')}</div>`}
      </section>
      ${parent ? html`<section class="card"><h2>Add a trip</h2>
        <form id="trip-form" class="row" novalidate>
          <div class="field grow"><label for="trip-name">Trip name</label><input id="trip-name" maxlength="80" placeholder="e.g. Europe 2027" required></div>
          <button class="btn primary">Add trip</button>
        </form>
        <p class="hint">Then add its planner page (an .html file, such as one Claude made for you).</p>
      </section>
      <section class="card"><h2>How the family opens a trip</h2>
        <p>Each trip is its own app with its own link. Send the link to the family (<strong>Copy link</strong>). They sign in with their usual Wheatley App username and password or PIN, and everyone sees the same plan.</p>
        <p>To give it its own icon on an iPhone, open the link in Safari and tap <strong>Share → Add to Home Screen</strong>.</p>
        <p class="hint">Parents' changes are saved for everyone. Kids can look and try things out, but their changes aren't saved.</p>
      </section>` : ''}`.s;
    $('#trip-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = $('#trip-name').value.trim();
      if (!name) { $('#trip-name').focus(); return; }
      await busy(e.submitter, async () => { await POST('/api/trips', { name }); toast('Trip added'); await draw(); });
    });
  };
  await draw();
  const body = $('#trips-body');
  body.addEventListener('change', async (e) => {
    const inp = e.target.closest('[data-trip-page]');
    if (!inp || !inp.files[0]) return;
    const file = inp.files[0];
    inp.value = '';
    if (file.size > 2 * 1024 * 1024) { toast('That page is too big (max 2 MB)', 'error'); return; }
    const page = await file.text();
    await busy(null, async () => { await PUT(`/api/trips/${inp.dataset.tripPage}/page`, { html: page }); toast('Planner page added'); await draw(); });
  });
  body.addEventListener('click', async (e) => {
    const cp = e.target.closest('[data-trip-copy]');
    if (cp) {
      try { await navigator.clipboard.writeText(cp.dataset.tripCopy); toast('Link copied'); } catch { prompt('Copy this link', cp.dataset.tripCopy); }
      return;
    }
    const ren = e.target.closest('[data-trip-rename]');
    if (ren) {
      const m = modal(html`${modalHead('Rename trip')}<form id="tr-form" novalidate><div class="field"><label for="tr-name">Trip name</label><input id="tr-name" maxlength="80" required></div><button class="btn primary">Save</button></form>`.s);
      $('#tr-name', m.root).value = ren.closest('.trip-row').querySelector('strong').textContent;
      $('#tr-form', m.root).addEventListener('submit', async (ev) => {
        ev.preventDefault();
        await busy(ev.submitter, async () => { await PATCH(`/api/trips/${ren.dataset.tripRename}`, { name: $('#tr-name', m.root).value.trim() }); m.close(); await draw(); });
      });
      return;
    }
    const del = e.target.closest('[data-trip-delete]');
    if (del) {
      if (await confirmBox('Delete this trip and its saved plan for everyone?', { ok: 'Delete trip', danger: true })) {
        await busy(del, async () => { await DEL(`/api/trips/${del.dataset.tripDelete}`); toast('Trip deleted'); await draw(); });
      }
      return;
    }
    const imp = e.target.closest('[data-trip-import]');
    if (imp) {
      const m = modal(html`${modalHead('Import settings')}
        <p>Bring in choices you made in another copy of the planner. In that copy, tap <strong>Copy settings for the web app</strong> at the bottom of the page, then paste here.</p>
        <form id="ti-form" novalidate><div class="field"><label for="ti-text">Settings</label><textarea id="ti-text" rows="5" required></textarea></div>
        <p class="error-text" id="ti-err"></p><button class="btn primary">Import</button></form>`.s);
      $('#ti-form', m.root).addEventListener('submit', async (ev) => {
        ev.preventDefault();
        let parsed;
        try { parsed = JSON.parse($('#ti-text', m.root).value); } catch { parsed = null; }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) { $('#ti-err', m.root).textContent = 'That doesn’t look like copied settings. Copy them again and paste the whole thing.'; return; }
        const set = Object.fromEntries(Object.entries(parsed).map(([k, v]) => [k, JSON.stringify(v)]));
        await busy(ev.submitter, async () => { await PUT(`/api/trips/${imp.dataset.tripImport}/state`, { set }); m.close(); toast(`Imported ${Object.keys(set).length} settings`); });
      });
    }
  });
}

// ---------------------------------------------------------------------------
// Auth views
// ---------------------------------------------------------------------------
function authShell(inner) {
  return html`<div class="auth"><div class="logo-big"><span class="brand-logo">${raw(LOGO)}</span><h1>Wheatley App</h1>
    <p class="muted">Money, lifts, shopping, the Cabana and holidays.</p></div><div class="card">${inner}</div></div>`.s;
}

const tripNext = () => {
  const n = new URLSearchParams(location.search).get('next') || '';
  return /^\/trip\/\d+$/.test(n) ? n : '';
};

async function viewLogin() {
  const st = await GET('/api/status');
  if (st.needsSetup) { go('/setup'); return; }
  $('#main').innerHTML = authShell(html`
    <h2>Log in</h2>${tripNext() ? html`<p class="muted">Use your Wheatley App username and password or PIN to open your trip.</p>` : ''}
    <form id="login" class="stack" novalidate>
      <div class="field"><label for="u">Username</label><input id="u" name="username" autocomplete="username" autocapitalize="none" required></div>
      <div class="field"><label for="p">Password or PIN</label><input id="p" name="password" type="password" autocomplete="current-password" required></div>
      <p class="error-text" id="err"></p>
      <button class="btn primary block big">Log in</button>
    </form>`);
  $('#u').focus();
  $('#login').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    await busy(e.submitter, async () => {
      try {
        const user = String(f.get('username') || '').trim();
        await POST('/api/login', { username: user, key: await loginKey(user, f.get('password')) });
        await loadMe();
        syncPush();
        const next = tripNext();
        if (next) { location.replace(next); return; }
        go('/');
      } catch (err) { $('#err').textContent = err.message; }
    });
  });
}

async function viewSetup() {
  const st = await GET('/api/status');
  if (!st.needsSetup) { go('/login'); return; }
  $('#main').innerHTML = authShell(html`
    <h2>Set up the Wheatley App</h2>
    <p class="muted small">You'll be the first parent. You can add your kids (and another parent) next.</p>
    <form id="setup" novalidate>
      <div class="field"><label for="fam">Family name</label><input id="fam" name="familyName" placeholder="The Smiths" required></div>
      <div class="field"><label for="cur">Home currency</label><select id="cur" name="currency">${st.currencies.map((c) => currencyOption(c, st.defaultCurrency))}</select>
        <div class="hint">Balances and payments are kept in this. Claims can still be made in other currencies.</div></div>
      <div class="field"><label for="nm">Your name</label><input id="nm" name="name" placeholder="Dad" required></div>
      <div class="field"><label for="un">Username</label><input id="un" name="username" autocapitalize="none" autocomplete="username" required></div>
      <div class="field"><label for="pw">Password</label><input id="pw" name="password" type="password" autocomplete="new-password" required><div class="hint">At least 8 characters.</div></div>
      ${st.setupCodeRequired ? html`<div class="field"><label for="code">Setup code</label><input id="code" name="setupCode" autocomplete="off" required>
        <div class="hint">The SETUP_CODE you saved in Cloudflare.</div></div>` : ''}
      <p class="error-text" id="err"></p>
      <button class="btn primary block big">Create our bank</button>
    </form>`);
  $('#setup').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target));
    await busy(e.submitter, async () => {
      try {
        checkPassword(body.password, 'parent');
        await POST('/api/setup', { ...body, timeZone: browserTimeZone(), password: await newCredential(body.password) });
        await loadMe();
        toast('Your bank is open! Now add your kids.');
        go('/family');
      } catch (err) { $('#err').textContent = err.message; }
    });
  });
}

// ---------------------------------------------------------------------------
// Claim list item & detail
// ---------------------------------------------------------------------------
function claimItem(e, { showChild = false } = {}) {
  const changed = e.approved_amount != null && e.approved_amount !== e.amount;
  return html`<li><button class="item" data-claim="${e.id}">
    ${showChild ? html`<span class="lead">${av(e.child_id, 42)}</span>` : html`<span class="emoji">${catIcon(e.category)}</span>`}
    <span class="main"><span class="title">${e.description}</span>
      <span class="meta">${showChild ? html`<b>${e.child_name}</b> · ` : ''}${fmtDate(e.spent_on)} · ${e.category}${e.receipt_url ? html` · ${I('paperclip', { size: 13, label: 'Receipt attached' })}` : ''}${isForeign(e) ? html` · <span class="foreign">${spentNote(e)}</span>` : ''}</span></span>
    <span class="amt">${changed ? html`<s>${money(e.amount)}</s>${money(e.approved_amount)}` : money(e.amount)}<br>${pill(e.status)}</span>
  </button></li>`;
}

function wireClaimClicks(root, onChange) {
  root.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-claim]');
    if (b) openClaim(Number(b.dataset.claim), onChange);
  });
}

async function openClaim(id, onChange = render) {
  const e = await GET(`/api/expenses/${id}`).catch(fail);
  if (!e) return;
  const parent = state.me.role === 'parent';
  const canEdit = parent ? e.status !== 'paid' : e.status === 'pending';
  const m = modal(html`${modalHead(e.description)}
    <p>${pill(e.status)}</p>
    <dl class="facts">
      ${parent ? html`<dt>Who</dt><dd class="with-ico">${av(e.child_id, 24)} ${e.child_name}</dd>` : ''}
      ${isForeign(e) ? html`<dt>Spent</dt><dd class="num">${spentNote(e)}</dd>
        <dt>Exchange rate</dt><dd>1 ${e.currency} = ${fmtRate(e.fx_rate)} ${homeCurrency()} <span class="muted small">${e.fx_source === 'manual' ? '(entered by hand)' : `(official rate, ${fmtDate(e.fx_date)})`}</span></dd>` : ''}
      <dt>Claimed</dt><dd class="num">${money(e.amount)}</dd>
      ${e.approved_amount != null ? html`<dt>Approved</dt><dd class="num">${money(e.approved_amount)}</dd>` : ''}
      <dt>Spent on</dt><dd>${fmtDate(e.spent_on)}</dd>
      <dt>Category</dt><dd class="with-ico">${catIcon(e.category, { size: 16 })} ${e.category}</dd>
      ${e.notes ? html`<dt>Notes</dt><dd>${e.notes}</dd>` : ''}
      ${e.decided_at ? html`<dt>${e.status === 'rejected' ? 'Declined by' : 'Approved by'}</dt><dd>${e.decided_by_name} · ${fmtDate(e.decided_at)}</dd>` : ''}
      ${e.decision_note ? html`<dt>Parent note</dt><dd>“${e.decision_note}”</dd>` : ''}
      ${e.paid_on ? html`<dt>Paid</dt><dd>${fmtDate(e.paid_on)} · ${e.payment_method}${e.payment_reference ? html` · ${e.payment_reference}` : ''}</dd>` : ''}
      <dt>Logged</dt><dd>${fmtDate(e.created_at)}</dd>
    </dl>
    ${e.receipt_url ? html`<a href="${e.receipt_url}" target="_blank" rel="noopener"><img class="receipt-full" src="${e.receipt_url}" alt="Receipt for ${e.description}"></a>` : html`<p class="muted small">No receipt attached.</p>`}
    <div class="row" id="claim-actions">
      ${parent && e.status === 'pending' ? html`<button class="btn primary" data-act="approve">${I('check', { size: 18 })} Approve</button><button class="btn danger" data-act="reject">${I('x', { size: 18 })} Decline</button>` : ''}
      ${parent && (e.status === 'approved' || e.status === 'rejected') ? html`<button class="btn" data-act="reset">${I('undo-2', { size: 18 })} Undo decision</button>` : ''}
      ${canEdit ? html`<a class="btn" href="#/claims/${e.id}/edit" data-close>${I('pencil', { size: 18 })} Edit</a><button class="btn danger" data-act="delete">${I('trash-2', { size: 18 })} Delete</button>` : ''}
    </div>`.s);
  $('#claim-actions', m.root).addEventListener('click', async (ev) => {
    const btn = ev.target.closest('[data-act]');
    if (!btn) return;
    const act = btn.dataset.act;
    if (act === 'delete') {
      if (!(await confirmBox('Delete this claim? This cannot be undone.', { ok: 'Delete', danger: true }))) return;
      await busy(btn, async () => { await DEL(`/api/expenses/${e.id}`); m.close(); toast('Claim deleted'); onChange(); });
      return;
    }
    await busy(btn, async () => {
      await POST(`/api/expenses/${e.id}/decision`, { decision: act });
      m.close();
      toast(act === 'approve' ? 'Approved' : act === 'reject' ? 'Declined' : 'Back to waiting');
      onChange();
    });
  });
}

// ---------------------------------------------------------------------------
// Child views
// ---------------------------------------------------------------------------
async function viewKidHome() {
  const [claims, [bal]] = await Promise.all([GET('/api/expenses'), GET('/api/balances')]);
  let filter = 'all';
  const main = $('#main');
  main.innerHTML = html`
    <div class="page-head">${pageTitle('receipt', 'My claims')}<span class="spacer"></span>
      <a class="btn primary" href="#/new">${I('plus', { size: 18 })} New claim</a></div>
    <div class="grid grid-tiles">
      <div class="tile hero"><div class="label">Owed to you</div><div class="value num">${money(bal?.owed || 0)}</div><div class="sub">${bal?.owed_count || 0} approved, not paid yet</div></div>
      <div class="tile"><div class="label">Waiting for approval</div><div class="value num">${money(bal?.pending || 0)}</div><div class="sub">${bal?.pending_count || 0} claim${bal?.pending_count === 1 ? '' : 's'}</div></div>
      <div class="tile"><div class="label">Paid back so far</div><div class="value num">${money(bal?.paid || 0)}</div></div>
    </div>
    <div class="card mt" id="claims-card">
      <div class="row between"><h2>My claims</h2>
        <div class="chips" role="group" aria-label="Filter">${['all', 'pending', 'approved', 'paid', 'rejected'].map((s) => html`<button class="chip" data-f="${s}" aria-pressed="${s === 'all'}">${s === 'all' ? 'All' : STATUS[s].label}</button>`)}</div></div>
      <ul class="list" id="claims"></ul>
    </div>`.s;
  const draw = () => {
    const rows = claims.filter((c) => filter === 'all' || c.status === filter);
    $('#claims').innerHTML = rows.length ? rows.map((c) => claimItem(c).s).join('')
      : html`<li class="empty">${emptyBlock('coins', filter === 'all' ? 'No claims yet. Bought something you need paying back for? Add it!' : 'Nothing here.')}</li>`.s;
  };
  draw();
  main.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-f]');
    if (!chip) return;
    filter = chip.dataset.f;
    $$('[data-f]').forEach((c) => c.setAttribute('aria-pressed', String(c === chip)));
    draw();
  });
  wireClaimClicks($('#claims'));
}

const ENTRY_MODE_KEY = 'bod_entry_mode';

async function viewClaimForm(id) {
  const parent = state.me.role === 'parent';
  const existing = id ? await GET(`/api/expenses/${id}`) : null;
  const children = parent ? state.children.filter((c) => c.active) : [];
  if (parent && !existing && !children.length) {
    $('#main').innerHTML = html`<div class="card empty">${emptyBlock('baby', 'Add a child on the Family page first.', html`<a class="btn primary" href="#/family">Go to Family</a>`)}</div>`.s;
    return;
  }
  let receipt; // undefined = unchanged, null = remove, string = new data URL
  let category = existing?.category || 'Food & snacks';
  // Kids start in photo mode the first time; after that we remember their choice on this device.
  let mode = existing ? 'type' : (localStorage.getItem(ENTRY_MODE_KEY) || (parent ? 'type' : 'photo'));
  let scanned = false;
  // Default to the currency this person used last; editing keeps the claim's own currency.
  const startCurrency = existing?.currency || state.me.last_currency || homeCurrency();
  const startAmount = existing ? existing.original_amount.toFixed(currencyDecimals(startCurrency)) : '';
  const preselect = new URLSearchParams(location.hash.split('?')[1] || '').get('child');
  $('#main').innerHTML = html`
    <div class="page-head">${pageTitle(existing ? 'pencil' : 'receipt', existing ? 'Edit claim' : 'New claim')}</div>
    ${existing ? '' : html`<div class="segmented" role="group" aria-label="How do you want to add it?">
      <button type="button" data-mode="photo" aria-pressed="${mode === 'photo'}">${I('camera', { size: 18 })} Snap the receipt</button>
      <button type="button" data-mode="type" aria-pressed="${mode === 'type'}">${I('keyboard', { size: 18 })} Type it in</button>
    </div>`}
    <section class="card capture ${mode === 'photo' ? '' : 'hidden'}" id="capture">
      <div id="capture-start">
        <p class="capture-lead">Take a photo of your receipt and we'll fill in the details for you.</p>
        <label class="btn primary big block capture-btn" for="cam">${I('camera')} Take a photo</label>
        <input id="cam" class="visually-hidden" type="file" accept="image/*" capture="environment">
        <label class="btn block" for="lib">${I('image')} Choose from my photos</label>
        <input id="lib" class="visually-hidden" type="file" accept="image/*">
        <p class="hint">Lay it flat, in good light, with the whole receipt in the picture.</p>
      </div>
      <div id="capture-result" class="hidden">
        <div class="row capture-row"><img id="capture-img" class="receipt-thumb" alt="Your receipt">
          <div class="grow"><p id="scan-status" class="scan-status" role="status"></p>
            <button type="button" class="btn small" id="retake">${I('refresh-cw', { size: 16 })} Use a different photo</button></div></div>
      </div>
    </section>
    <form class="card ${mode === 'photo' ? 'hidden' : ''} mt" id="claim-form" novalidate>
      ${parent && !existing ? html`<div class="field"><label for="child">Who is this for?</label><select id="child" name="child_id">${children.map((c) => html`<option value="${c.child_id}" ${raw(String(c.child_id) === preselect ? 'selected' : '')}>${c.name}</option>`)}</select></div>` : ''}
      <div class="field"><label for="desc">What did you buy?</label><input id="desc" name="description" maxlength="120" required placeholder="e.g. Bus ticket to school" value="${existing?.description || ''}"><div class="hint" id="desc-hint"></div></div>
      <div class="inline-fields">
        <div class="field amount-field"><label for="amt">How much?</label>
          <div class="amount-group">
            <select id="cur" name="currency" aria-label="Currency" title="Currency">${state.currencies.map((c) => html`<option value="${c}" ${raw(c === startCurrency ? 'selected' : '')}>${c}</option>`)}</select>
            <div class="money-input"><span id="cur-sym">${currencySymbol(startCurrency)}</span><input id="amt" name="amount" inputmode="decimal" required placeholder="${(0).toFixed(currencyDecimals(startCurrency))}" value="${startAmount}"></div>
          </div><div class="hint" id="amt-hint"></div></div>
        <div class="field"><label for="date">When?</label><input id="date" name="spent_on" type="date" max="${todayISO()}" value="${existing?.spent_on || todayISO()}"><div class="hint" id="date-hint"></div></div>
      </div>
      <div class="fx hidden" id="fx" aria-live="polite">
        <div id="fx-line"></div>
        <button type="button" class="btn link small" id="fx-edit">Use a different rate</button>
        <div class="field hidden" id="fx-manual"><label for="fx-rate" id="fx-rate-label"></label>
          <input id="fx-rate" inputmode="decimal" autocomplete="off">
          <div class="hint">Tip: your bank statement shows the rate you were actually charged.</div>
          <button type="button" class="btn link small" id="fx-auto">Use the official rate instead</button></div>
      </div>
      <div class="field"><label id="cat-label">What kind of thing?</label>
        <div class="chips" role="group" aria-labelledby="cat-label" id="cats">${state.categories.map((c) => html`<button type="button" class="chip" data-cat="${c}" aria-pressed="${c === category}">${catIcon(c, { size: 16 })} ${c}</button>`)}</div></div>
      <div class="field"><label for="notes">Anything else? <span class="muted">(optional)</span></label><textarea id="notes" name="notes" maxlength="1000" placeholder="Where, why, who with…">${existing?.notes || ''}</textarea></div>
      <div class="field" id="rcpt-field"><label for="rcpt">Receipt photo <span class="muted">(optional, but it helps!)</span></label>
        <input id="rcpt" type="file" accept="image/*">
        <div id="rcpt-preview" class="row"></div></div>
      <p class="error-text" id="err"></p>
      <div class="row"><button class="btn primary big">${existing ? 'Save changes' : 'Send to the Bank'}</button>
        <a class="btn big" href="#${parent ? '/claims' : '/mine'}">Cancel</a></div>
    </form>`.s;

  const form = $('#claim-form');
  const preview = $('#rcpt-preview');
  const setCategory = (cat) => {
    category = cat;
    $$('#cats .chip').forEach((c) => c.setAttribute('aria-pressed', String(c.dataset.cat === cat)));
  };
  // ---- currency & exchange rate ----
  const fx = { auto: null, manual: existing?.fx_source === 'manual', seq: 0 };
  const curSel = $('#cur');
  const rateInput = $('#fx-rate');
  if (fx.manual) rateInput.value = String(existing.fx_rate);
  function drawFx() {
    const cur = curSel.value;
    const home = homeCurrency();
    $('#fx').classList.toggle('hidden', cur === home);
    if (cur === home) return;
    $('#fx-rate-label').textContent = `1 ${cur} = how many ${home}?`;
    $('#fx-manual').classList.toggle('hidden', !fx.manual);
    $('#fx-edit').classList.toggle('hidden', fx.manual);
    const amount = Number(String($('#amt').value).replace(/[^0-9.]/g, ''));
    const rate = fx.manual ? Number(rateInput.value) : fx.auto?.rate;
    const line = $('#fx-line');
    if (fx.auto === 'loading' && !fx.manual) { line.textContent = 'Looking up the exchange rate…'; return; }
    if (!(rate > 0)) {
      line.innerHTML = fx.manual ? html`Enter the exchange rate to see it in ${home}.`.s
        : html`<span class="warn-text">Couldn't get the ${cur} → ${home} rate right now.</span>`.s;
      return;
    }
    const converted = amount > 0 ? html`≈ <b>${money(Math.round(amount * rate * 100) / 100)}</b> · ` : '';
    const source = fx.manual ? 'your rate' : html`official rate for ${fmtDate(fx.auto.date)}`;
    line.innerHTML = html`${converted}1 ${cur} = ${fmtRate(rate)} ${home} <span class="muted">(${source})</span>`.s;
  }
  async function loadRate() {
    const cur = curSel.value;
    if (cur === homeCurrency()) { drawFx(); return; }
    const seq = ++fx.seq;
    fx.auto = 'loading';
    drawFx();
    try {
      const r = await GET(`/api/fx?from=${cur}&date=${$('#date').value || todayISO()}`);
      if (seq === fx.seq) fx.auto = r;
    } catch {
      if (seq === fx.seq) { fx.auto = null; fx.manual = true; }
    }
    if (seq === fx.seq) drawFx();
  }
  curSel.addEventListener('change', () => {
    $('#cur-sym').textContent = currencySymbol(curSel.value);
    $('#amt').placeholder = (0).toFixed(currencyDecimals(curSel.value));
    if (fx.manual && !(existing && curSel.value === existing.currency)) { fx.manual = false; rateInput.value = ''; }
    loadRate();
  });
  $('#date').addEventListener('change', () => { if (!fx.manual) loadRate(); });
  $('#amt').addEventListener('input', drawFx);
  rateInput.addEventListener('input', drawFx);
  $('#fx-edit').addEventListener('click', () => {
    fx.manual = true;
    if (!rateInput.value && fx.auto?.rate) rateInput.value = fmtRate(fx.auto.rate);
    drawFx();
    rateInput.focus();
  });
  $('#fx-auto').addEventListener('click', () => { fx.manual = false; rateInput.value = ''; loadRate(); });
  // An existing claim shows its stored rate; a new one looks it up.
  if (existing && isForeign(existing) && !fx.manual) { fx.auto = { rate: existing.fx_rate, date: existing.fx_date || existing.spent_on }; drawFx(); } else loadRate();

  const showPreview = (src) => {
    preview.innerHTML = src ? html`<img class="receipt-thumb" src="${src}" alt="Receipt preview"><button type="button" class="btn small danger" id="rm-rcpt">Remove</button>`.s : '';
    $('#rm-rcpt')?.addEventListener('click', () => { receipt = null; $('#rcpt').value = ''; showPreview(null); });
  };
  showPreview(existing?.receipt_url);

  function setMode(next) {
    mode = next;
    localStorage.setItem(ENTRY_MODE_KEY, mode);
    $$('[data-mode]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === mode)));
    $('#capture').classList.toggle('hidden', mode !== 'photo');
    form.classList.toggle('hidden', mode === 'photo' && !scanned);
    $('#rcpt-field').classList.toggle('hidden', mode === 'photo' && scanned);
    if (mode === 'type') { showPreview(receipt || null); $('#desc').focus(); }
    if (mode === 'photo' && !scanned) import('./ocr.js').then((m) => m.warmUp()).catch(() => {});
  }
  $$('[data-mode]').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));

  // Fill a field from the receipt unless the kid has already typed their own value.
  const autoFill = (input, value) => {
    if (value == null || value === '') return false;
    if (input.value && input.value !== input.dataset.auto && input.value !== input.defaultValue) return false;
    input.value = value;
    input.dataset.auto = value;
    return true;
  };

  async function handlePhoto(file) {
    if (!file) return;
    let dataUrl;
    try { dataUrl = await readReceipt(file); } catch (err) { fail(err); return; }
    receipt = dataUrl;
    $('#capture-start').classList.add('hidden');
    $('#capture-result').classList.remove('hidden');
    $('#capture-img').src = dataUrl;
    const status = $('#scan-status');
    status.className = 'scan-status working';
    status.textContent = 'Reading your receipt…';
    ['#desc-hint', '#amt-hint', '#date-hint'].forEach((h) => { $(h).textContent = ''; });
    let found = null;
    try {
      const { scanReceipt } = await import('./ocr.js');
      found = await scanReceipt(dataUrl, {
        monthFirst: homeCurrency() === 'USD',
        onProgress: (m) => {
          if (m.status === 'recognizing text') status.textContent = `Reading your receipt… ${Math.round(m.progress * 100)}%`;
          else if (/loading|initiali/.test(m.status || '')) status.textContent = 'Getting the receipt reader ready (only slow the first time)…';
        },
      });
    } catch (err) {
      console.warn('Receipt reading failed', err);
      status.className = 'scan-status warn';
      status.textContent = "We couldn't read that one. Your photo is attached. Just fill in the details below.";
    }
    if (found) {
      const got = [];
      if (autoFill($('#desc'), found.merchant)) got.push('shop');
      if (found.amount != null && autoFill($('#amt'), found.amount.toFixed(2))) got.push('total');
      if (found.date && autoFill($('#date'), found.date)) got.push('date');
      if (found.category) setCategory(found.category);
      if (found.currency && found.currency !== curSel.value && state.currencies.includes(found.currency)) {
        curSel.value = found.currency;
        curSel.dispatchEvent(new Event('change'));
        got.push(`currency (${found.currency})`);
      }
      if (found.amount == null) $('#amt-hint').textContent = "Couldn't spot the total. Please type it in.";
      else if (!found.amount_sure) $('#amt-hint').textContent = 'Best guess. Please check this matches the total.';
      if (!found.merchant) $('#desc-hint').textContent = 'What was it? e.g. "Lunch at Greggs"';
      if (!found.date) $('#date-hint').textContent = "Couldn't spot a date, so we've used today.";
      status.className = got.length ? 'scan-status ok' : 'scan-status warn';
      status.textContent = got.length
        ? `Found the ${got.join(', ').replace(/, ([^,]*)$/, ' and $1')}. Check it's right, then send it.`
        : "We couldn't make out the details, but your photo is attached. Please fill them in below.";
    }
    scanned = true;
    setMode('photo');
    (found?.merchant && found?.amount != null ? $('form button.primary') : (found?.merchant ? $('#amt') : $('#desc'))).focus();
  }
  $('#cam').addEventListener('change', (e) => { handlePhoto(e.target.files[0]); e.target.value = ''; });
  $('#lib').addEventListener('change', (e) => { handlePhoto(e.target.files[0]); e.target.value = ''; });
  $('#retake').addEventListener('click', () => {
    $('#capture-start').classList.remove('hidden');
    $('#capture-result').classList.add('hidden');
  });

  $('#rcpt').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try { receipt = await readReceipt(file); showPreview(receipt); } catch (err) { fail(err); e.target.value = ''; }
  });
  $('#cats').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-cat]');
    if (chip) setCategory(chip.dataset.cat);
  });
  if (!existing && mode === 'type') $('#desc').focus();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(form));
    const body = { description: f.description, amount: f.amount, spent_on: f.spent_on, notes: f.notes, category, currency: curSel.value };
    if (curSel.value !== homeCurrency()) {
      if (fx.manual) {
        if (!(Number(rateInput.value) > 0)) { $('#err').textContent = 'Please enter the exchange rate.'; rateInput.focus(); return; }
        body.fx_rate = Number(rateInput.value);
      } else if (existing?.fx_source === 'manual') body.fx_rate = null; // switch back to the official rate
    }
    if (f.child_id) body.child_id = Number(f.child_id);
    if (receipt !== undefined) body.receipt = receipt;
    await busy(e.submitter, async () => {
      try {
        if (existing) await PATCH(`/api/expenses/${existing.id}`, body);
        else await POST('/api/expenses', body);
        state.me.last_currency = body.currency;
        toast(existing ? 'Saved' : parent ? 'Claim added' : 'Sent! Fingers crossed');
        go(parent ? '/claims' : '/mine');
      } catch (err) { $('#err').textContent = err.message; }
    });
  });
}

// ---------------------------------------------------------------------------
// Parent views
// ---------------------------------------------------------------------------
async function viewReview() {
  const claims = await GET('/api/expenses?status=pending');
  const main = $('#main');
  main.innerHTML = html`
    <div class="page-head">${pageTitle('inbox', 'To review')}<span class="muted">${claims.length} waiting</span><span class="spacer"></span>
      <a class="btn" href="#/new">${I('plus', { size: 18 })} Log a claim for a child</a>
      ${claims.length > 1 ? html`<button class="btn primary" id="approve-all">${I('check', { size: 18 })} Approve all</button>` : ''}</div>
    ${claims.length ? '' : html`<div class="card empty">${emptyBlock('party-popper', 'All caught up. Nothing waiting for approval.')}</div>`}
    <div id="queue">${claims.map((e) => html`
      <article class="card review" data-id="${e.id}">
        ${e.receipt_url ? html`<img class="receipt-thumb" src="${e.receipt_url}" alt="Receipt" data-zoom="${e.receipt_url}">` : ''}
        <div>
          <div class="review-who">${av(e.child_id, 30)}<span class="muted small"><b>${e.child_name}</b> · ${fmtDate(e.spent_on)} · ${e.category}</span></div>
          <h3>${e.description}</h3>
          ${e.notes ? html`<p class="small">${e.notes}</p>` : ''}
        </div>
        <div class="num r" aria-label="Amount claimed"><b>${money(e.amount)}</b>${isForeign(e) ? html`<div class="small muted">${spentNote(e)} @ ${fmtRate(e.fx_rate)}</div>` : ''}</div>
        <div class="review-actions">
          <div class="money-input" title="Approve a different amount"><span>${currencySymbol()}</span><input aria-label="Amount to approve" data-amount inputmode="decimal" value="${e.amount.toFixed(2)}"></div>
          <input class="note" data-note placeholder="Note for ${e.child_name} (optional)" maxlength="500">
          <button class="btn primary" data-act="approve">${I('check', { size: 18 })} Approve</button>
          <button class="btn danger" data-act="reject">${I('x', { size: 18 })} Decline</button>
          <button class="btn link small" data-claim="${e.id}">Details</button>
        </div>
      </article>`)}</div>`.s;
  const queue = $('#queue');
  wireClaimClicks(queue, render);
  queue.addEventListener('click', async (ev) => {
    const zoom = ev.target.closest('[data-zoom]');
    if (zoom) { modal(html`${modalHead('Receipt')}<img class="receipt-full" src="${zoom.dataset.zoom}" alt="Receipt">`.s); return; }
    const btn = ev.target.closest('[data-act]');
    if (!btn) return;
    const card = btn.closest('[data-id]');
    const body = { decision: btn.dataset.act, note: $('[data-note]', card).value };
    if (body.decision === 'approve') body.amount = $('[data-amount]', card).value;
    await busy(btn, async () => {
      await POST(`/api/expenses/${card.dataset.id}/decision`, body);
      toast(body.decision === 'approve' ? 'Approved' : 'Declined');
      card.remove();
      await renderChrome(currentPath());
      if (!$('#queue [data-id]')) render();
    });
  });
  $('#approve-all')?.addEventListener('click', async (ev) => {
    if (!(await confirmBox(`Approve all ${claims.length} claims at the amounts shown?`, { ok: 'Approve all' }))) return;
    await busy(ev.target, async () => {
      for (const card of $$('#queue [data-id]')) {
        await POST(`/api/expenses/${card.dataset.id}/decision`, { decision: 'approve', amount: $('[data-amount]', card).value, note: $('[data-note]', card).value });
      }
      toast('All approved');
      render();
    });
  });
}

async function viewPay() {
  const [balances, approved] = await Promise.all([GET('/api/balances'), GET('/api/expenses?status=approved')]);
  const owing = balances.filter((b) => b.owed > 0);
  const main = $('#main');
  const total = owing.reduce((s, b) => s + b.owed, 0);
  main.innerHTML = html`
    <div class="page-head">${pageTitle('hand-coins', 'Pay up')}<span class="muted">${total ? html`You owe ${money(total)} in total` : ''}</span></div>
    <p class="muted small">Pay your kids however you like (bank transfer, cash…), then tick off what you've paid here so everyone can see it's settled.</p>
    ${owing.length ? '' : html`<div class="card empty">${emptyBlock('circle-check', "You're all square. No approved claims waiting to be paid.")}</div>`}
    <div class="grid grid-2">${owing.map((b) => {
      const items = approved.filter((e) => e.child_id === b.child_id);
      return html`<form class="card pay-card" data-child="${b.child_id}">
        <div class="row between"><h2 class="with-ico">${av(b.child_id, 36)} ${b.name}</h2><span class="owed num" data-total>${money(b.owed)}</span></div>
        <div class="pay-items">${items.map((e) => html`<label><input type="checkbox" checked value="${e.id}" data-amt="${e.approved_amount}">
          <span class="grow">${e.description} <span class="muted small">· ${fmtDate(e.spent_on)}${isForeign(e) ? ` · ${spentNote(e)}` : ''}</span></span><span class="num">${money(e.approved_amount)}</span></label>`)}</div>
        <div class="inline-fields">
          <div class="field"><label>How did you pay?</label><select name="method">${state.methods.map((m) => html`<option>${m}</option>`)}</select></div>
          <div class="field"><label>Date paid</label><input type="date" name="paid_on" value="${todayISO()}" max="${todayISO()}"></div>
        </div>
        <div class="field"><label>Reference <span class="muted">(optional)</span></label><input name="reference" maxlength="120" placeholder="e.g. bank ref or 'cash in hand'"></div>
        <button class="btn good block big" data-pay>Mark ${money(b.owed)} as paid</button>
      </form>`;
    })}</div>`.s;
  for (const form of $$('form[data-child]', main)) {
    const update = () => {
      const sum = $$('input[type=checkbox]:checked', form).reduce((s, c) => s + Number(c.dataset.amt), 0);
      $('[data-pay]', form).textContent = `Mark ${money(sum)} as paid`;
      $('[data-pay]', form).disabled = sum === 0;
      $('[data-total]', form).textContent = money(sum);
    };
    form.addEventListener('change', update);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const ids = $$('input[type=checkbox]:checked', form).map((c) => Number(c.value));
      const f = Object.fromEntries(new FormData(form));
      await busy(e.submitter, async () => {
        const p = await POST('/api/payments', { child_id: Number(form.dataset.child), expense_ids: ids, method: f.method, paid_on: f.paid_on, reference: f.reference });
        toast(`Recorded ${money(p.amount)} paid`);
        render();
      });
    });
  }
}

async function viewAllClaims() {
  const main = $('#main');
  const q = { child_id: '', status: '', category: '', from: '', to: '', q: '' };
  main.innerHTML = html`
    <div class="page-head">${pageTitle('receipt', 'All claims')}<span class="spacer"></span><a class="btn primary" href="#/new">${I('plus', { size: 18 })} Log a claim</a></div>
    <form class="filters" id="filters">
      <div><label for="f-child">Child</label><select id="f-child" name="child_id"><option value="">Everyone</option>${state.children.map((c) => html`<option value="${c.child_id}">${c.name}</option>`)}</select></div>
      <div><label for="f-status">Status</label><select id="f-status" name="status"><option value="">Any</option>${Object.entries(STATUS).map(([k, v]) => html`<option value="${k}">${v.label}</option>`)}</select></div>
      <div><label for="f-cat">Category</label><select id="f-cat" name="category"><option value="">Any</option>${state.categories.map((c) => html`<option>${c}</option>`)}</select></div>
      <div><label for="f-from">From</label><input id="f-from" type="date" name="from"></div>
      <div><label for="f-to">To</label><input id="f-to" type="date" name="to"></div>
      <div><label for="f-q">Search</label><input id="f-q" type="search" name="q" placeholder="e.g. bus"></div>
    </form>
    <div class="card"><div class="table-wrap"><table>
      <thead><tr><th>Date</th><th>Child</th><th>What</th><th class="hide-sm">Category</th><th class="r">Claimed</th><th class="r">Approved</th><th>Status</th></tr></thead>
      <tbody id="rows"></tbody><tfoot id="foot"></tfoot></table></div></div>`.s;
  const load = async () => {
    const params = new URLSearchParams(Object.entries(q).filter(([, v]) => v));
    const rows = await GET(`/api/expenses?${params}`).catch(fail);
    if (!rows) return;
    $('#rows').innerHTML = rows.length ? rows.map((e) => html`<tr class="clickable" data-claim="${e.id}" tabindex="0">
      <td>${fmtDate(e.spent_on)}</td><td><span class="with-ico">${av(e.child_id, 24)} ${e.child_name}</span></td><td>${e.description}${e.receipt_url ? html` ${I('paperclip', { size: 13, label: 'Receipt attached' })}` : ''}</td>
      <td class="hide-sm">${e.category}</td><td class="r">${money(e.amount)}${isForeign(e) ? html`<div class="small muted">${spentNote(e)}</div>` : ''}</td><td class="r">${e.approved_amount != null ? money(e.approved_amount) : '–'}</td><td>${pill(e.status)}</td></tr>`.s).join('')
      : '<tr><td colspan="7" class="empty">No claims match.</td></tr>';
    const claimed = rows.reduce((s, e) => s + e.amount, 0);
    const appr = rows.reduce((s, e) => s + (e.approved_amount || 0), 0);
    $('#foot').innerHTML = rows.length ? html`<tr><th colspan="3">${rows.length} claim${rows.length === 1 ? '' : 's'}</th><th class="hide-sm"></th><th class="r">${money(claimed)}</th><th class="r">${money(appr)}</th><th></th></tr>`.s : '';
  };
  let timer;
  $('#filters').addEventListener('input', (e) => {
    q[e.target.name] = e.target.value;
    clearTimeout(timer);
    timer = setTimeout(load, e.target.type === 'search' ? 250 : 0);
  });
  $('#filters').addEventListener('submit', (e) => e.preventDefault());
  wireClaimClicks($('#rows'), load);
  $('#rows').addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.dataset.claim) openClaim(Number(e.target.dataset.claim), load); });
  await load();
}

async function viewPayments() {
  const parent = state.me.role === 'parent';
  const payments = await GET('/api/payments');
  $('#main').innerHTML = html`
    <div class="page-head">${pageTitle('wallet', parent ? 'Payments' : 'Money paid to me')}</div>
    <div class="card">${payments.length ? html`<div class="table-wrap"><table>
      <thead><tr><th>Date</th>${parent ? html`<th>Child</th>` : ''}<th class="r">Amount</th><th>How</th><th class="hide-sm">Reference</th><th class="hide-sm">Items</th>${parent ? html`<th></th>` : ''}</tr></thead>
      <tbody>${payments.map((p) => html`<tr data-id="${p.id}"><td>${fmtDate(p.paid_on)}</td>${parent ? html`<td><span class="with-ico">${av(p.child_id, 24)} ${p.child_name}</span></td>` : ''}
        <td class="r"><b>${money(p.amount)}</b></td><td>${p.method}</td><td class="hide-sm">${p.reference || ''}</td>
        <td class="hide-sm">${p.item_count} claim${p.item_count === 1 ? '' : 's'}</td>
        ${parent ? html`<td><button class="btn small" data-view="${p.id}">View</button> <button class="btn small danger" data-undo="${p.id}" title="Undo this payment">Undo</button></td>` : ''}</tr>`)}</tbody>
    </table></div>` : html`<div class="empty">${emptyBlock('wallet', 'No payments yet.')}</div>`}</div>`.s;
  $('#main').addEventListener('click', async (e) => {
    const undo = e.target.closest('[data-undo]');
    const view = e.target.closest('[data-view]');
    if (view) {
      const p = payments.find((x) => x.id === Number(view.dataset.view));
      const items = (await GET(`/api/expenses?status=paid&child_id=${p.child_id}`)).filter((x) => x.payment_id === p.id);
      const m = modal(html`${modalHead(`${money(p.amount)} to ${p.child_name}`)}
        <p class="muted">${fmtDate(p.paid_on)} · ${p.method}${p.reference ? ` · ${p.reference}` : ''} · recorded by ${p.recorded_by_name}</p>
        <ul class="list">${items.map((x) => claimItem(x))}</ul>`.s);
      wireClaimClicks(m.root, () => { m.close(); render(); });
    }
    if (undo) {
      if (!(await confirmBox('Undo this payment? The claims go back to “approved, not paid”.', { ok: 'Undo payment', danger: true }))) return;
      await busy(undo, async () => { await DEL(`/api/payments/${undo.dataset.undo}`); toast('Payment undone'); render(); });
    }
  });
}

// ---------------------------------------------------------------------------
// Insights
// ---------------------------------------------------------------------------
const PERIODS = {
  month: { label: 'This month', range: () => { const d = new Date(); return [isoOf(new Date(d.getFullYear(), d.getMonth(), 1)), todayISO()]; } },
  '3m': { label: 'Last 3 months', range: () => { const d = new Date(); return [isoOf(new Date(d.getFullYear(), d.getMonth() - 2, 1)), todayISO()]; } },
  '12m': { label: 'Last 12 months', range: () => { const d = new Date(); return [isoOf(new Date(d.getFullYear(), d.getMonth() - 11, 1)), todayISO()]; } },
  year: { label: 'This year', range: () => [`${new Date().getFullYear()}-01-01`, todayISO()] },
  all: { label: 'All time', range: () => ['', ''] },
};
const insightState = { period: '12m', child_id: '' };

function monthsBetween(from, to) {
  const out = [];
  let [y, m] = from.split('-').map(Number);
  const [ty, tm] = to.split('-').map(Number);
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    m++; if (m > 12) { m = 1; y++; }
  }
  return out;
}

async function viewInsights() {
  const parent = state.me.role === 'parent';
  const main = $('#main');
  main.innerHTML = html`
    <div class="page-head">${pageTitle('chart-column', parent ? 'Stats' : 'My spending')}<span class="spacer"></span>
      <a class="btn small" id="csv" href="/api/export.csv" download>${I('download', { size: 16 })} Download CSV</a></div>
    <div class="stat-filters">
      <div class="chips" role="group" aria-label="Period" id="i-period">${Object.entries(PERIODS).map(([k, v]) => html`<button type="button" class="chip" data-period="${k}" aria-pressed="${k === insightState.period}">${v.label}</button>`)}</div>
      ${parent && state.children.length > 1 ? html`<div class="chips" role="group" aria-label="Child" id="i-child">
        <button type="button" class="chip" data-kid="" aria-pressed="${insightState.child_id === ''}">${I('users', { size: 16 })} Everyone</button>
        ${state.children.map((c) => html`<button type="button" class="chip avatar-chip" data-kid="${c.child_id}" aria-pressed="${String(c.child_id) === insightState.child_id}">${av(c.child_id, 24)} ${firstName(c.name)}</button>`)}</div>` : ''}
    </div>
    <div id="insights"><p class="muted">Crunching numbers…</p></div>`.s;
  const load = async () => {
    const [from, to] = PERIODS[insightState.period].range();
    const params = new URLSearchParams();
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    if (insightState.child_id) params.set('child_id', insightState.child_id);
    $('#csv').href = `/api/export.csv?${params}`;
    const a = await GET(`/api/analytics?${params}`).catch(fail);
    if (a) drawInsights(a, from, to, parent);
  };
  const pick = (group, attr, key) => $(group)?.addEventListener('click', (e) => {
    const chip = e.target.closest(`[${attr}]`);
    if (!chip) return;
    insightState[key] = chip.getAttribute(attr);
    $$(`${group} .chip`).forEach((c) => c.setAttribute('aria-pressed', String(c === chip)));
    load();
  });
  pick('#i-period', 'data-period', 'period');
  pick('#i-child', 'data-kid', 'child_id');
  await load();
}

function tableView(headers, rows) {
  return html`<details class="table-view"><summary>Show as table</summary><div class="table-wrap"><table>
    <thead><tr>${headers.map((h, i) => html`<th class="${i ? 'r' : ''}">${h}</th>`)}</tr></thead>
    <tbody>${rows.map((r) => html`<tr>${r.map((c, i) => html`<td class="${i ? 'r' : ''}">${c}</td>`)}</tr>`)}</tbody></table></div></details>`;
}

let resizeHandler;
function drawInsights(a, from, to, parent) {
  const t = a.totals;
  const root = $('#insights');
  if (!t.claims) {
    root.innerHTML = html`<div class="card empty">${emptyBlock('chart-column', 'No claims in this period yet.')}</div>`.s;
    return;
  }
  // Fill gaps so months with no spending show as zero.
  const firstMonth = (from || t.first_date || todayISO()).slice(0, 7);
  const lastMonth = (to || todayISO()).slice(0, 7);
  const byMonth = new Map(a.byMonth.map((m) => [m.month, m]));
  const months = monthsBetween(firstMonth, lastMonth).map((ym) => byMonth.get(ym) || { month: ym, approved: 0, claimed: 0, count: 0 });
  const monthsCount = Math.max(1, months.length);
  const topCat = a.byCategory.find((c) => c.approved > 0);
  // Colour follows the child (stable by id order), never their rank.
  const childOrder = [...state.children].sort((x, y) => x.child_id - y.child_id).map((c) => c.child_id);
  const childClass = (id) => `c${(childOrder.indexOf(id) % 8) + 1}`;
  const showByChild = parent && !insightState.child_id && a.byChild.length > 1;
  // At most six slices: the five biggest categories, and the rest together as "Other".
  const cats = a.byCategory.filter((c) => c.approved > 0);
  const top = cats.slice(0, cats.length > 6 ? 5 : 6);
  const rest = cats.slice(top.length);
  const slices = top.map((c, i) => ({ label: c.category, value: c.approved, count: c.count, cls: `c${i + 1}` }));
  if (rest.length) slices.push({ label: `Other (${rest.length} kinds)`, value: rest.reduce((s, c) => s + c.approved, 0), count: rest.reduce((s, c) => s + c.count, 0), cls: 'c6' });

  root.innerHTML = html`
    <div class="grid grid-tiles">
      <div class="tile hero"><div class="label">Approved spending</div><div class="value num">${money(t.approved)}</div><div class="sub">${money(t.approved / monthsCount)} a month on average</div></div>
      <div class="tile"><div class="label">Claims made</div><div class="value num">${t.claims}</div><div class="sub">avg ${money(t.average_claim)} each</div></div>
      <div class="tile"><div class="label">Approval rate</div><div class="value num">${pct(t.approval_rate)}</div><div class="sub">${money(t.rejected)} declined</div></div>
      <div class="tile"><div class="label">${parent ? 'Still to pay' : 'Owed to me'}</div><div class="value num">${money(t.owed)}</div><div class="sub">+ ${money(t.pending)} waiting for approval</div></div>
      <div class="tile"><div class="label">Biggest category</div><div class="value with-ico">${topCat ? html`${catIcon(topCat.category, { size: 22 })} ${topCat.category}` : '–'}</div><div class="sub">${topCat ? `${money(topCat.approved)} · ${Math.round((topCat.approved / (t.approved || 1)) * 100)}% of spending` : ''}</div></div>
    </div>
    <div class="grid grid-2 mt" id="chart-grid">
      <section class="card chart-card span-all"><h2>Spending by month</h2><p class="muted small">Approved amounts, by the date the money was spent.</p>
        <div class="chart" id="ch-month"></div>
        ${tableView(['Month', 'Approved', 'Claimed', 'Claims'], months.map((m) => [fmtMonth(m.month, true), money(m.approved), money(m.claimed), m.count]))}</section>
      <section class="card chart-card"><h2>Where the money goes</h2><p class="muted small">Approved spending by category.</p>
        <div class="donut-wrap"><div class="chart donut-box" id="ch-cat"></div>
          <ul class="legend-list">${slices.map((c) => html`<li>${raw(swatch(c.cls))}<span class="grow">${c.label}</span><b class="num">${money(c.value)}</b><span class="muted num">${Math.round((c.value / (t.approved || 1)) * 100)}%</span></li>`)}</ul></div>
        ${tableView(['Category', 'Approved', 'Claimed', 'Claims'], a.byCategory.map((c) => [c.category, money(c.approved), money(c.claimed), c.count]))}</section>
      ${showByChild ? html`<section class="card chart-card"><h2>By child</h2><p class="muted small">Approved spending per child.</p>
        <div class="chart" id="ch-child"></div>
        <div class="legend">${a.byChild.map((c) => html`<span>${raw(swatch(childClass(c.child_id)))}${c.name}</span>`)}</div>
        ${tableView(['Child', 'Approved', 'Claimed', 'Claims'], a.byChild.map((c) => [c.name, money(c.approved), money(c.claimed), c.count]))}</section>` : ''}
      <section class="card"><h2>Biggest purchases</h2>
        ${a.topItems.length ? html`<ul class="list" id="top">${a.topItems.map((e) => claimItem(e, { showChild: parent && !insightState.child_id }))}</ul>` : html`<p class="muted">Nothing approved yet.</p>`}</section>
    </div>`.s;
  wireClaimClicks(root, () => viewInsights());

  const draw = () => {
    columnChart($('#ch-month'), months.map((m) => ({
      label: fmtMonth(m.month), value: m.approved, tipTitle: fmtMonth(m.month, true),
      tipLines: [`Approved: ${money(m.approved)}`, `Claimed: ${money(m.claimed)}`, `${m.count} claim${m.count === 1 ? '' : 's'}`],
    })), { format: money });
    if (slices.length) {
      donutChart($('#ch-cat'), slices.map((c) => ({
        label: c.label, value: c.value, colorClass: c.cls,
        tipLines: [money(c.value), `${c.count} claim${c.count === 1 ? '' : 's'}`, `${Math.round((c.value / (t.approved || 1)) * 100)}% of spending`],
      })), { format: money, centerLabel: 'approved' });
    }
    if (showByChild) {
      barChart($('#ch-child'), a.byChild.map((c) => ({
        label: c.name, value: c.approved, colorClass: childClass(c.child_id),
        tipLines: [`Approved: ${money(c.approved)}`, `Claimed: ${money(c.claimed)}`, `${c.count} claim${c.count === 1 ? '' : 's'}`],
      })), { format: money, rowHeight: 34 });
    }
  };
  draw();
  if (resizeHandler) window.removeEventListener('resize', resizeHandler);
  let rt;
  resizeHandler = () => { clearTimeout(rt); rt = setTimeout(() => { if ($('#ch-month')) draw(); }, 150); };
  window.addEventListener('resize', resizeHandler);
}

// ---------------------------------------------------------------------------
// Family & account
// ---------------------------------------------------------------------------
/** "Born 21 May 2011 · 15" */
function ageText(dob) {
  const t = todayISO();
  let age = Number(t.slice(0, 4)) - Number(dob.slice(0, 4));
  if (t.slice(5) < dob.slice(5)) age -= 1;
  return `born ${fmtLongDate(dob)} · ${age}`;
}
const fmtLongDate = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

async function viewFamily() {
  const fam = await GET('/api/family');
  const main = $('#main');
  const kids = fam.members.filter((m) => m.role === 'child');
  const parents = fam.members.filter((m) => m.role === 'parent');
  const memberRow = (m) => html`<li class="member ${m.active ? '' : 'inactive'}" data-id="${m.id}">
    <button type="button" class="avatar-btn" data-avatar="${m.id}" title="Change ${m.name}'s avatar">${raw(avatar(m.avatar, { size: 52, label: `${m.name}: ${avatarName(m.avatar)}` }))}<span class="pen">${I('pencil', { size: 12 })}</span></button>
    <div class="main"><span class="title">${m.name}${m.id === state.me.id ? ' (you)' : ''}</span>
      <span class="meta">@${m.username}${m.birth_date ? ` · ${ageText(m.birth_date)}` : ''}${m.active ? '' : ' · inactive'}</span></div>
    <div class="row actions"><button class="btn small" data-edit="${m.id}">Edit</button>
    ${m.role === 'child' && m.active ? html`<a class="btn small" href="#/new?child=${m.id}">${I('plus', { size: 16 })} Claim</a>` : ''}</div></li>`;
  main.innerHTML = html`
    <div class="page-head">${pageTitle('users', 'Family')}</div>
    <div class="grid grid-2">
      <section class="card"><div class="row between"><h2>Kids</h2><button class="btn primary small" data-add="child">${I('plus', { size: 16 })} Add a child</button></div>
        ${kids.length ? html`<ul class="list members">${kids.map(memberRow)}</ul>` : html`<p class="muted">No kids yet. Add one so they can start logging claims.</p>`}
        <p class="hint">Kids log in with their username and a PIN or password you set. Give them the link to this site — it works great on a phone (use “Add to Home Screen”).</p></section>
      <section class="card"><div class="row between"><h2>Parents</h2><button class="btn small" data-add="parent">${I('plus', { size: 16 })} Add a parent</button></div>
        <ul class="list members">${parents.map(memberRow)}</ul></section>
      <section class="card"><div class="row between"><h2 class="with-ico">${I('plane')} Trips</h2><a class="btn small" href="#/trips">Manage trips</a></div>
        <p class="muted">Holiday planners like Europe 2027. Everyone opens them from Holidays on the Home page.</p></section>
      <section class="card"><h2>Settings</h2>
        <form id="fam-form"><div class="field"><label for="fam-name">Family name</label><input id="fam-name" name="name" value="${fam.name}" maxlength="80"></div>
          <div class="field"><label for="fam-cur">Home currency</label><select id="fam-cur" name="currency" ${raw(fam.has_claims ? 'disabled' : '')}>${state.currencies.map((c) => currencyOption(c, fam.currency))}</select>
            <div class="hint">${fam.has_claims ? 'Locked now there are claims, because all balances are kept in it. Kids can still claim in any currency; it’s converted automatically.'
              : 'Balances and payments are kept in this. Claims can be made in any currency.'}</div></div>
          <div class="field"><label for="fam-shop">Shopping list run by</label><select id="fam-shop" name="shopping_approver_id">
            <option value="">${state.me.shopping.approver_name && !fam.shopping_approver_id ? `Automatic (${state.me.shopping.approver_name})` : 'Any parent'}</option>
            ${parents.filter((m) => m.active).map((m) => html`<option value="${m.id}" ${raw(m.id === fam.shopping_approver_id ? 'selected' : '')}>${m.name}</option>`)}</select>
            <div class="hint">Decides what goes on Mum's Shopping List. Their own items go straight on.</div></div>
          <div class="inline-fields">
            <div class="field"><label for="fam-cin">Cabana check-in</label><select id="fam-cin" name="cabana_check_in">${Array.from({ length: 24 }, (_, h) => html`<option value="${h}" ${raw(h === fam.cabana.check_in ? 'selected' : '')}>${hourName(h)}</option>`)}</select></div>
            <div class="field"><label for="fam-cout">Cabana check-out</label><select id="fam-cout" name="cabana_check_out">${Array.from({ length: 24 }, (_, h) => html`<option value="${h}" ${raw(h === fam.cabana.check_out ? 'selected' : '')}>${hourName(h)}</option>`)}</select></div>
          </div>
          <div class="field"><label for="fam-tz">Time zone</label><select id="fam-tz" name="time_zone">${timeZoneOptions(fam.time_zone)}</select>
            <div class="hint">Used for reminder times and for what counts as “today”.</div></div>
          <button class="btn primary">Save</button></form></section>
      <section class="card"><h2 class="with-ico">${I('bell')} Balance reminders</h2>
        <p class="small muted">A push notification about money still owed and claims waiting for review. It only goes out if something is outstanding. Parents and kids can each switch reminders off on their own account page.</p>
        <form id="rem-form">
          <div class="field"><label for="rem-freq">How often</label><select id="rem-freq" name="frequency">
            ${[['off', 'Off'], ['daily', 'Every day'], ['weekly', 'Once a week']].map(([v, l]) => html`<option value="${v}" ${raw(v === fam.reminders.frequency ? 'selected' : '')}>${l}</option>`)}</select></div>
          <div class="inline-fields">
            <div class="field" id="rem-day-field"><label for="rem-day">Day</label><select id="rem-day" name="weekday">
              ${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((d, i) => html`<option value="${i}" ${raw(i === fam.reminders.weekday ? 'selected' : '')}>${d}</option>`)}</select></div>
            <div class="field"><label for="rem-hour">Time</label><select id="rem-hour" name="hour">
              ${Array.from({ length: 24 }, (_, h) => html`<option value="${h}" ${raw(h === fam.reminders.hour ? 'selected' : '')}>${String(h).padStart(2, '0')}:00</option>`)}</select></div>
          </div>
          <div class="row"><button class="btn primary">Save</button><button type="button" class="btn" id="rem-now">Send reminders now</button></div>
        </form></section>
    </div>`.s;
  const syncRemFields = () => {
    const f = $('#rem-freq').value;
    $('#rem-day-field').classList.toggle('hidden', f !== 'weekly');
    $('#rem-hour').disabled = f === 'off';
  };
  syncRemFields();
  $('#rem-freq').addEventListener('change', syncRemFields);
  $('#rem-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    await busy(e.submitter, async () => {
      await PATCH('/api/family', { reminders: { frequency: $('#rem-freq').value, hour: Number($('#rem-hour').value), weekday: Number(f.weekday) } });
      toast('Reminder schedule saved');
    });
  });
  $('#rem-now').addEventListener('click', async (e) => {
    await busy(e.target, async () => {
      const r = await POST('/api/reminders/send');
      const n = r.parents + r.kids;
      toast(n ? `Sent ${n} reminder${n === 1 ? '' : 's'}` : 'Nothing sent: either nothing is outstanding, or nobody has notifications on yet.');
    });
  });
  main.addEventListener('click', (e) => {
    const add = e.target.closest('[data-add]');
    const edit = e.target.closest('[data-edit]');
    const pickAv = e.target.closest('[data-avatar]');
    if (pickAv) {
      const m = fam.members.find((x) => x.id === Number(pickAv.dataset.avatar));
      avatarPicker(m.name, m.avatar, async (key) => {
        await PATCH(`/api/members/${m.id}`, { avatar: key });
        if (m.id === state.me.id) state.me.avatar = key;
        toast(`${m.name}'s avatar saved`);
        render();
      });
    }
    if (add) memberForm({ role: add.dataset.add });
    if (edit) memberForm(fam.members.find((m) => m.id === Number(edit.dataset.edit)));
  });
  $('#fam-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    await busy(e.submitter, async () => {
      const { cabana_check_in: cin, cabana_check_out: cout, ...rest } = Object.fromEntries(new FormData(e.target));
      await PATCH('/api/family', { ...rest, cabana: { check_in: Number(cin), check_out: Number(cout) } });
      state.me = (await GET('/api/me')).me;
      toast('Saved');
      render();
    });
  });
}

// ---------------------------------------------------------------------------
// Bookings: Dad's Taxi and the Cabana
// ---------------------------------------------------------------------------
const TAXI_STATUS = {
  pending: ['pending', 'hourglass', 'Waiting for Dad'],
  confirmed: ['approved', 'check', 'Confirmed'],
  declined: ['rejected', 'x', 'Declined'],
  cancelled: ['rejected', 'circle-x', 'Cancelled'],
};
const taxiPill = (s) => { const [cls, ico, label] = TAXI_STATUS[s]; return html`<span class="pill ${cls}">${I(ico, { size: 14 })}${label}</span>`; };
const fmtDay = (iso) => new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
const fmtTime = (iso) => new Date(`${iso.slice(0, 10)}T${iso.slice(11, 16)}:00`).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
const clockName = (hhmm) => new Date(`2000-01-01T${hhmm}:00`).toLocaleTimeString(undefined, { hour: 'numeric', minute: hhmm.endsWith(':00') ? undefined : '2-digit' }).replace(/\s?([ap])\.?m\.?/i, (_, x) => `${x.toLowerCase()}m`);
const hourName = (h) => clockName(`${String(h).padStart(2, '0')}:00`);
const fmtDays = (a, b) => (a === b ? fmtDay(a) : `${fmtDay(a)} – ${fmtDay(b)}`);
const addDays = (iso, n) => { const d = new Date(`${iso}T12:00:00`); d.setDate(d.getDate() + n); return isoOf(d); };
const personColour = (id) => `who-${((id - 1) % 8) + 1}`;

/** 95 → "1h 35m", 60 → "1h", 45 → "45m" */
const hoursOf = (m) => { m = Math.round(m || 0); const h = Math.floor(m / 60), r = m % 60; return h ? (r ? `${h}h ${r}m` : `${h}h`) : `${r}m`; };
const DRIVE_STATUS = {
  requested: ['pending', 'hourglass', 'Waiting'],
  booked: ['approved', 'check', 'Booked'],
  logged: ['pending', 'signature', 'To sign'],
  signed: ['paid', 'circle-check', 'Signed'],
};
const drivePill = (s) => { const [cls, ico, label] = DRIVE_STATUS[s] || ['rejected', 'x', s]; return html`<span class="pill ${cls}">${I(ico, { size: 14 })}${label}</span>`; };
const DRIVE_SKILLS = ['Parking', 'Reverse parking', 'Roundabouts', 'Highway', 'Merging', 'Peak traffic', 'Rain', 'Country roads', 'Hill starts', 'Three-point turn'];

async function viewDriving() {
  $('#main').innerHTML = html`<div class="page-head">${pageTitle('car', 'Mum & Dad’s Driving School')}</div><div id="drive-body"><p class="muted">Loading…</p></div>`.s;
  await drawDriving($('#drive-body'));
}

async function drawDriving(box) {
  const parent = state.me.role === 'parent';
  const data = await GET('/api/driving');
  const parents = state.people.filter((p) => p.role === 'parent');
  const learners = data.totals;
  const drivers = learners.filter((k) => k.can_drive);
  const T = data.target;
  const startText = (k) => (k.lessons_from ? `Lessons open on ${fmtLongDate(k.lessons_from)}, ${parent ? `${firstName(k.name)}’s` : 'your'} ${data.min_age}th birthday` : `Add ${firstName(k.name)}’s date of birth on the Family page`);
  const daysTo = (iso) => Math.round((Date.parse(`${iso}T12:00:00`) - Date.parse(`${todayISO()}T12:00:00`)) / 864e5);
  const now = new Date();
  const nowISO = `${todayISO()}T${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const bar = (v, max) => html`<span class="dbar"><span data-pct="${Math.min(100, Math.round((v / max) * 100))}"></span></span>`;
  const progress = (k) => (!k.can_drive && !k.minutes ? html`<div class="dprog">
      <div class="dprog-head">${av(k.learner_id, 40)}<div><strong>${k.name}</strong><span class="muted small">${startText(k)}</span></div></div>
      ${k.lessons_from ? html`<p class="dsoon">${I('calendar', { size: 16 })} ${daysTo(k.lessons_from)} days to go</p>` : html`${parent ? html`<a class="btn small" href="#/family">Family page</a>` : ''}`}
    </div>` : html`<div class="dprog">
      <div class="dprog-head">${av(k.learner_id, 40)}<div><strong>${k.name}</strong><span class="muted small">${k.drives} drive${k.drives === 1 ? '' : 's'} signed${k.waiting_minutes ? ` · ${hoursOf(k.waiting_minutes)} waiting to be signed` : ''}</span></div></div>
      <div class="dprog-row"><span>${I('car', { size: 16 })} Total</span>${bar(k.minutes, T.minutes)}<b class="num">${hoursOf(k.minutes)} <span class="muted">/ ${hoursOf(T.minutes)}</span></b></div>
      <div class="dprog-row"><span>${I('moon-star', { size: 16 })} Night</span>${bar(k.night_minutes, T.night_minutes)}<b class="num">${hoursOf(k.night_minutes)} <span class="muted">/ ${hoursOf(T.night_minutes)}</span></b></div>
    </div>`);
  const who = (g) => (parent ? html`${firstName(g.learner_name)} · ` : '');
  const withWho = (g) => (g.supervisor_name ? `with ${firstName(g.supervisor_name)}` : 'with Mum or Dad');
  const lessonRow = (g) => {
    const answer = parent && g.status === 'requested';
    return html`<li class="trip ${g.status}"><details><summary class="trip-line">
        <span class="trip-av">${parent ? av(g.learner_id, 28) : html`<span class="trip-ico">${I('car', { size: 16 })}</span>`}</span>
        <span class="trip-when">${fmtDay(g.start_at)} ${fmtTime(g.start_at)}</span>
        <span class="trip-route">${hoursOf(g.minutes)} ${withWho(g)}</span>
        ${answer ? html`<span class="trip-quick"><button class="btn tiny primary icon-only" data-dconfirm="${g.id}" aria-label="Confirm lesson for ${g.learner_name}">${I('check', { size: 16 })}</button><button class="btn tiny icon-only" data-ddecline="${g.id}" aria-label="Decline lesson for ${g.learner_name}">${I('x', { size: 16 })}</button></span>` : drivePill(g.status)}
      </summary><div class="trip-more">
        <span class="meta">${who(g)}${fmtDay(g.start_at)}, ${fmtTime(g.start_at)} · ${hoursOf(g.minutes)}</span>
        ${g.notes ? html`<span class="meta with-ico">${I('sticky-note', { size: 13 })} ${g.notes}</span>` : ''}
        ${g.decision_note ? html`<span class="meta with-ico">${I('message-circle', { size: 13 })} ${g.decided_by_name}: “${g.decision_note}”</span>` : ''}
        <div class="row actions">${g.start_at <= nowISO ? html`<button class="btn small primary" data-dlog="${g.id}">${I('pencil', { size: 15 })} Log this drive</button>` : ''}
          <button class="btn small danger" data-dcancel="${g.id}">Cancel lesson</button></div>
      </div></details></li>`;
  };
  const driveRow = (g, { sign = false } = {}) => html`<li class="drive-row">
      <div class="drive-main"><strong>${fmtDay(g.start_at)}, ${fmtTime(g.start_at)}</strong>
        <span class="muted small">${who(g)}${hoursOf(g.minutes)}${g.night_minutes ? html` · ${I('moon-star', { size: 13 })} ${hoursOf(g.night_minutes)} at night` : ''} · ${withWho(g)}</span>
        ${g.route || g.skills ? html`<span class="small">${[g.route, g.skills].filter(Boolean).join(' · ')}</span>` : ''}
        ${g.status === 'signed' && g.signed_by_name ? html`<span class="muted small with-ico">${I('signature', { size: 13 })} Signed by ${firstName(g.signed_by_name)}</span>` : ''}</div>
      <div class="drive-act">${sign && parent && g.status === 'logged' ? html`<button class="btn small primary" data-dsign="${g.id}">${I('signature', { size: 15 })} Sign</button>`
        : g.status === 'booked' ? html`<button class="btn small primary" data-dlog="${g.id}">${I('pencil', { size: 15 })} Log it</button>` : drivePill(g.status)}
        ${g.status !== 'signed' || parent ? html`<button class="btn tiny icon-only" data-dcancel="${g.id}" aria-label="Remove this drive">${I('trash-2', { size: 15 })}</button>` : ''}</div>
    </li>`;
  const pick = (name, label, list, value, { either = false } = {}) => html`<div class="field"><label for="${name}">${label}</label><select id="${name}" name="${name}">
      ${either ? html`<option value="">Mum or Dad</option>` : ''}${list.map((p) => html`<option value="${p.id}" ${raw(String(p.id) === String(value) ? 'selected' : '')}>${firstName(p.name)}</option>`)}</select></div>`;
  const lengths = [30, 45, 60, 90, 120];
  box.innerHTML = html`
    <section class="card"><h2 class="with-ico">${I('route')} ${parent ? 'Learner logbooks' : 'Your logbook'}</h2>
      ${learners.length ? learners.map(progress) : html`<p class="muted">Add a child on the Family page first.</p>`}
      <p class="hint">A NSW learner needs ${hoursOf(T.minutes)} of supervised driving, ${hoursOf(T.night_minutes)} of it at night. Only signed drives count.</p>
    </section>
    ${data.to_sign.length ? html`<section class="card"><h2>${parent ? 'Needs you' : 'Waiting for a signature'}</h2>
      <ul class="drive-list">${data.to_sign.map((g) => driveRow(g, { sign: true }))}</ul></section>` : ''}
    <section class="card trips-card"><div class="trips-head"><h2>Coming up</h2></div>
      ${data.upcoming.length ? html`<ul class="trips">${data.upcoming.map(lessonRow)}</ul>` : html`<p class="muted small trips-empty">No lessons booked.</p>`}
    </section>
    ${drivers.length ? html`<section class="card" id="drive-forms">
      <div class="segmented" role="group" aria-label="What to do">
        <button type="button" data-dmode="book" aria-pressed="true">${I('calendar', { size: 18 })} Book a lesson</button>
        <button type="button" data-dmode="log" aria-pressed="false">${I('pencil', { size: 18 })} Log a drive</button>
      </div>
      <form id="dbook" novalidate>
        ${parent ? pick('dl-learner', 'Learner', drivers.map((k) => ({ id: k.learner_id, name: k.name })), drivers[0].learner_id) : ''}
        ${pick('db-sup', 'With', parents, parent ? state.me.id : '', { either: !parent })}
        <div class="inline-fields">
          <div class="field"><label for="db-date">Day</label><input id="db-date" type="date" min="${todayISO()}" value="${addDays(todayISO(), 1)}" required></div>
          <div class="field"><label for="db-time">Time</label><input id="db-time" type="time" value="16:00" required></div>
        </div>
        <div class="field"><label for="db-len">How long</label><select id="db-len">${lengths.map((m) => html`<option value="${m}" ${raw(m === 60 ? 'selected' : '')}>${hoursOf(m)}</option>`)}</select></div>
        <div class="field"><label for="db-notes">What to practise <span class="muted">(optional)</span></label><input id="db-notes" maxlength="500" placeholder="e.g. Reverse parking at the shops"></div>
        <p class="error-text" id="db-err"></p>
        <button class="btn primary">${parent ? 'Book it' : 'Send request'}</button>
      </form>
      <form id="dlogf" class="hidden" novalidate>
        <input type="hidden" id="dg-lesson">
        ${parent ? pick('dg-learner', 'Learner', drivers.map((k) => ({ id: k.learner_id, name: k.name })), drivers[0].learner_id) : ''}
        ${pick('dg-sup', 'Supervised by', parents, parent ? state.me.id : parents[0]?.id)}
        <div class="inline-fields">
          <div class="field"><label for="dg-date">Day</label><input id="dg-date" type="date" max="${todayISO()}" value="${todayISO()}" required></div>
          <div class="field"><label for="dg-time">Started at</label><input id="dg-time" type="time" required></div>
        </div>
        <div class="inline-fields">
          <div class="field"><label for="dg-min">Minutes driving</label><input id="dg-min" type="number" inputmode="numeric" min="1" max="600" value="60" required></div>
          <div class="field"><label for="dg-night">Minutes at night</label><input id="dg-night" type="number" inputmode="numeric" min="0" max="600" value="0"></div>
        </div>
        <p class="hint">Night is from sunset to sunrise. <button type="button" class="linklike" data-allnight>All of it was at night</button></p>
        <div class="field"><label for="dg-route">Where you drove <span class="muted">(optional)</span></label><input id="dg-route" maxlength="200" placeholder="e.g. Home to Manly and back"></div>
        <div class="field"><span class="label">Skills practised <span class="muted">(optional)</span></span>
          <div class="chips" id="dg-skills">${DRIVE_SKILLS.map((k) => html`<button type="button" class="chip" aria-pressed="false" data-skill="${k}">${k}</button>`)}</div></div>
        <div class="field"><label for="dg-notes">Notes <span class="muted">(optional)</span></label><input id="dg-notes" maxlength="500"></div>
        <p class="error-text" id="dg-err"></p>
        <button class="btn primary">${parent ? 'Add to the logbook' : 'Log it and ask for a signature'}</button>
        ${parent ? '' : html`<p class="hint">Your drive counts once the parent who supervised signs it.</p>`}
      </form>
    </section>` : learners.length ? html`<section class="card"><p class="muted">${parent ? 'Nobody is old enough for driving lessons yet. Lessons open on each child’s 16th birthday.' : 'Booking opens on your 16th birthday.'}</p></section>` : ''}
    <section class="card"><div class="row between"><h2>Logbook</h2>${data.log.length ? html`<button class="btn small" data-dcsv>${I('download', { size: 15 })} Download</button>` : ''}</div>
      ${data.log.length ? html`<ul class="drive-list">${data.log.map((g) => driveRow(g))}</ul>` : html`<p class="muted small">Signed drives show here.</p>`}
    </section>`.s;

  // Inline styles are blocked by the page's security policy, so bar widths are set from here.
  $$('[data-pct]', box).forEach((el) => { el.style.width = `${el.dataset.pct}%`; });
  // Book or log
  const mode = (m) => {
    $$('[data-dmode]', box).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.dmode === m)));
    $('#dbook')?.classList.toggle('hidden', m !== 'book');
    $('#dlogf')?.classList.toggle('hidden', m !== 'log');
  };
  $$('[data-dmode]', box).forEach((b) => b.addEventListener('click', () => mode(b.dataset.dmode)));
  if ($('#dg-time')) $('#dg-time').value = `${String(Math.max(0, now.getHours() - 1)).padStart(2, '0')}:00`;
  $('[data-allnight]', box)?.addEventListener('click', () => { $('#dg-night').value = $('#dg-min').value; });
  $('#dg-skills')?.addEventListener('click', (e) => {
    const c = e.target.closest('[data-skill]');
    if (c) c.setAttribute('aria-pressed', String(c.getAttribute('aria-pressed') !== 'true'));
  });
  $('#dbook')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    await busy(e.submitter, async () => {
      try {
        const b = { start_at: `${$('#db-date').value}T${$('#db-time').value}`, minutes: Number($('#db-len').value), notes: $('#db-notes').value };
        if ($('#db-sup').value) b.supervisor_id = Number($('#db-sup').value);
        if (parent) b.learner_id = Number($('#dl-learner').value);
        await POST('/api/driving', b);
        toast(parent ? 'Lesson booked' : 'Request sent');
        render();
      } catch (err) { $('#db-err').textContent = err.message; }
    });
  });
  $('#dlogf')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    await busy(e.submitter, async () => {
      try {
        const b = {
          start_at: `${$('#dg-date').value}T${$('#dg-time').value}`, minutes: Number($('#dg-min').value), night_minutes: Number($('#dg-night').value || 0),
          supervisor_id: Number($('#dg-sup').value), route: $('#dg-route').value, notes: $('#dg-notes').value,
          skills: $$('#dg-skills [aria-pressed="true"]').map((c) => c.dataset.skill).join(', '),
        };
        if ($('#dg-lesson').value) b.lesson_id = Number($('#dg-lesson').value);
        else if (parent) b.learner_id = Number($('#dg-learner').value);
        await POST('/api/driving/log', b);
        toast(parent ? 'Added to the logbook' : 'Logged. Waiting for a signature');
        render();
      } catch (err) { $('#dg-err').textContent = err.message; }
    });
  });

  box.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-dconfirm], [data-ddecline], [data-dcancel], [data-dsign], [data-dlog], [data-dcsv]');
    if (!btn) return;
    e.preventDefault();
    const all = [...data.upcoming, ...data.to_sign, ...data.log];
    if (btn.dataset.dconfirm) await busy(btn, async () => { await POST(`/api/driving/${btn.dataset.dconfirm}/decision`, { decision: 'confirm' }); toast('Lesson confirmed'); render(); });
    if (btn.dataset.dsign) await busy(btn, async () => { await POST(`/api/driving/${btn.dataset.dsign}/sign`); toast('Signed'); render(); });
    if (btn.dataset.ddecline) {
      const m = modal(html`${modalHead('Decline this lesson?')}
        <form id="ddec-form"><div class="field"><label for="ddec-note">Message <span class="muted">(optional)</span></label>
          <input id="ddec-note" maxlength="300" placeholder="e.g. How about Saturday morning?"></div>
          <div class="row"><button class="btn danger solid">Decline</button><button type="button" class="btn" data-close>Back</button></div></form>`.s);
      $('#ddec-form', m.root).addEventListener('submit', async (ev) => {
        ev.preventDefault();
        await busy(ev.submitter, async () => {
          await POST(`/api/driving/${btn.dataset.ddecline}/decision`, { decision: 'decline', note: $('#ddec-note', m.root).value });
          m.close(); toast('Lesson declined'); render();
        });
      });
    }
    if (btn.dataset.dcancel && await confirmBox('Remove this lesson or drive?', { ok: 'Remove', danger: true })) {
      await busy(btn, async () => { await POST(`/api/driving/${btn.dataset.dcancel}/cancel`); toast('Removed'); render(); });
    }
    if (btn.dataset.dlog) {
      const g = all.find((x) => String(x.id) === btn.dataset.dlog);
      if (!g) return;
      mode('log');
      $('#dg-lesson').value = g.id;
      $('#dg-date').value = g.start_at.slice(0, 10);
      $('#dg-time').value = g.start_at.slice(11, 16);
      $('#dg-min').value = g.minutes;
      if (g.supervisor_id) $('#dg-sup').value = g.supervisor_id;
      if ($('#dg-learner')) { $('#dg-learner').value = g.learner_id; $('#dg-learner').disabled = true; }
      $('#drive-forms').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    if (btn.hasAttribute('data-dcsv')) {
      const rows = [['Learner', 'Date', 'Start', 'Minutes', 'Night minutes', 'Supervisor', 'Route', 'Skills', 'Notes', 'Signed by']]
        .concat(data.log.slice().reverse().map((g) => [g.learner_name, g.start_at.slice(0, 10), g.start_at.slice(11, 16), g.minutes, g.night_minutes, g.supervisor_name || '', g.route || '', g.skills || '', g.notes || '', g.signed_by_name || '']));
      const csv = rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\r\n');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
      a.download = 'driving-logbook.csv';
      a.click();
    }
  });
}

async function viewTaxi() {
  $('#main').innerHTML = html`<div class="page-head">${pageTitle('car-taxi-front', "Dad's Taxi")}</div><div id="booking-body"><p class="muted">Loading…</p></div><div id="cal-sub"></div>`.s;
  await drawTaxi($('#booking-body'));
  await drawCalendarLink($('#cal-sub'));
}

async function viewCabana() {
  $('#main').innerHTML = html`<div class="page-head">${pageTitle('tree-palm', 'The Cabana')}</div><div id="booking-body"><p class="muted">Loading…</p></div><div id="cal-sub"></div>`.s;
  await drawCabana($('#booking-body'));
  await drawCalendarLink($('#cal-sub'));
}

/** A private calendar subscription with everyone's lifts and Cabana stays, for the phone's calendar app. */
async function drawCalendarLink(box) {
  const link = await GET('/api/calendar/link');
  const parent = state.me.role === 'parent';
  box.innerHTML = html`<section class="card cal-sub">
    <h2 class="with-ico">${I('calendar-plus')} Put these in your phone's calendar</h2>
    <p class="small muted">${parent ? 'All lifts and Cabana stays' : 'Your lifts and everyone’s Cabana stays'} appear in your calendar and update by themselves.</p>
    <div class="row">
      <a class="btn primary" href="${link.webcal}">${I('smartphone', { size: 18 })} Add to iPhone Calendar</a>
      <button type="button" class="btn" data-copy-cal>${I('copy', { size: 18 })} Copy link</button>
    </div>
    <details class="table-view"><summary>How it works</summary>
      <p class="small">On iPhone, tap <b>Add to iPhone Calendar</b>, then <b>Subscribe</b> and <b>Add</b>. The calendar is called “${state.me.family.name}: Taxi &amp; Cabana” and checks for changes every hour or so. For Google Calendar, copy the link and use <b>Other calendars → From URL</b>.</p>
      <p class="small">The link is private to you. If it gets shared by mistake, <button type="button" class="linklike" data-reset-cal>make a new link</button> and subscribe again.</p>
    </details></section>`.s;
  $('[data-copy-cal]', box).addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(link.https); toast('Calendar link copied'); } catch { prompt('Copy this calendar link:', link.https); }
  });
  $('[data-reset-cal]', box).addEventListener('click', async () => {
    if (await confirmBox('Make a new calendar link? The old one stops working, so any phone using it will need to subscribe again.', { ok: 'Make new link' })) {
      await POST('/api/calendar/reset'); toast('New link made. Subscribe again on your phone.'); drawCalendarLink(box);
    }
  });
}

async function drawTaxi(box) {
  const parent = state.me.role === 'parent';
  const [upcoming, done] = await Promise.all([GET('/api/taxi?scope=upcoming'), GET('/api/taxi?scope=done')]);
  const kids = parent ? (state.children || []).filter((k) => k.active) : [];
  const dayWord = (iso) => {
    const d = iso.slice(0, 10);
    if (d === todayISO()) return 'Today';
    if (d === addDays(todayISO(), 1)) return 'Tomorrow';
    if (d === addDays(todayISO(), -1)) return 'Yesterday';
    return fmtDay(d);
  };
  const when = (t) => (t.asap ? html`<b class="asap">${I('zap', { size: 13 })} ASAP</b>` : html`${dayWord(t.pickup_at)} ${fmtTime(t.pickup_at)}`);
  // One compact line per trip; tap it to see notes and the buttons.
  const trip = (t, { quick = true } = {}) => {
    const mine = !parent && t.child_id === state.me.id;
    const canCancel = parent ? t.status === 'confirmed' : mine && ['pending', 'confirmed'].includes(t.status);
    const answer = parent && t.status === 'pending';
    const extra = t.notes || t.decision_note || t.return_at || (t.status === 'cancelled' && t.cancelled_by_name) || canCancel || t.asap;
    const line = html`<span class="trip-av">${parent ? av(t.child_id, 28) : html`<span class="trip-ico">${I('car-taxi-front', { size: 16 })}</span>`}</span>
      <span class="trip-when">${when(t)}</span>
      <span class="trip-route">${t.from_place} ${I('arrow-right', { size: 13, cls: 'arrow' })} ${t.to_place}${t.return_at ? html` <span class="muted">&amp; back</span>` : ''}</span>
      ${answer && quick ? html`<span class="trip-quick"><button class="btn tiny primary icon-only" data-confirm="${t.id}" aria-label="Confirm lift for ${t.child_name}">${I('check', { size: 16 })}</button><button class="btn tiny icon-only" data-decline="${t.id}" aria-label="Decline lift for ${t.child_name}">${I('x', { size: 16 })}</button></span>` : !quick && t.status === 'confirmed' ? html`<span class="pill paid">${I('check', { size: 13 })} Done</span>` : taxiPill(t.status)}`;
    if (!extra) return html`<li class="trip ${t.status}"><div class="trip-line">${line}</div></li>`;
    return html`<li class="trip ${t.status}"><details><summary class="trip-line">${line}</summary>
      <div class="trip-more">
        <span class="meta">${parent ? `${t.child_name} · ` : ''}${t.asap ? `ASAP, asked ${dayWord(t.pickup_at)} ${fmtTime(t.pickup_at)}` : `${fmtDay(t.pickup_at)}, ${fmtTime(t.pickup_at)}`}${t.return_at ? ` · back ${fmtTime(t.return_at)}` : ''}</span>
        ${t.notes ? html`<span class="meta with-ico">${I('sticky-note', { size: 13 })} ${t.notes}</span>` : ''}
        ${t.decision_note ? html`<span class="meta with-ico">${I('message-circle', { size: 13 })} ${t.decided_by_name}: “${t.decision_note}”</span>` : ''}
        ${t.status === 'cancelled' && t.cancelled_by_name ? html`<span class="meta">Cancelled by ${t.cancelled_by_name}</span>` : ''}
        ${canCancel ? html`<div class="row actions"><button class="btn small danger" data-cancel="${t.id}">Cancel lift</button></div>` : ''}
      </div></details></li>`;
  };
  // Suggest the next whole hour; late at night, suggest 8am tomorrow instead.
  const later = new Date(Date.now() + 60 * 6e4);
  if (later.getHours() >= 21 || later.getDate() !== new Date().getDate()) {
    if (later.getDate() === new Date().getDate()) later.setDate(later.getDate() + 1);
    later.setHours(8);
  }
  const startDay = isoOf(later);
  const waiting = upcoming.filter((t) => t.status === 'pending').length;
  box.innerHTML = html`
    <section class="card trips-card">
      <div class="trips-head"><h2>Coming up</h2>${upcoming.length ? html`<span class="muted small">${upcoming.length} trip${upcoming.length === 1 ? '' : 's'}${waiting ? ` · ${waiting} waiting` : ''}</span>` : ''}</div>
      ${upcoming.length ? html`<ul class="trips">${upcoming.map((t) => trip(t))}</ul>` : html`<p class="muted small trips-empty">No lifts booked.</p>`}
    </section>
    <div class="grid grid-2 taxi-below">
      <section class="card"><h2>${parent ? 'Book a lift' : 'Ask Dad for a lift'}</h2>
        <form id="taxi-form" novalidate>
          ${parent ? html`<div class="field"><label for="tx-kid">Who for</label><select id="tx-kid" name="child_id" required>
            ${kids.map((k) => html`<option value="${k.child_id}">${k.name}</option>`)}</select></div>` : ''}
          <div class="field"><span class="label" id="tx-when-label">When</span>
            <div class="segmented" role="group" aria-labelledby="tx-when-label">
              <button type="button" data-when="asap" aria-pressed="true">${I('zap', { size: 18 })} ASAP</button>
              <button type="button" data-when="later" aria-pressed="false">${I('calendar', { size: 18 })} Date &amp; time</button>
            </div></div>
          <div class="inline-fields hidden" id="tx-when-fields">
            <div class="field"><label for="tx-date">Day</label><input id="tx-date" name="date" type="date" min="${todayISO()}" value="${startDay}" required></div>
            <div class="field"><label for="tx-time">Pick-up time</label><input id="tx-time" name="time" type="time" value="${String(later.getHours()).padStart(2, '0')}:00" required></div>
          </div>
          <div class="field"><label for="tx-from">From</label><input id="tx-from" name="from_place" maxlength="120" placeholder="e.g. School" required autocomplete="off"></div>
          <div class="field"><label for="tx-to">To</label><input id="tx-to" name="to_place" maxlength="120" placeholder="e.g. Home" required autocomplete="off"></div>
          <div class="field"><label class="row"><input type="checkbox" id="tx-ret-on"> Return trip too</label></div>
          <div class="field hidden" id="tx-ret-field"><label for="tx-ret">Pick me up again at</label><input id="tx-ret" name="return_time" type="time"></div>
          <div class="field"><label for="tx-notes">Notes <span class="muted">(optional)</span></label><input id="tx-notes" name="notes" maxlength="500" placeholder="e.g. Bringing a friend"></div>
          <p class="error-text" id="tx-err"></p>
          <button class="btn primary">${parent ? 'Book it' : 'Send request'}</button>
        </form></section>
      <section class="card trips-card done-card">
        <div class="trips-head"><h2>Done this week</h2>${parent && done.length ? html`<button class="btn small" data-clear-trips>${I('trash-2', { size: 15 })} Clear trips</button>` : ''}</div>
        ${done.length ? html`<ul class="trips">${done.map((t) => trip(t, { quick: false }))}</ul>
          <p class="hint">Trips drop off this list a week after they happen.</p>` : html`<p class="muted small trips-empty">Finished trips from the last week show here.</p>`}
      </section>
    </div>`.s;
  if (parent && !kids.length) $('#taxi-form').innerHTML = html`<p class="muted">Add a child on the Family page first.</p>`.s;
  let asap = true;
  $$('[data-when]', box).forEach((b) => b.addEventListener('click', () => {
    asap = b.dataset.when === 'asap';
    $$('[data-when]', box).forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    $('#tx-when-fields').classList.toggle('hidden', asap);
  }));
  $('#tx-ret-on')?.addEventListener('change', (e) => {
    $('#tx-ret-field').classList.toggle('hidden', !e.target.checked);
    if (e.target.checked && !$('#tx-ret').value) {
      const base = asap ? new Date() : null;
      const [h, m] = asap ? [base.getHours(), base.getMinutes() < 30 ? 0 : 30] : $('#tx-time').value.split(':').map(Number);
      $('#tx-ret').value = `${String(Math.min(h + 2, 23)).padStart(2, '0')}:${String(m || 0).padStart(2, '0')}`;
    }
  });
  $('#taxi-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    await busy(e.submitter, async () => {
      try {
        if (!asap && (!f.date || !f.time)) throw new Error('Choose the day and time');
        const day = asap ? todayISO() : f.date;
        const body = {
          ...(asap ? { asap: true } : { pickup_at: `${f.date}T${f.time}` }), from_place: f.from_place, to_place: f.to_place, notes: f.notes,
          return_at: $('#tx-ret-on').checked && f.return_time ? `${day}T${f.return_time}` : undefined,
        };
        if (parent) body.child_id = Number(f.child_id);
        await POST('/api/taxi', body);
        toast(parent ? 'Lift booked' : asap ? 'ASAP request sent to Dad' : 'Request sent to Dad');
        render();
      } catch (err) { $('#tx-err').textContent = err.message; }
    });
  });
  box.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-confirm], [data-decline], [data-cancel], [data-clear-trips]');
    if (!btn) return;
    e.preventDefault(); // buttons inside a trip line shouldn't also open it
    if (btn.hasAttribute('data-clear-trips')) {
      if (await confirmBox('Clear the finished trips?', { ok: 'Clear trips' })) {
        await busy(btn, async () => { const r = await POST('/api/taxi/clear-done'); toast(`Cleared ${r.cleared} trip${r.cleared === 1 ? '' : 's'}`); render(); });
      }
      return;
    }
    if (btn.dataset.confirm) await busy(btn, async () => { await POST(`/api/taxi/${btn.dataset.confirm}/decision`, { decision: 'confirm' }); toast('Lift confirmed'); render(); });
    if (btn.dataset.decline) {
      const m = modal(html`${modalHead('Decline this lift?')}
        <form id="dec-form"><div class="field"><label for="dec-note">Message <span class="muted">(optional)</span></label>
          <input id="dec-note" maxlength="300" placeholder="e.g. Can you get the bus this time?"></div>
          <div class="row"><button class="btn danger solid">Decline</button><button type="button" class="btn" data-close>Back</button></div></form>`.s);
      $('#dec-form', m.root).addEventListener('submit', async (ev) => {
        ev.preventDefault();
        await busy(ev.submitter, async () => {
          await POST(`/api/taxi/${btn.dataset.decline}/decision`, { decision: 'decline', note: $('#dec-note', m.root).value });
          m.close(); toast('Lift declined'); render();
        });
      });
    }
    if (btn.dataset.cancel && await confirmBox('Cancel this lift?', { ok: 'Cancel lift', danger: true })) {
      await busy(btn, async () => { await POST(`/api/taxi/${btn.dataset.cancel}/cancel`); toast('Lift cancelled'); render(); });
    }
  });
}

async function drawCabana(box) {
  const parent = state.me.role === 'parent';
  const [bookings, fam] = await Promise.all([GET(`/api/cabana?from=${addDays(todayISO(), -62)}`), parent ? GET('/api/family') : null]);
  const people = parent ? fam.members.filter((m) => m.active) : [];
  const byDay = new Map();
  for (const k of bookings) for (let d = k.start_date; d <= k.end_date; d = addDays(d, 1)) byDay.set(d, k);
  let month = (state.cabanaMonth ||= todayISO().slice(0, 7));
  const upcoming = bookings.filter((k) => k.end_date >= todayISO());
  const canCancel = (k) => parent || k.user_id === state.me.id || k.created_by === state.me.id;
  const times = state.me.family.cabana || { check_in: 18, check_out: 8 };
  const lateChoices = [];
  for (let h = times.check_out + 1; h < times.check_in; h++) lateChoices.push(`${String(h).padStart(2, '0')}:00`);
  const lateSelect = (id, selected) => html`<select id="${id}">${lateChoices.map((t) => html`<option value="${t}" ${raw(t === selected ? 'selected' : '')}>${clockName(t)}</option>`)}</select>`;
  const stay = (k) => `${fmtDay(k.check_in_at)}, ${clockName(k.check_in_at.slice(11))} → ${fmtDay(k.check_out_at)}, ${clockName(k.check_out_at.slice(11))}`;
  const lateLine = (k) => {
    if (!k.late_status) return '';
    const t = clockName(k.late_checkout);
    if (k.late_status === 'pending') return html`<span class="meta late pending">${I('hourglass', { size: 13 })} Asked for a late checkout at ${t}, waiting for a parent</span>`;
    if (k.late_status === 'approved') return html`<span class="meta late ok">${I('moon', { size: 13 })} Late checkout at ${t}${k.late_note ? ` · “${k.late_note}”` : ''}</span>`;
    return html`<span class="meta late no">${I('x', { size: 13 })} Late checkout at ${t} not approved${k.late_note ? ` · “${k.late_note}”` : ''}</span>`;
  };

  // Each square is a day: the top-left half is its morning (until check-out), the bottom-right half its evening (from check-in).
  // A night fills the evening it starts and the next morning. "Morning use" holds the evening without anyone in it.
  const half = (k, part) => {
    if (!k) return '';
    const held = part === 'pm' && k.morning_only;
    return html`<span class="half ${part} ${personColour(k.user_id)} ${held ? 'held' : 'on'}"></span>
      <span class="half-ini ${part} ${held ? 'held' : ''}" aria-hidden="true">${firstName(k.user_name).charAt(0)}</span>`;
  };
  const halfText = (k, part) => (!k ? 'free' : part === 'pm' && k.morning_only ? `held for ${k.user_name}, nobody in` : k.user_name);
  const calendar = () => {
    const first = new Date(`${month}-01T12:00:00`);
    const startPad = (first.getDay() + 6) % 7; // weeks start on Monday
    const days = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
    const cells = [];
    for (let i = 0; i < startPad; i++) cells.push(html`<div class="cal-cell empty"></div>`);
    for (let d = 1; d <= days; d++) {
      const iso = `${month}-${String(d).padStart(2, '0')}`;
      const pm = byDay.get(iso);
      const am = byDay.get(addDays(iso, -1));
      const past = iso < todayISO();
      const label = `${fmtDay(iso)}. Morning: ${halfText(am, 'am')}. Evening: ${halfText(pm, 'pm')}.`;
      const inner = html`${half(am, 'am')}${half(pm, 'pm')}${am || pm ? html`<span class="diag"></span>` : ''}<span class="d">${d}</span>`;
      const cls = `${past ? 'past' : ''} ${iso === todayISO() ? 'today' : ''}`;
      cells.push(am || pm
        ? html`<button type="button" class="cal-cell booked ${cls}" data-show="${iso}" data-iso="${iso}" aria-label="${label} Tap to see the booking.">${inner}</button>`
        : past
          ? html`<div class="cal-cell ${cls}" data-iso="${iso}" role="img" aria-label="${label}">${inner}</div>`
          : html`<button type="button" class="cal-cell free ${cls}" data-day="${iso}" data-iso="${iso}" aria-label="${label} Tap to book this night.">${inner}</button>`);
    }
    return html`<div class="cal-head"><button type="button" class="btn small icon-only" data-month="-1" aria-label="Previous month">‹</button>
        <h3>${first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</h3>
        <button type="button" class="btn small icon-only" data-month="1" aria-label="Next month">›</button></div>
      <div class="cal">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => html`<div class="cal-dow">${d}</div>`)}${cells}</div>
      ${monthPeople().length ? html`<div class="cal-people">${monthPeople().map((k) => html`<span class="person-chip ${personColour(k.user_id)}"><span class="dot">${firstName(k.user_name).charAt(0)}</span>${firstName(k.user_name)}</span>`)}</div>` : ''}
      <div class="cal-key">
        <span><span class="key-cell"><span class="half am who-1 on"></span></span>Morning, until ${hourName(times.check_out)}</span>
        <span><span class="key-cell"><span class="half pm who-1 on"></span></span>Evening, from ${hourName(times.check_in)}</span>
        <span><span class="key-cell"><span class="half pm who-1 held"></span></span>Held, nobody in (morning use)</span>
      </div>
      <p class="cal-picked hidden" id="cal-picked" role="status"></p>
      <p class="hint">A night fills the evening you book and the next morning. Tap a booked day to see who has it, or a free day to start a booking.</p>`;
  };
  // Everyone with a booking showing this month, for the colour key.
  function monthPeople() {
    const seen = new Map();
    const first = `${month}-01`;
    const last = `${month}-31`;
    for (const k of bookings) if (k.start_date <= last && addDays(k.end_date, 1) >= first && !seen.has(k.user_id)) seen.set(k.user_id, k);
    return [...seen.values()];
  }

  box.innerHTML = html`
    <div class="grid grid-2">
      <section class="card"><div id="cal-box">${calendar()}</div></section>
      <section class="card"><h2>Book the Cabana</h2>
        <p class="small muted">First come, first served. Check in from ${hourName(times.check_in)}, check out by ${hourName(times.check_out)} the next morning, unless a late checkout is approved.</p>
        <form id="cab-form" novalidate>
          ${parent ? html`<div class="field"><label for="cab-who">Who for</label><select id="cab-who" name="user_id">
            ${people.map((m) => html`<option value="${m.id}" ${raw(m.id === state.me.id ? 'selected' : '')}>${m.name}${m.id === state.me.id ? ' (me)' : ''}</option>`)}</select></div>` : ''}
          <div class="inline-fields">
            <div class="field"><label for="cab-from">Check in <span class="muted">(${hourName(times.check_in)})</span></label><input id="cab-from" name="start_date" type="date" min="${todayISO()}" required></div>
            <div class="field"><label for="cab-to">Check out <span class="muted">(${hourName(times.check_out)})</span></label><input id="cab-to" name="check_out_date" type="date" min="${addDays(todayISO(), 1)}" required></div>
          </div>
          <p class="hint" id="cab-nights"></p>
          <div class="field"><label class="row"><input type="checkbox" id="cab-morning"> Morning use only</label>
            <div class="hint">For using it early, like the trainer. The night before is held so nobody sleeps there, and the calendar shows the evening as held, not occupied.</div></div>
          <div class="field"><label class="row"><input type="checkbox" id="cab-late-on"> ${parent ? 'Late checkout' : 'Ask for a late checkout'}</label></div>
          <div class="field hidden" id="cab-late-field"><label for="cab-late">Leave by</label>${lateSelect('cab-late', lateChoices[Math.min(2, lateChoices.length - 1)])}
            ${parent ? '' : html`<div class="hint">A parent will say yes or no. Until then, check-out is ${hourName(times.check_out)}.</div>`}</div>
          <div class="field"><label for="cab-note">What for <span class="muted">(optional)</span></label><input id="cab-note" name="note" maxlength="300" placeholder="e.g. Sleepover with Mia"></div>
          <p class="error-text" id="cab-err"></p>
          <button class="btn primary">Book it</button>
        </form></section>
      <section class="card"><h2>Coming up</h2>
        ${upcoming.length ? html`<ul class="list bookings">${upcoming.map((k) => {
          const mine = canCancel(k);
          const askable = mine && k.check_out_at.slice(0, 10) >= todayISO();
          return html`<li class="booking">
          <span class="lead">${av(k.user_id, 42)}</span>
          <div class="main"><span class="title">${k.user_name} · ${k.morning_only ? html`${k.nights === 1 ? 'morning' : `${k.nights} mornings`} <span class="pill approved">${I('sun', { size: 13 })} Morning use</span>` : `${k.nights} night${k.nights === 1 ? '' : 's'}`}</span>
            <span class="meta">${k.morning_only ? html`Using it ${k.nights === 1 ? 'the morning of' : 'mornings to'} ${fmtDay(k.check_out_at)}, until ${clockName(k.check_out_at.slice(11))} · the night before is held` : stay(k)}</span>${k.note ? html`<span class="meta">${k.note}</span>` : ''}${lateLine(k)}</div>
          <div class="side"></div>
          ${mine ? html`<div class="row actions">
            ${parent && k.late_status === 'pending' ? html`<button class="btn small primary" data-late-yes="${k.id}">${I('check', { size: 16 })} Allow late checkout</button><button class="btn small" data-late-no="${k.id}">${I('x', { size: 16 })} No</button>` : ''}
            ${askable && k.late_status !== 'pending' ? html`<button class="btn small" data-late-ask="${k.id}">${I('moon', { size: 16 })} ${k.late_status === 'approved' ? 'Change checkout' : parent ? 'Late checkout' : 'Ask for late checkout'}</button>` : ''}
            ${askable && k.late_status === 'pending' && !parent ? html`<button class="btn small" data-late-ask="${k.id}">Change time</button><button class="btn small" data-late-withdraw="${k.id}">Withdraw request</button>` : ''}
            <button class="btn small danger" data-cancel-cabana="${k.id}">Cancel</button>
          </div>` : ''}</li>`;
        })}</ul>`
          : html`<div class="empty">${emptyBlock('tree-palm', 'Nobody has booked the Cabana yet.')}</div>`}</section>
    </div>`.s;

  const from = $('#cab-from');
  const to = $('#cab-to');
  const showNights = () => {
    const n = from.value && to.value ? Math.round((Date.parse(to.value) - Date.parse(from.value)) / 864e5) : 0;
    const text = n > 0 ? `${n} night${n === 1 ? '' : 's'}: ${fmtDay(from.value)}, ${hourName(times.check_in)} → ${fmtDay(to.value)}, ${hourName(times.check_out)}` : '';
    $('#cab-nights').textContent = text;
    // Light up the chosen evenings and mornings on the calendar.
    $$('#cal-box [data-day], #cal-box .cal-cell').forEach((c) => c.classList.remove('pick-pm', 'pick-am'));
    if (n > 0) {
      for (let d = from.value; d < to.value; d = addDays(d, 1)) {
        $(`#cal-box [data-iso="${d}"]`)?.classList.add('pick-pm');
        $(`#cal-box [data-iso="${addDays(d, 1)}"]`)?.classList.add('pick-am');
      }
    }
    const sel = $('#cal-picked');
    if (sel) { sel.textContent = text ? `Selected ${text}. Fill in the form below to book.` : ''; sel.classList.toggle('hidden', !text); }
  };
  from.addEventListener('change', () => {
    to.min = addDays(from.value, 1);
    if (!to.value || to.value <= from.value) to.value = addDays(from.value, 1);
    showNights();
  });
  to.addEventListener('change', showNights);
  $('#cab-late-on').addEventListener('change', (e) => $('#cab-late-field').classList.toggle('hidden', !e.target.checked));
  const calBox = $('#cal-box');
  calBox.addEventListener('click', (e) => {
    const nav = e.target.closest('[data-month]');
    if (nav) {
      const d = new Date(`${month}-15T12:00:00`);
      d.setMonth(d.getMonth() + Number(nav.dataset.month));
      month = state.cabanaMonth = isoOf(d).slice(0, 7);
      calBox.innerHTML = calendar().s;
      showNights();
      return;
    }
    const show = e.target.closest('[data-show]');
    if (show) { showDay(show.dataset.show); return; }
    const day = e.target.closest('[data-day]');
    if (day) pickNight(day.dataset.day);
  });
  function pickNight(night) {
    {
      // First tap picks the first night; a later night extends the stay to include it.
      const oneNight = from.value && to.value === addDays(from.value, 1);
      if (from.value && oneNight && night > from.value) to.value = addDays(night, 1);
      else { from.value = night; to.value = addDays(night, 1); }
      to.min = addDays(from.value, 1);
      // Stay put: no scrolling and no keyboard popping up. The chosen nights light up instead.
      showNights();
    }
  }
  // The bookings on a day: who has the morning and who has the evening, with the details.
  function showDay(iso) {
    const am = byDay.get(addDays(iso, -1));
    const pm = byDay.get(iso);
    const list = [...new Set([am, pm].filter(Boolean))];
    const part = (k) => (k === am && k === pm ? 'Morning and evening' : k === am ? 'Morning' : k.morning_only ? 'Evening held (nobody in)' : 'Evening');
    const m = modal(html`${modalHead(fmtDay(iso))}
      <ul class="day-bookings">${list.map((k) => html`<li class="${personColour(k.user_id)}">
        <div class="who">${av(k.user_id, 52)}<div><strong>${k.user_name}</strong><span class="muted small">${part(k)}</span></div></div>
        <p class="when">${k.morning_only
          ? html`${I('sun', { size: 16 })} Morning use: ${k.nights === 1 ? '' : `${k.nights} mornings to `}${fmtDay(k.check_out_at)}, until ${clockName(k.check_out_at.slice(11))}<br><span class="muted small">The night before is held so nobody sleeps there.</span>`
          : html`${I('moon', { size: 16 })} ${stay(k)} · ${k.nights} night${k.nights === 1 ? '' : 's'}`}</p>
        ${k.note ? html`<p class="muted">${k.note}</p>` : ''}${lateLine(k)}
        ${canCancel(k) ? html`<button class="btn small danger" data-modal-cancel="${k.id}">Cancel booking</button>` : ''}
      </li>`)}</ul>
      ${!pm && iso >= todayISO() ? html`<button class="btn primary" data-modal-book="${iso}">Book from this evening</button>` : ''}`.s);
    m.root.addEventListener('click', async (e) => {
      const book = e.target.closest('[data-modal-book]');
      if (book) { m.close(); pickNight(book.dataset.modalBook); return; }
      const cancel = e.target.closest('[data-modal-cancel]');
      if (cancel && await confirmBox('Cancel this Cabana booking?', { ok: 'Cancel booking', danger: true })) {
        await busy(cancel, async () => { await POST(`/api/cabana/${cancel.dataset.modalCancel}/cancel`); m.close(); toast('Booking cancelled'); render(); });
      }
    });
  }

  $('#cab-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    await busy(e.submitter, async () => {
      try {
        if (!f.start_date) throw new Error('Choose the check-in day');
        if (!f.check_out_date) throw new Error('Choose the check-out day');
        const late = $('#cab-late-on').checked ? $('#cab-late').value : undefined;
        await POST('/api/cabana', { ...f, late_checkout: late, morning_only: $('#cab-morning').checked, user_id: f.user_id ? Number(f.user_id) : undefined });
        toast(late && !parent ? 'Booked. Late checkout asked for' : 'The Cabana is booked');
        render();
      } catch (err) { $('#cab-err').textContent = err.message; }
    });
  });
  const lateForm = (k) => {
    const m = modal(html`${modalHead(parent ? 'Late checkout' : 'Ask for a late checkout')}
      <p>${k.user_name}: ${stay(k)}</p>
      <form id="late-form"><div class="field"><label for="late-time">Leave by</label>${lateSelect('late-time', k.late_checkout || lateChoices[Math.min(2, lateChoices.length - 1)])}
        <div class="hint">${parent ? 'Approved straight away.' : 'A parent will get a notification and say yes or no.'}</div></div>
        <div class="row"><button class="btn primary">${parent ? 'Save' : 'Send request'}</button><button type="button" class="btn" data-close>Back</button></div></form>`.s);
    $('#late-form', m.root).addEventListener('submit', async (ev) => {
      ev.preventDefault();
      await busy(ev.submitter, async () => {
        await POST(`/api/cabana/${k.id}/late-checkout`, { time: $('#late-time', m.root).value });
        m.close(); toast(parent ? 'Late checkout set' : 'Late checkout requested'); render();
      });
    });
  };
  box.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-cancel-cabana], [data-late-ask], [data-late-withdraw], [data-late-yes], [data-late-no]');
    if (!btn) return;
    const find = (id) => bookings.find((k) => k.id === Number(id));
    if (btn.dataset.cancelCabana && await confirmBox('Cancel this Cabana booking?', { ok: 'Cancel booking', danger: true })) {
      await busy(btn, async () => { await POST(`/api/cabana/${btn.dataset.cancelCabana}/cancel`); toast('Booking cancelled'); render(); });
    }
    if (btn.dataset.lateAsk) lateForm(find(btn.dataset.lateAsk));
    if (btn.dataset.lateWithdraw) await busy(btn, async () => { await POST(`/api/cabana/${btn.dataset.lateWithdraw}/late-checkout`, { time: null }); render(); });
    if (btn.dataset.lateYes) await busy(btn, async () => { await POST(`/api/cabana/${btn.dataset.lateYes}/late-checkout/decision`, { decision: 'approve' }); toast('Late checkout allowed'); render(); });
    if (btn.dataset.lateNo) {
      const k = find(btn.dataset.lateNo);
      const m = modal(html`${modalHead('No late checkout?')}
        <form id="late-no-form"><div class="field"><label for="late-no-note">Message to ${k.user_name} <span class="muted">(optional)</span></label>
          <input id="late-no-note" maxlength="200" placeholder="e.g. Cleaners are coming"></div>
          <div class="row"><button class="btn danger solid">Say no</button><button type="button" class="btn" data-close>Back</button></div></form>`.s);
      $('#late-no-form', m.root).addEventListener('submit', async (ev) => {
        ev.preventDefault();
        await busy(ev.submitter, async () => {
          await POST(`/api/cabana/${k.id}/late-checkout/decision`, { decision: 'decline', note: $('#late-no-note', m.root).value });
          m.close(); render();
        });
      });
    }
  });
}

// ---------------------------------------------------------------------------
// Mum's Shopping List
// ---------------------------------------------------------------------------
async function viewShopping() {
  const main = $('#main');
  const [items, meNow] = await Promise.all([GET('/api/shopping'), GET('/api/me')]);
  state.me = meNow.me;
  const { approver_name: boss, can_decide: decider } = state.me.shopping;
  const parent = state.me.role === 'parent';
  const who = boss || 'a parent';
  const groups = { pending: [], included: [], bought: [], declined: [], delivered: [] };
  for (const i of items) groups[i.status].push(i);
  const plan = state.me.shopping;
  const today = todayISO();
  const orderClosed = plan.delivery && !plan.delivered && plan.order_by && today > plan.order_by;
  // After the order-by day, items newly put on the list wait for the next order.
  const nextOrder = (i) => orderClosed && i.status === 'included' && i.included_on && i.included_on > plan.order_by;
  const deliveredOn = [...new Set(groups.delivered.map((i) => i.delivered_on))].sort().reverse();
  const qty = (i) => (i.quantity ? html` <span class="qty">× ${i.quantity}</span>` : '');
  const by = (i) => (i.added_by === state.me.id ? 'you' : i.added_by_name);
  const row = (i) => {
    // Waiting items are answered with "Not this time", so the bin is only for the person who added them.
    const canRemove = i.status === 'pending' ? i.added_by === state.me.id && !decider : parent && i.status !== 'delivered';
    const tick = parent && (i.status === 'included' || i.status === 'bought');
    return html`<li class="shop-item ${i.status}">
      ${tick ? html`<label class="tick"><input type="checkbox" data-bought="${i.id}" ${raw(i.status === 'bought' ? 'checked' : '')} aria-label="Got ${i.item}"></label>`
        : html`<span class="tick-space">${I({ pending: 'hourglass', included: 'shopping-cart', bought: 'check', declined: 'x', delivered: 'package' }[i.status], { size: 18 })}</span>`}
      <div class="main"><span class="title">${i.item}${qty(i)}${nextOrder(i) ? html` <span class="pill pending">Next order</span>` : ''}</span>
        <span class="meta with-ico">${av(i.added_by, 18)} Added by ${by(i)}${i.note ? ` · ${i.note}` : ''}${i.status === 'bought' && i.bought_by_name ? ` · got by ${i.bought_by_name}` : ''}</span>
        ${i.decision_note ? html`<span class="meta with-ico">${I('message-circle', { size: 13 })} ${i.decided_by_name}: “${i.decision_note}”</span>` : ''}</div>
      <div class="row actions">
        ${decider && i.status === 'pending' ? html`<button class="btn small primary" data-include="${i.id}">${I('check', { size: 16 })} Add to list</button><button class="btn small" data-decline="${i.id}">${I('x', { size: 16 })} Not this time</button>` : ''}
        ${decider && i.status === 'declined' ? html`<button class="btn small" data-include="${i.id}">Add after all</button>` : ''}
        ${canRemove ? html`<button class="btn small danger" data-remove="${i.id}" aria-label="Remove ${i.item}">${I('trash-2', { size: 16 })}</button>` : ''}
      </div></li>`;
  };
  // The next delivery: a banner for everyone, and a tap-a-day calendar for whoever runs the list.
  let pickDay = plan.delivered ? '' : plan.delivery || '';
  let pickMonth = (pickDay || today).slice(0, 7);
  const times = [];
  for (let h = 6; h <= 21; h++) for (const m of ['00', '30']) times.push(`${String(h).padStart(2, '0')}:${m}`);
  const longDay = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
  const until = (iso) => {
    const n = Math.round((Date.parse(`${iso}T12:00:00`) - Date.parse(`${today}T12:00:00`)) / 864e5);
    return n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : `In ${n} days`;
  };
  function pickerCalendar() {
    const first = new Date(`${pickMonth}-01T12:00:00`);
    const pad = (first.getDay() + 6) % 7;
    const days = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
    const cells = [];
    for (let i = 0; i < pad; i++) cells.push(html`<span></span>`);
    for (let d = 1; d <= days; d++) {
      const iso = `${pickMonth}-${String(d).padStart(2, '0')}`;
      cells.push(html`<button type="button" class="pick-day ${iso === today ? 'today' : ''}" data-pickday="${iso}" aria-pressed="${iso === pickDay}"
        ${raw(iso < today ? 'disabled' : '')} aria-label="${longDay(iso)}">${d}</button>`);
    }
    const canBack = pickMonth > today.slice(0, 7);
    return html`<div class="cal-head"><button type="button" class="btn small icon-only" data-pickmonth="-1" aria-label="Previous month" ${raw(canBack ? '' : 'disabled')}>‹</button>
        <h3>${first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</h3>
        <button type="button" class="btn small icon-only" data-pickmonth="1" aria-label="Next month">›</button></div>
      <div class="pick-cal">${['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d) => html`<span class="dow">${d}</span>`)}${cells}</div>`;
  }
  function shopPlan() {
    const set = plan.delivery && !plan.delivered;
    const banner = set ? html`<div class="delivery-banner">
        <span class="delivery-ico">${I('truck', { size: 26 })}</span>
        <div class="grow"><span class="eyebrow">Shopping arrives</span>
          <strong class="delivery-day">${longDay(plan.delivery)}</strong>
          <span class="delivery-time">${plan.delivery_time ? clockName(plan.delivery_time) : 'Time to be confirmed'} · ${until(plan.delivery)}</span>
          ${plan.order_by && !orderClosed ? html`<span class="small">Add things by ${fmtDay(plan.order_by)}</span>` : ''}</div>
        ${decider ? html`<button type="button" class="btn small" data-plan-edit>${I('pencil', { size: 16 })} Change</button>` : ''}</div>`
      : html`<div class="delivery-banner empty-plan"><span class="delivery-ico">${I('truck', { size: 26 })}</span>
        <div class="grow">${plan.delivered ? html`<span class="eyebrow">Delivered ${fmtDay(plan.delivery)}</span>` : ''}
          <strong>${decider ? 'When is the next shopping coming?' : `${who} hasn’t set the next delivery yet`}</strong>
          ${decider ? html`<span class="small muted">Tap the day below, choose the time and save. Everyone gets told.</span>` : html`<span class="small muted">Keep adding what you need. It’ll show here once it’s booked.</span>`}</div></div>`;
    if (!decider) return banner;
    return html`${banner}
      <form id="plan-form" class="plan-form ${set ? 'hidden' : ''}" novalidate>
        <div id="pick-cal-box">${pickerCalendar()}</div>
        <div class="inline-fields"><div class="field"><label for="pl-time">Arriving at</label><select id="pl-time">
          <option value="">No set time</option>${times.map((t) => html`<option value="${t}" ${raw(t === (plan.delivered ? '' : plan.delivery_time) ? 'selected' : '')}>${clockName(t)}</option>`)}</select></div></div>
        <p class="hint" id="pl-picked">${pickDay ? `Delivery ${longDay(pickDay)}` : 'Tap a day to choose it.'}</p>
        <p class="error-text" id="pl-err"></p>
        <div class="row"><button class="btn primary">${I('check', { size: 18 })} Save delivery</button>
          ${set ? html`<button type="button" class="btn" data-plan-cancel>Cancel</button><button type="button" class="btn danger" data-plan-clear>Clear</button>` : ''}</div>
      </form>`;
  }
  const section = (ico, title, list, extra = '') => (list.length ? html`<section class="card"><div class="row between"><h2 class="with-ico">${I(ico)} ${title}</h2>${raw(extra)}</div><ul class="list shop-list">${list.map(row)}</ul></section>` : '');
  main.innerHTML = html`
    <div class="page-head">${pageTitle('shopping-cart', "Mum's Shopping List")}</div>
    <section class="card shop-plan">${shopPlan()}</section>
    <section class="card">
      <form id="shop-form" class="shop-add" novalidate>
        <div class="field grow"><label for="sh-item">What do you need?</label><input id="sh-item" name="item" maxlength="80" placeholder="e.g. Cereal" required autocomplete="off"></div>
        <div class="field qty-field"><label for="sh-qty">How many <span class="muted">(optional)</span></label><input id="sh-qty" name="quantity" maxlength="30" placeholder="e.g. 2 boxes" autocomplete="off"></div>
        <div class="field grow"><label for="sh-note">Note <span class="muted">(optional)</span></label><input id="sh-note" name="note" maxlength="200" placeholder="e.g. The honey one" autocomplete="off"></div>
        <button class="btn primary">${I('plus', { size: 18 })} Add</button>
      </form>
      <p class="error-text" id="sh-err"></p>
      <p class="hint">${decider ? 'Things you add go straight on the list. You decide what goes on from everyone else.' : `${who} decides whether each item makes it onto the list.`}</p>
    </section>
    ${section('hourglass', decider ? `Waiting for you (${groups.pending.length})` : `Waiting for ${who}`, groups.pending)}
    ${groups.included.length ? section('shopping-cart', `On the list (${groups.included.length})`, groups.included) : html`<section class="card empty">${emptyBlock('shopping-cart', 'Nothing on the list yet.')}</section>`}
    ${section('check', 'Got it', groups.bought, parent ? html`<button class="btn small" data-clear>Clear ticked items</button>`.s : '')}
    ${deliveredOn.map((d, n) => section('package', `Delivered ${fmtDay(d)}`, groups.delivered.filter((i) => i.delivered_on === d),
    parent && n === 0 ? html`<button class="btn small" data-clear-delivered>Clear delivered</button>`.s : ''))}
    ${groups.declined.length ? html`<details class="card shop-declined"><summary><h2 class="with-ico">${I('x')} Not this time (${groups.declined.length})</h2></summary><ul class="list shop-list">${groups.declined.map(row)}</ul></details>` : ''}`.s;

  $('[data-plan-edit]', main)?.addEventListener('click', () => { $('#plan-form').classList.remove('hidden'); $('.delivery-banner', main).classList.add('editing'); });
  $('[data-plan-cancel]', main)?.addEventListener('click', () => { $('#plan-form').classList.add('hidden'); $('.delivery-banner', main).classList.remove('editing'); });
  $('#plan-form', main)?.addEventListener('click', (e) => {
    const day = e.target.closest('[data-pickday]');
    const nav = e.target.closest('[data-pickmonth]');
    if (day) {
      pickDay = day.dataset.pickday;
      $$('[data-pickday]', main).forEach((b) => b.setAttribute('aria-pressed', String(b === day)));
      $('#pl-picked').textContent = `Delivery ${longDay(pickDay)}`;
      $('#pl-err').textContent = '';
    }
    if (nav) {
      const d = new Date(`${pickMonth}-15T12:00:00`);
      d.setMonth(d.getMonth() + Number(nav.dataset.pickmonth));
      pickMonth = isoOf(d).slice(0, 7);
      $('#pick-cal-box').innerHTML = pickerCalendar().s;
    }
  });
  $('#plan-form', main)?.addEventListener('submit', async (e) => {
    e.preventDefault();
    await busy(e.submitter, async () => {
      try {
        if (!pickDay) throw new Error('Tap the day the shopping is coming');
        await api('PUT', '/api/shopping/schedule', { delivery: pickDay, delivery_time: $('#pl-time').value || undefined });
        toast('Delivery saved. Everyone’s been told'); render();
      } catch (err) { $('#pl-err').textContent = err.message; }
    });
  });
  $('[data-plan-clear]', main)?.addEventListener('click', async (e) => {
    await busy(e.target, async () => { await api('PUT', '/api/shopping/schedule', {}); render(); });
  });
  $('#shop-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    await busy(e.submitter, async () => {
      try {
        if (!f.item.trim()) throw new Error('Type what you need');
        const r = await POST('/api/shopping', f);
        toast(r.status === 'included' ? `${r.item} added to the list` : `${r.item} sent to ${who}`);
        await render();
        $('#sh-item')?.focus();
      } catch (err) { $('#sh-err').textContent = err.message; }
    });
  });
  main.addEventListener('change', async (e) => {
    const box = e.target.closest('[data-bought]');
    if (box) await busy(box, async () => { await POST(`/api/shopping/${box.dataset.bought}/bought`, { bought: box.checked }); render(); });
  });
  main.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-include], [data-decline], [data-remove], [data-clear], [data-clear-delivered]');
    if (!btn) return;
    if (btn.dataset.include) await busy(btn, async () => { await POST(`/api/shopping/${btn.dataset.include}/decision`, { decision: 'include' }); render(); });
    if (btn.dataset.decline) {
      const it = items.find((i) => i.id === Number(btn.dataset.decline));
      const m = modal(html`${modalHead(`Not this time: ${it.item}?`)}
        <form id="dec-form"><div class="field"><label for="dec-note">Message to ${it.added_by === state.me.id ? 'yourself' : it.added_by_name} <span class="muted">(optional)</span></label>
          <input id="dec-note" maxlength="200" placeholder="e.g. We still have some"></div>
          <div class="row"><button class="btn danger solid">Not this time</button><button type="button" class="btn" data-close>Back</button></div></form>`.s);
      $('#dec-form', m.root).addEventListener('submit', async (ev) => {
        ev.preventDefault();
        await busy(ev.submitter, async () => {
          await POST(`/api/shopping/${it.id}/decision`, { decision: 'decline', note: $('#dec-note', m.root).value });
          m.close(); render();
        });
      });
    }
    if (btn.dataset.remove && await confirmBox('Remove this from the shopping list?', { ok: 'Remove', danger: true })) {
      await busy(btn, async () => { await api('DELETE', `/api/shopping/${btn.dataset.remove}`); render(); });
    }
    if (btn.hasAttribute('data-clear-delivered') && await confirmBox('Clear all delivered items from the list?', { ok: 'Clear delivered' })) {
      await busy(btn, async () => { const r = await POST('/api/shopping/clear-delivered'); toast(`Cleared ${r.removed} item${r.removed === 1 ? '' : 's'}`); render(); });
    }
    if (btn.dataset.clear !== undefined && btn.hasAttribute('data-clear')) await busy(btn, async () => { const r = await POST('/api/shopping/clear-bought'); toast(`Cleared ${r.removed} item${r.removed === 1 ? '' : 's'}`); render(); });
  });
}

function timeZoneOptions(current) {
  let zones;
  try { zones = Intl.supportedValuesOf('timeZone'); } catch { zones = []; }
  if (!zones.includes(current)) zones = [current, ...zones];
  return zones.map((z) => html`<option value="${z}" ${raw(z === current ? 'selected' : '')}>${z.replace(/_/g, ' ')}</option>`);
}

/** A grid of animals to pick from. */
function avatarGrid(selected, labelledBy, { photos = true } = {}) {
  const pick = (k) => html`<button type="button" class="avatar-pick" data-pick="${k}" aria-pressed="${k === selected}">
      ${raw(avatar(k, { size: 56 }))}<span>${avatarName(k)}</span></button>`;
  const group = (title, keys, extra = '') => html`<h3 class="avatar-group">${title}</h3>
    <div class="avatar-grid" role="group" aria-label="${title}">${keys.map(pick)}${extra}</div>`;
  const photoGroup = photos ? html`${group('Photo', isPhoto(selected) ? [selected] : [], html`<label class="avatar-pick upload-pick">
      <span class="upload-ico">${I('camera', { size: 24 })}</span><span>${isPhoto(selected) ? 'New photo' : 'Upload a photo'}</span>
      <input type="file" accept="image/*" class="visually-hidden" data-photo-upload></label>`)}
    ${isPhoto(selected) ? html`<div class="bg-swatches" role="group" aria-label="Background colour"><span class="small muted">Background</span>
      ${PHOTO_BGS.map((hex) => html`<button type="button" class="swatch sw-${hex}" data-pick="${photoWithBg(selected, hex)}" data-swatch aria-pressed="${photoBg(selected) === hex}" aria-label="Background colour ${hex}"></button>`)}</div>` : ''}` : '';
  return html`<div class="avatar-choices" aria-labelledby="${labelledBy}">${photoGroup}${group('People', PEOPLE_KEYS)}${group('Animals', ANIMAL_KEYS)}</div>`;
}
// Shrink a picture to a 320px square (cropped from the middle) before it's uploaded.
async function squarePhoto(file) {
  const img = await new Promise((ok, fail) => {
    const i = new Image();
    i.onload = () => ok(i);
    i.onerror = () => fail(new Error("That picture couldn't be opened"));
    i.src = URL.createObjectURL(file);
  });
  const side = Math.min(img.naturalWidth, img.naturalHeight);
  const c = document.createElement('canvas');
  c.width = c.height = 320;
  c.getContext('2d').drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, 320, 320);
  URL.revokeObjectURL(img.src);
  // PNGs keep a see-through background so the chosen colour shows behind them.
  return file.type === 'image/png' ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', 0.86);
}
function wireAvatarGrid(root, onPick) {
  root.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-pick]');
    if (!b) return;
    const box = b.closest('.avatar-choices');
    $$('[data-pick]', box).forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    if (onPick) await busy(b, () => onPick(b.dataset.pick));
    if (b.hasAttribute('data-swatch') && box.isConnected) {
      // Keep the picker open and show the new colour straight away.
      box.outerHTML = avatarGrid(b.dataset.pick, box.getAttribute('aria-labelledby')).s;
    }
  });
  root.addEventListener('change', async (e) => {
    const input = e.target.closest('[data-photo-upload]');
    if (!input || !input.files[0]) return;
    const label = input.closest('label');
    label.classList.add('busy');
    try {
      const { avatar: uploaded } = await POST('/api/avatar-photos', { image: await squarePhoto(input.files[0]) });
      const key = photoWithBg(uploaded, PHOTO_BGS[0]);
      const box = label.closest('.avatar-choices');
      const labelledBy = box.getAttribute('aria-labelledby');
      if (onPick) await onPick(key, { keepOpen: true });
      // Show the colour choices for the new photo.
      if (box.isConnected) box.outerHTML = avatarGrid(key, labelledBy).s;
    } catch (err) { toast(err.message, 'error'); } finally { label.classList.remove('busy'); input.value = ''; }
  });
}
function avatarPicker(name, current, onPick) {
  const m = modal(html`${modalHead(`Choose ${name}'s avatar`)}<p class="muted small">Upload a photo, or pick a person or an animal.</p>${avatarGrid(current, 'pick-h')}`.s);
  wireAvatarGrid(m.root, async (key, opts = {}) => {
    await onPick(key);
    if (!opts.keepOpen && !isPhoto(key)) m.close();
  });
}

function memberForm(m) {
  const isNew = !m.id;
  const kid = m.role === 'child';
  const modalRef = modal(html`${modalHead(isNew ? `Add a ${kid ? 'child' : 'parent'}` : `Edit ${m.name}`)}
    <form id="member-form" novalidate>
      <div class="field"><label for="m-name">Name</label><input id="m-name" name="name" value="${m.name || ''}" maxlength="60" required></div>
      ${isNew ? html`<div class="field"><span class="label" id="m-av-label">Avatar <span class="muted">(optional, you can change it later)</span></span>${avatarGrid('', 'm-av-label', { photos: false })}</div>` : ''}
      <div class="field"><label for="m-user">Username</label><input id="m-user" name="username" value="${m.username || ''}" autocapitalize="none" required><div class="hint">What they type to log in. Letters and numbers, no spaces.</div></div>
      <div class="field"><label for="m-pw">${isNew ? (kid ? 'PIN or password' : 'Password') : 'New password'}</label>
        <input id="m-pw" name="password" type="text" autocomplete="off" ${raw(kid ? 'inputmode="numeric"' : '')} placeholder="${isNew ? '' : 'Leave blank to keep the current one'}">
        <div class="hint">${kid ? 'At least 4 characters — a 4-digit PIN is fine.' : 'At least 8 characters.'}</div></div>
      ${kid ? html`<div class="field"><label for="m-dob">Date of birth</label><input id="m-dob" name="birth_date" type="date" max="${todayISO()}" value="${m.birth_date || ''}"><div class="hint">Used for the Driving School: lessons open on their 16th birthday.</div></div>` : ''}
      ${!isNew && m.id !== state.me.id ? html`<div class="field"><label class="row"><input type="checkbox" name="active" ${raw(m.active ? 'checked' : '')}> Active (can log in)</label></div>` : ''}
      <p class="error-text" id="m-err"></p>
      <button class="btn primary">${isNew ? 'Add' : 'Save'}</button>
    </form>`.s);
  wireAvatarGrid(modalRef.root);
  $('#member-form', modalRef.root).addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const body = { name: f.get('name'), username: f.get('username') };
    if (kid) body.birth_date = f.get('birth_date') || null;
    const chosen = $('.avatar-choices [aria-pressed="true"]', modalRef.root)?.dataset.pick;
    if (!isNew && m.id !== state.me.id) body.active = f.get('active') === 'on';
    await busy(e.submitter, async () => {
      try {
        if (isNew || f.get('password')) {
          checkPassword(f.get('password'), m.role);
          body.password = await newCredential(f.get('password'));
        }
        if (isNew) {
          const made = await POST('/api/members', { ...body, role: m.role });
          if (chosen) await PATCH(`/api/members/${made.id}`, { avatar: chosen });
        }
        else await PATCH(`/api/members/${m.id}`, body);
        modalRef.close();
        toast(isNew ? `${body.name} added` : 'Saved');
        if (m.id === state.me.id) await loadMe();
        render();
      } catch (err) { $('#m-err', modalRef.root).textContent = err.message; }
    });
  });
}

async function viewAccount() {
  $('#main').innerHTML = html`
    <div class="page-head">${pageTitle('user-round', 'My account')}<span class="spacer"></span>
      <button class="btn" data-logout>${I('log-out', { size: 18 })} Log out</button></div>
    <div class="card me-card">${raw(avatar(state.me.avatar, { size: 72 }))}
      <div class="grow"><h2>${state.me.name}</h2><p class="muted">@${state.me.username} · ${state.me.role === 'parent' ? 'Parent' : 'Kid'} · ${avatarName(state.me.avatar)}</p></div></div>
    <div class="card"><h2 id="av-label">My avatar</h2>${avatarGrid(state.me.avatar, 'av-label')}</div>
    <div class="card">
      <h2>Change ${state.me.role === 'child' ? 'PIN / password' : 'password'}</h2>
      <form id="pw-form" novalidate>
        <div class="field"><label for="cur-pw">Current</label><input id="cur-pw" name="current" type="password" autocomplete="current-password"></div>
        <div class="field"><label for="new-pw">New</label><input id="new-pw" name="password" type="password" autocomplete="new-password"></div>
        <p class="error-text" id="err"></p>
        <button class="btn primary">Change</button>
      </form></div>
    <div class="card" id="notif-card"><h2 class="with-ico">${I('bell')} Notifications</h2><p class="muted">Loading…</p></div>`.s;
  drawNotificationSettings();
  $('[data-logout]').addEventListener('click', (e) => busy(e.currentTarget, logout));
  wireAvatarGrid($('#main'), async (key) => {
    const r = await PATCH('/api/me', { avatar: key });
    state.me = r.me;
    toast('Avatar saved');
    render();
  });
  $('#pw-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    await busy(e.submitter, async () => {
      try {
        const f = new FormData(e.target);
        checkPassword(f.get('password'), state.me.role);
        await POST('/api/me/password', {
          current: await loginKey(state.me.username, f.get('current')),
          password: await newCredential(f.get('password')),
        });
        toast('Changed');
        e.target.reset();
        $('#err').textContent = '';
      } catch (err) { $('#err').textContent = err.message; }
    });
  });
}

async function drawNotificationSettings() {
  const card = $('#notif-card');
  if (!card) return;
  const parent = state.me.role === 'parent';
  const [cfg, sub] = await Promise.all([GET('/api/push/config'), pushSubscription().catch(() => null)]);
  const on = !!sub && push.supported && Notification.permission === 'granted';
  const kinds = parent
    ? [['new_claims', 'New claims from the kids'], ['reminders', 'Reminders about balances outstanding'], ['bookings', 'Lift requests and Cabana bookings'], ['shopping', 'Shopping list items to confirm, and answers about mine']]
    : [['decisions', 'When my claims are approved or declined'], ['payments', 'When I get paid'], ['reminders', "Reminders when I'm owed money"],
      ['bookings', 'Answers to my lift requests and Cabana changes'], ['shopping', 'Whether my shopping list items are added']];
  let deviceStatus;
  if (!push.supported) {
    deviceStatus = push.isIOS && !push.standalone
      ? html`<p>To get notifications on iPhone or iPad, tap <b>Share</b> → <b>Add to Home Screen</b>, then open the Wheatley App from your Home Screen and come back here.</p>`
      : html`<p class="muted">This browser doesn't support notifications. Try Chrome, Edge, Firefox or Safari.</p>`;
  } else if (Notification.permission === 'denied') {
    deviceStatus = html`<p>Notifications are <b>blocked</b> for this site. Allow them in your browser or phone settings, then reload.</p>`;
  } else {
    deviceStatus = html`<div class="row"><span class="pill ${on ? 'paid' : 'pending'}">${on ? html`${I('check', { size: 14 })} On for this device` : 'Off for this device'}</span>
      ${on ? html`<button class="btn small" data-push="test">Send a test</button><button class="btn small danger" data-push="off">Turn off here</button>`
        : html`<button class="btn primary" data-push="on">${I('bell', { size: 18 })} Turn on for this device</button>`}</div>`;
  }
  card.innerHTML = html`<h2 class="with-ico">${I('bell')} Notifications</h2>${deviceStatus}
    <p class="small muted">${cfg.devices ? `You have notifications on ${cfg.devices} device${cfg.devices === 1 ? '' : 's'}.` : 'No devices set up yet.'} Turn them on separately on each phone or computer you use.</p>
    <h3>Tell me about</h3>
    <div id="prefs">${kinds.map(([k, label]) => html`<label class="check"><input type="checkbox" data-pref="${k}" ${raw(cfg.prefs[k] ? 'checked' : '')}> ${label}</label>`)}</div>`.s;
  card.onclick = async (e) => {
    const btn = e.target.closest('[data-push]');
    if (!btn) return;
    await busy(btn, async () => {
      if (btn.dataset.push === 'on') { await enablePush(); toast('Notifications are on'); }
      if (btn.dataset.push === 'off') { await disablePush(); toast('Notifications off for this device'); }
      if (btn.dataset.push === 'test') { await POST('/api/push/test'); toast('Sent. It should pop up in a moment.'); return; }
      await drawNotificationSettings();
    });
  };
  card.onchange = async (e) => {
    const box = e.target.closest('[data-pref]');
    if (!box) return;
    await busy(box, async () => { await PATCH('/api/me/notifications', { [box.dataset.pref]: box.checked }); toast('Saved'); });
  };
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
async function loadMe() {
  const st = await fetch('/api/status', { credentials: 'same-origin' }).then((x) => x.json()).catch(() => ({}));
  if (!st.loggedIn) { state.me = null; return; }
  const r = await fetch('/api/me', { credentials: 'same-origin' });
  if (!r.ok) { state.me = null; return; }
  const d = await r.json();
  Object.assign(state, { me: d.me, categories: d.categories, methods: d.paymentMethods, currencies: d.currencies });
}

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch((err) => console.warn('Service worker not registered', err));
}

(async () => {
  await loadMe();
  render();
  syncPush();
})();
