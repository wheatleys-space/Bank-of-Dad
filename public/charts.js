// Small dependency-free SVG charts: vertical bars over time, horizontal bars by category.
// Text uses ink tokens; colour carries identity only. Every chart has a hover tooltip.

const NS = 'http://www.w3.org/2000/svg';
let tip;

function el(name, attrs = {}, parent) {
  const n = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (parent) parent.appendChild(n);
  return n;
}

function tooltip() {
  if (!tip) {
    tip = document.createElement('div');
    tip.className = 'tooltip hidden';
    tip.setAttribute('role', 'status');
    document.body.appendChild(tip);
  }
  return tip;
}
function showTip(evt, title, lines) {
  const t = tooltip();
  t.replaceChildren();
  const b = document.createElement('b');
  b.textContent = title;
  t.appendChild(b);
  for (const l of lines) {
    const d = document.createElement('div');
    d.textContent = l;
    t.appendChild(d);
  }
  t.classList.remove('hidden');
  const pad = 14;
  const r = t.getBoundingClientRect();
  let x = evt.clientX + pad;
  let y = evt.clientY - r.height - pad;
  if (x + r.width > window.innerWidth - 8) x = evt.clientX - r.width - pad;
  if (y < 8) y = evt.clientY + pad;
  t.style.left = `${x}px`;
  t.style.top = `${y}px`;
}
function hideTip() { tooltip().classList.add('hidden'); }
document.addEventListener('scroll', hideTip, { passive: true });

function niceMax(v) {
  if (v <= 0) return 1;
  const exp = 10 ** Math.floor(Math.log10(v));
  const f = v / exp;
  const nice = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
  return nice * exp;
}

/** Rounded-top bar path anchored to the baseline (square bottom). */
function barPathV(x, y, w, h, r = 4) {
  r = Math.min(r, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}
/** Rounded-right bar path anchored to the left baseline. */
function barPathH(x, y, w, h, r = 4) {
  r = Math.min(r, h / 2, w);
  return `M${x},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h - r}Q${x + w},${y + h} ${x + w - r},${y + h}H${x}Z`;
}

/**
 * Vertical bar chart (one series), e.g. spend per month.
 * data: [{ label, value, tipTitle, tipLines }]
 */
export function columnChart(container, data, { format, height = 240 } = {}) {
  container.replaceChildren();
  const W = Math.max(320, container.clientWidth || 600);
  const H = height;
  const m = { t: 16, r: 8, b: 28, l: 52 };
  const iw = W - m.l - m.r;
  const ih = H - m.t - m.b;
  const max = niceMax(Math.max(...data.map((d) => d.value), 0));
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Column chart' }, container);
  const ticks = 4;
  for (let i = 0; i <= ticks; i++) {
    const v = (max / ticks) * i;
    const y = m.t + ih - (v / max) * ih;
    if (i > 0) el('line', { class: 'gridline', x1: m.l, x2: W - m.r, y1: y, y2: y }, svg);
    const t = el('text', { x: m.l - 8, y: y + 4, 'text-anchor': 'end', class: 'num' }, svg);
    t.textContent = format(v, true);
  }
  el('line', { class: 'baseline', x1: m.l, x2: W - m.r, y1: m.t + ih, y2: m.t + ih }, svg);
  const n = data.length || 1;
  const step = iw / n;
  const bw = Math.max(4, Math.min(48, step - 2 - step * 0.25));
  const labelEvery = Math.ceil(n / Math.max(1, Math.floor(iw / 56)));
  data.forEach((d, i) => {
    const cx = m.l + step * i + step / 2;
    const h = (d.value / max) * ih;
    const g = el('g', {}, svg);
    if (h > 0) el('path', { class: 'bar', d: barPathV(cx - bw / 2, m.t + ih - h, bw, h) }, g);
    const hit = el('rect', { class: 'hit', x: m.l + step * i, y: m.t, width: step, height: ih + m.b }, g);
    hit.addEventListener('mousemove', (e) => { g.classList.add('hovered'); showTip(e, d.tipTitle || d.label, d.tipLines || [format(d.value)]); });
    hit.addEventListener('mouseleave', () => { g.classList.remove('hovered'); hideTip(); });
    if (i % labelEvery === 0) {
      const t = el('text', { x: cx, y: H - 8, 'text-anchor': 'middle' }, svg);
      t.textContent = d.label;
    }
  });
  // Direct label on the tallest bar only.
  const peak = data.reduce((a, d, i) => (d.value > (data[a]?.value ?? -1) ? i : a), 0);
  if (data[peak] && data[peak].value > 0) {
    const cx = m.l + step * peak + step / 2;
    const t = el('text', { x: cx, y: m.t + ih - (data[peak].value / max) * ih - 6, 'text-anchor': 'middle', class: 'value num' }, svg);
    t.textContent = format(data[peak].value);
  }
}

/**
 * Horizontal bar chart: one row per category, value labelled at the bar end.
 * data: [{ label, value, colorClass?, tipLines }]
 */
export function barChart(container, data, { format, rowHeight = 30 } = {}) {
  container.replaceChildren();
  const W = Math.max(300, container.clientWidth || 500);
  const labelW = Math.min(150, Math.max(90, W * 0.32));
  const valueW = 70;
  const H = data.length * rowHeight + 8;
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Bar chart' }, container);
  const max = Math.max(...data.map((d) => d.value), 0) || 1;
  const iw = W - labelW - valueW - 8;
  el('line', { class: 'baseline', x1: labelW, x2: labelW, y1: 0, y2: H - 4 }, svg);
  data.forEach((d, i) => {
    const y = i * rowHeight + 4;
    const bh = Math.min(18, rowHeight - 6);
    const g = el('g', {}, svg);
    const lab = el('text', { x: labelW - 8, y: y + bh / 2 + 4, 'text-anchor': 'end', class: 'cat' }, g);
    lab.textContent = d.label.length > 22 ? `${d.label.slice(0, 21)}…` : d.label;
    const w = Math.max(d.value > 0 ? 3 : 0, (d.value / max) * iw);
    if (w > 0) el('path', { class: `bar ${d.colorClass || ''}`, d: barPathH(labelW + 1, y, w, bh) }, g);
    const val = el('text', { x: labelW + w + 8, y: y + bh / 2 + 4, class: 'value num' }, g);
    val.textContent = format(d.value);
    const hit = el('rect', { class: 'hit', x: 0, y: y - 3, width: W, height: rowHeight }, g);
    hit.addEventListener('mousemove', (e) => { g.classList.add('hovered'); showTip(e, d.label, d.tipLines || [format(d.value)]); });
    hit.addEventListener('mouseleave', () => { g.classList.remove('hovered'); hideTip(); });
  });
}

/** A coloured legend swatch as an SVG string (no inline styles: CSP-safe). */
export function swatch(colorClass) {
  return `<svg viewBox="0 0 10 10" aria-hidden="true"><rect width="10" height="10" rx="2" class="${colorClass}"/></svg>`;
}

/**
 * Donut chart for parts of a whole, e.g. spending by category (6 slices at most: fold the rest into "Other").
 * data: [{ label, value, colorClass, tipLines }]. The total sits in the middle.
 */
export function donutChart(container, data, { format, centerLabel = 'Total' } = {}) {
  container.replaceChildren();
  const S = 200;
  const R = 92;
  const r = 60;
  const total = data.reduce((s, d) => s + d.value, 0) || 1;
  const svg = el('svg', { viewBox: `0 0 ${S} ${S}`, role: 'img', 'aria-label': 'Donut chart', class: 'donut' }, container);
  const c = S / 2;
  const pt = (rad, a) => [c + rad * Math.sin(a), c - rad * Math.cos(a)];
  let a0 = 0;
  for (const d of data.filter((x) => x.value > 0)) {
    const sweep = (d.value / total) * Math.PI * 2;
    // A full circle can't be drawn as one arc; nudge it just short.
    const a1 = a0 + Math.min(sweep, Math.PI * 2 - 1e-4);
    const large = a1 - a0 > Math.PI ? 1 : 0;
    const [x0, y0] = pt(R, a0); const [x1, y1] = pt(R, a1);
    const [x2, y2] = pt(r, a1); const [x3, y3] = pt(r, a0);
    const g = el('g', {}, svg);
    el('path', {
      class: `slice ${d.colorClass || ''}`,
      d: `M${x0},${y0}A${R},${R} 0 ${large} 1 ${x1},${y1}L${x2},${y2}A${r},${r} 0 ${large} 0 ${x3},${y3}Z`,
    }, g);
    g.addEventListener('mousemove', (e) => { g.classList.add('hovered'); showTip(e, d.label, d.tipLines || [format(d.value)]); });
    g.addEventListener('mouseleave', () => { g.classList.remove('hovered'); hideTip(); });
    a0 += sweep;
  }
  const t1 = el('text', { x: c, y: c - 4, 'text-anchor': 'middle', class: 'donut-total num' }, svg);
  t1.textContent = format(total, true);
  const t2 = el('text', { x: c, y: c + 16, 'text-anchor': 'middle', class: 'donut-label' }, svg);
  t2.textContent = centerLabel;
}
