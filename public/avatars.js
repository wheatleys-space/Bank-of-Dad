// Animal avatars for family members. Each is a 100×100 SVG drawn in the same flat, friendly style.
const INK = '#2a2560';
const eyes = (lx, rx, y, r = 3.6) => `
  <circle cx="${lx}" cy="${y}" r="${r}" fill="${INK}"/><circle cx="${rx}" cy="${y}" r="${r}" fill="${INK}"/>
  <circle cx="${lx + 1.2}" cy="${y - 1.3}" r="1.2" fill="#fff"/><circle cx="${rx + 1.2}" cy="${y - 1.3}" r="1.2" fill="#fff"/>`;
const cheeks = (lx, rx, y, r = 3.6) => `<circle cx="${lx}" cy="${y}" r="${r}" fill="#f48fb8" opacity=".55"/><circle cx="${rx}" cy="${y}" r="${r}" fill="#f48fb8" opacity=".55"/>`;
const smile = (x, y, w = 5) => `<path d="M${x - w} ${y}q${w} ${w * 0.9} ${w * 2} 0" fill="none" stroke="${INK}" stroke-width="2.2" stroke-linecap="round"/>`;

const ART = {
  giraffe: {
    name: 'Giraffe', bg: '#fde9cf',
    body: `
      <path d="M38 72h24v30H38z" fill="#f6bd4a"/>
      <circle cx="44" cy="84" r="3.5" fill="#c9792b"/><circle cx="56" cy="93" r="4" fill="#c9792b"/>
      <path d="M43 33 40 17M57 33l3-16" stroke="#e7a536" stroke-width="5" stroke-linecap="round"/>
      <circle cx="39.5" cy="15.5" r="4.6" fill="#a5612a"/><circle cx="60.5" cy="15.5" r="4.6" fill="#a5612a"/>
      <ellipse cx="25" cy="41" rx="11" ry="5.5" transform="rotate(-24 25 41)" fill="#f6bd4a"/>
      <ellipse cx="75" cy="41" rx="11" ry="5.5" transform="rotate(24 75 41)" fill="#f6bd4a"/>
      <ellipse cx="26" cy="41" rx="6" ry="2.6" transform="rotate(-24 26 41)" fill="#f7a8c5"/>
      <ellipse cx="74" cy="41" rx="6" ry="2.6" transform="rotate(24 74 41)" fill="#f7a8c5"/>
      <ellipse cx="50" cy="52" rx="23" ry="22" fill="#f6bd4a"/>
      <circle cx="50" cy="36" r="4.2" fill="#c9792b"/><circle cx="33" cy="50" r="3" fill="#c9792b"/><circle cx="68" cy="47" r="3.4" fill="#c9792b"/>
      <ellipse cx="50" cy="65" rx="16" ry="11" fill="#fbdca7"/>
      <ellipse cx="44.5" cy="63" rx="1.9" ry="2.6" fill="#a5612a"/><ellipse cx="55.5" cy="63" rx="1.9" ry="2.6" fill="#a5612a"/>
      ${eyes(41, 59, 49)}${cheeks(33, 67, 60)}${smile(50, 69, 4)}`,
  },
  elephant: {
    name: 'Elephant', bg: '#dbe6fb',
    body: `
      <circle cx="23" cy="47" r="19" fill="#9fabc3"/><circle cx="77" cy="47" r="19" fill="#9fabc3"/>
      <circle cx="24" cy="48" r="12" fill="#f5c3d5"/><circle cx="76" cy="48" r="12" fill="#f5c3d5"/>
      <circle cx="50" cy="47" r="23" fill="#b7c1d6"/>
      <path d="M50 57c0 14 2 22 11 27" fill="none" stroke="#b7c1d6" stroke-width="12" stroke-linecap="round"/>
      <path d="M48 66h5M49 73h5" stroke="#9fabc3" stroke-width="1.8" stroke-linecap="round"/>
      <path d="M40 34q10-6 20 0" fill="none" stroke="#9fabc3" stroke-width="2" stroke-linecap="round"/>
      ${eyes(41, 59, 46)}${cheeks(35, 65, 55, 3.4)}`,
  },
  koala: {
    name: 'Koala', bg: '#dff3e6',
    body: `
      <circle cx="23" cy="34" r="16" fill="#97a1ad"/><circle cx="77" cy="34" r="16" fill="#97a1ad"/>
      <circle cx="24" cy="35" r="10" fill="#f3d6e0"/><circle cx="76" cy="35" r="10" fill="#f3d6e0"/>
      <ellipse cx="50" cy="54" rx="27" ry="25" fill="#adb6c1"/>
      <ellipse cx="50" cy="66" rx="14" ry="9" fill="#d5dbe2"/>
      <ellipse cx="50" cy="57" rx="8" ry="10" fill="#3b3756"/>
      <ellipse cx="47.5" cy="53" rx="2.2" ry="3" fill="#6d6a88"/>
      ${eyes(37, 63, 48)}${cheeks(31, 69, 59)}${smile(50, 70, 3.5)}`,
  },
  rabbit: {
    name: 'Rabbit', bg: '#fde1ee',
    body: `
      <ellipse cx="39" cy="25" rx="8.5" ry="21" transform="rotate(-8 39 25)" fill="#fffaf7"/>
      <ellipse cx="61" cy="25" rx="8.5" ry="21" transform="rotate(8 61 25)" fill="#fffaf7"/>
      <ellipse cx="39" cy="26" rx="4.2" ry="15" transform="rotate(-8 39 26)" fill="#f7a8c5"/>
      <ellipse cx="61" cy="26" rx="4.2" ry="15" transform="rotate(8 61 26)" fill="#f7a8c5"/>
      <circle cx="50" cy="59" r="25" fill="#fffaf7"/>
      <path d="M50 66.5v3.5M50 70q-3 3.5-6 1M50 70q3 3.5 6 1" stroke="${INK}" stroke-width="2" stroke-linecap="round" fill="none"/>
      <ellipse cx="50" cy="64" rx="4" ry="3" fill="#f17aa8"/>
      <path d="M30 63h10M30 68l10-2M70 63H60M70 68l-10-2" stroke="#cfc5d4" stroke-width="1.4" stroke-linecap="round"/>
      ${eyes(41, 59, 55)}${cheeks(34, 66, 64)}`,
  },
  fox: {
    name: 'Fox', bg: '#ffeedd',
    body: `
      <path d="M22 22l20 14-14 12zM78 22 58 36l14 12z" fill="#ef8a3c"/>
      <path d="M26 28l11 8-8 7zM74 28l-11 8 8 7z" fill="#5a3a2a"/>
      <path d="M50 82 24 56c-4-14 8-26 26-26s30 12 26 26z" fill="#ef8a3c"/>
      <path d="M50 82 30 62c6 2 14 1 20-4 6 5 14 6 20 4z" fill="#fff6ec"/>
      <ellipse cx="50" cy="72" rx="4.4" ry="3.4" fill="${INK}"/>
      ${eyes(40, 60, 52)}${cheeks(33, 67, 60, 3)}`,
  },
  panda: {
    name: 'Panda', bg: '#eceff6',
    body: `
      <circle cx="27" cy="31" r="11" fill="#2f2c47"/><circle cx="73" cy="31" r="11" fill="#2f2c47"/>
      <circle cx="50" cy="54" r="27" fill="#fff"/>
      <ellipse cx="39" cy="50" rx="8" ry="10" transform="rotate(25 39 50)" fill="#2f2c47"/>
      <ellipse cx="61" cy="50" rx="8" ry="10" transform="rotate(-25 61 50)" fill="#2f2c47"/>
      <circle cx="40" cy="50" r="3.2" fill="#fff"/><circle cx="60" cy="50" r="3.2" fill="#fff"/>
      <circle cx="40.6" cy="50.4" r="1.7" fill="${INK}"/><circle cx="59.4" cy="50.4" r="1.7" fill="${INK}"/>
      <ellipse cx="50" cy="62" rx="4.6" ry="3.2" fill="#2f2c47"/>
      ${cheeks(33, 67, 64)}${smile(50, 67, 3.5)}`,
  },
  lion: {
    name: 'Lion', bg: '#fff2c9',
    body: `
      <circle cx="50" cy="52" r="34" fill="#e1913a"/>
      ${Array.from({ length: 12 }, (_, i) => { const a = (i / 12) * Math.PI * 2; return `<circle cx="${(50 + Math.cos(a) * 30).toFixed(1)}" cy="${(52 + Math.sin(a) * 30).toFixed(1)}" r="9" fill="#e1913a"/>`; }).join('')}
      <circle cx="30" cy="34" r="7" fill="#f5c36b"/><circle cx="70" cy="34" r="7" fill="#f5c36b"/>
      <circle cx="50" cy="54" r="23" fill="#f5c36b"/>
      <ellipse cx="50" cy="64" rx="12" ry="8.5" fill="#fde3ad"/>
      <path d="M45.5 59.5h9l-4.5 4z" fill="#a85a2a" stroke="#a85a2a" stroke-width="1.6" stroke-linejoin="round"/>
      ${eyes(41, 59, 50)}${cheeks(33, 67, 60, 3.2)}${smile(50, 68, 3.5)}`,
  },
  bear: {
    name: 'Bear', bg: '#f3e6dc',
    body: `
      <circle cx="28" cy="31" r="11" fill="#a8714a"/><circle cx="72" cy="31" r="11" fill="#a8714a"/>
      <circle cx="28" cy="31" r="6" fill="#e9b996"/><circle cx="72" cy="31" r="6" fill="#e9b996"/>
      <circle cx="50" cy="54" r="27" fill="#a8714a"/>
      <ellipse cx="50" cy="64" rx="13" ry="10" fill="#e9c4a6"/>
      <ellipse cx="50" cy="59" rx="5" ry="3.6" fill="${INK}"/>
      ${eyes(40, 60, 49)}${cheeks(32, 68, 60)}${smile(50, 66, 3.5)}`,
  },
};

// ---- People: two looks for each of us ----
const SKIN = '#f7d3bc';
const SKIN_SHADE = '#eab89c';
function person({ bg, shirt, hairBack = '', hairFront = '', brows, iris, extras = '', freckles = false, mouth = '' }) {
  const eye = (x) => `<circle cx="${x}" cy="53" r="3.7" fill="${iris}"/><circle cx="${x}" cy="53" r="1.8" fill="${INK}"/><circle cx="${x + 1.2}" cy="51.8" r="1" fill="#fff"/>`;
  const dots = freckles ? [[39, 61], [42.5, 63], [37, 64], [61, 61], [57.5, 63], [63, 64], [48, 60.5], [52, 60.5]]
    .map(([x, y]) => `<circle cx="${x}" cy="${y}" r=".9" fill="#b9775a" opacity=".75"/>`).join('') : '';
  return `${hairBack}
    <path d="M14 104c2-17 16-25 36-25s34 8 36 25z" fill="${shirt}"/>
    <path d="M43.5 66h13v13c-3 3.5-10 3.5-13 0z" fill="${SKIN_SHADE}"/>
    <circle cx="29.5" cy="54" r="4.4" fill="${SKIN}"/><circle cx="70.5" cy="54" r="4.4" fill="${SKIN}"/>
    <ellipse cx="50" cy="52" rx="20.5" ry="23" fill="${SKIN}"/>
    ${hairFront}
    <path d="M38 45.5q4-2.6 8 0M54 45.5q4-2.6 8 0" fill="none" stroke="${brows}" stroke-width="2.2" stroke-linecap="round"/>
    ${eye(42)}${eye(58)}${dots}
    <path d="M49 57.5q1 2.6 2 0" fill="none" stroke="${SKIN_SHADE}" stroke-width="1.6" stroke-linecap="round"/>
    ${cheeks(36.5, 63.5, 62.5, 3.4)}
    ${mouth || `<path d="M44.5 66q5.5 5 11 0" fill="none" stroke="#b24a5a" stroke-width="2.2" stroke-linecap="round"/>`}
    ${extras}`;
}
// Long hair falling past the shoulders, and the parted top that goes with it.
const longBack = (c) => `<path d="M27 52c-2-20 8-31 23-31s25 11 23 31l4 30c1 8-7 12-13 8l-3-10H39l-3 10c-6 4-14 0-13-8z" fill="${c}"/>`;
const partedTop = (c, shade) => `<path d="M28.5 55c-3-19 7-30 21.5-30s24.5 11 21.5 30c-2-8-5-13-9-16-5 4-14 6-24 5-4 3-8 6-10 11z" fill="${c}"/>
  <path d="M49 26c-3 6-8 11-15 14" fill="none" stroke="${shade}" stroke-width="1.6" stroke-linecap="round" opacity=".7"/>`;
const sideFringe = (c, shade) => `<path d="M28.5 54c-3-19 7-29 21.5-29s24.5 10 21.5 29c-1-6-3-10-6-13-9 1-20-1-28-7-3 5-7 12-9 20z" fill="${c}"/>
  <path d="M37 34c6 5 15 7 27 6" fill="none" stroke="${shade}" stroke-width="1.5" stroke-linecap="round" opacity=".7"/>`;
const BLONDE = ['#f3d27a', '#d9ad48'];
const STRAWBERRY = ['#e7955a', '#c8703a'];
const DARK = ['#3b2924', '#22160f'];
const BLUE = '#3d82d8';
const BLUE_GREEN = '#3a9c9c';

Object.assign(ART, {
  'blonde-long': {
    name: 'Long blonde hair', group: 'people', bg: '#fdf0c9',
    body: person({ bg: '#fdf0c9', shirt: '#ef7fb0', hairBack: longBack(BLONDE[0]), hairFront: partedTop(...BLONDE), brows: BLONDE[1], iris: BLUE }),
  },
  'blonde-ponytail': {
    name: 'Blonde ponytail', group: 'people', bg: '#e2ecfd',
    body: person({
      bg: '#e2ecfd', shirt: '#7b62d6', brows: BLONDE[1], iris: BLUE,
      hairBack: `<path d="M68 34c12 2 17 14 13 30-2 9-7 15-11 17 3-9 3-20 0-29z" fill="${BLONDE[0]}"/><path d="M69 33c4-1 7 1 8 4" stroke="#ef7fb0" stroke-width="4.5" stroke-linecap="round" fill="none"/>`,
      hairFront: `<path d="M29 52c-3-18 7-28 21-28s24 10 21 28c-3-8-9-13-15-15-9 3-19 4-27 15z" fill="${BLONDE[0]}"/><path d="M33 39c8-4 15-5 23-2" fill="none" stroke="${BLONDE[1]}" stroke-width="1.5" stroke-linecap="round" opacity=".7"/>`,
    }),
  },
  'strawberry-long': {
    name: 'Strawberry blonde', group: 'people', bg: '#e1f4ea',
    body: person({ bg: '#e1f4ea', shirt: '#4f9de8', hairBack: longBack(STRAWBERRY[0]), hairFront: sideFringe(...STRAWBERRY), brows: STRAWBERRY[1], iris: BLUE }),
  },
  'strawberry-braid': {
    name: 'Strawberry braid', group: 'people', bg: '#fde4ee',
    body: person({
      bg: '#fde4ee', shirt: '#2fb39a', brows: STRAWBERRY[1], iris: BLUE,
      hairBack: `<path d="M28 52c-2-18 8-28 22-28s24 10 22 28l-2 6H30z" fill="${STRAWBERRY[0]}"/>`,
      hairFront: `${partedTop(...STRAWBERRY)}
        ${[[68, 66], [70, 74], [69.5, 82], [71, 90]].map(([x, y]) => `<ellipse cx="${x}" cy="${y}" rx="5" ry="5.2" fill="${STRAWBERRY[0]}" stroke="${STRAWBERRY[1]}" stroke-width="1.2"/>`).join('')}
        <circle cx="71" cy="96" r="2.6" fill="#7b62d6"/>`,
    }),
  },
  shaved: {
    name: 'Shaved head', group: 'people', bg: '#dfe9fb',
    body: person({
      bg: '#dfe9fb', shirt: '#2f3a6b', brows: '#8b6a50', iris: BLUE,
      hairFront: '<path d="M30 46c0-15 9-23 20-23s20 8 20 23c-4-6-11-10-20-10s-16 4-20 10z" fill="#8b6a50" opacity=".38"/>',
    }),
  },
  'shaved-stubble': {
    name: 'Shaved head & stubble', group: 'people', bg: '#fff0de',
    body: person({
      bg: '#fff0de', shirt: '#3d8ad6', brows: '#7a5a42', iris: BLUE,
      hairFront: '<path d="M30 46c0-15 9-23 20-23s20 8 20 23c-4-6-11-10-20-10s-16 4-20 10z" fill="#7a5a42" opacity=".42"/>',
      extras: '<path d="M30.5 58c1 12 9 18.5 19.5 18.5S68.5 70 69.5 58c-3 5-7 7-10 6.5-3 2-6.5 2.2-9.5 2.2s-6.5-.2-9.5-2.2c-3 .5-7-1.5-10-6.5z" fill="#7a5a42" opacity=".35"/>',
    }),
  },
  'dark-long': {
    name: 'Long dark hair', group: 'people', bg: '#ece5fd',
    body: person({ bg: '#ece5fd', shirt: '#e0559a', hairBack: longBack(DARK[0]), hairFront: partedTop(DARK[0], '#5a4038'), brows: DARK[0], iris: BLUE_GREEN, freckles: true }),
  },
  'dark-bun': {
    name: 'Dark hair bun', group: 'people', bg: '#dcf3ef',
    body: person({
      bg: '#dcf3ef', shirt: '#6c4fd0', brows: DARK[0], iris: BLUE_GREEN, freckles: true,
      hairBack: `<circle cx="50" cy="19" r="10.5" fill="${DARK[0]}"/><path d="M42 24q8 3 16 0" stroke="#5a4038" stroke-width="1.6" fill="none" stroke-linecap="round"/>`,
      hairFront: `<path d="M29 52c-3-18 7-27 21-27s24 9 21 27c-2-7-6-12-11-14-6 2-15 2-21 0-5 3-8 8-10 14z" fill="${DARK[0]}"/><path d="M50 26v9" stroke="#5a4038" stroke-width="1.5" stroke-linecap="round" opacity=".8"/>`,
      extras: '<circle cx="29" cy="60.5" r="1.6" fill="#f5c542"/><circle cx="71" cy="60.5" r="1.6" fill="#f5c542"/>',
    }),
  },
});
for (const k of Object.keys(ART)) ART[k].group ||= 'animals';

export const AVATAR_KEYS = Object.keys(ART);
export const PEOPLE_KEYS = AVATAR_KEYS.filter((k) => ART[k].group === 'people');
export const ANIMAL_KEYS = AVATAR_KEYS.filter((k) => ART[k].group === 'animals');
export const avatarName = (key) => ART[key]?.name || 'Animal';

/** An avatar as inline SVG. */
export function avatar(key, { size = 40, label = '' } = {}) {
  const a = ART[key] || ART.bear;
  const a11y = label ? `role="img" aria-label="${label}"` : 'aria-hidden="true" focusable="false"';
  return `<svg class="avatar" width="${size}" height="${size}" viewBox="0 0 100 100" ${a11y}><defs><clipPath id="av-${key}"><circle cx="50" cy="50" r="50"/></clipPath></defs><g clip-path="url(#av-${key})"><rect width="100" height="100" fill="${a.bg}"/>${a.body}</g></svg>`;
}
