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
// Long hair falling past the shoulders.
const longBack = (c) => `<path d="M27 52c-2-20 8-31 23-31s25 11 23 31l4 30c1 8-7 12-13 8l-3-10H39l-3 10c-6 4-14 0-13-8z" fill="${c}"/>`;
// Hair on top with a parting and the forehead showing (no fringe). part = x of the parting.
const hairTop = (c, shade, part = 50) => `<path d="M28 58C25 33 36 21.5 50 21.5S75 33 72 58c-1-9-4-17-9-22-4-3-${(63 - part).toFixed(1)}-5-${(63 - part + 0.5).toFixed(1)}-5.2${part < 50 ? `-3 .3-6 1.5-9 3.6` : `-4.5.3-9 1.9-12.5 4.8`}C34 42 29.5 49 28 58z" fill="${c}"/>
  <path d="M${part} 22.5c${part < 50 ? '-.6 2.6-.6 5.2-.2 8.2' : '0 2.8 0 5.6 0 8.5'}" fill="none" stroke="${shade}" stroke-width="1.5" stroke-linecap="round" opacity=".8"/>`;
const BLONDE = ['#f3d27a', '#d9ad48'];
const STRAWBERRY = ['#e7955a', '#c8703a'];
const DARK = ['#3b2924', '#5a4038'];
const BLUE = '#3d82d8';
const BLUE_GREEN = '#3a9c9c';
// Dave's cap with the Clubhouse logo: a roofline over a little flag on green hills.
const CAP = `
  <path d="M29.5 47c-1-4 0-7 1.5-8v9.5zM70.5 47c1-4 0-7-1.5-8v9.5z" fill="#8b6a50" opacity=".45"/>
  <path d="M27.5 46.5C27 29 37 19.5 50 19.5S73 29 72.5 46.5z" fill="#1f5c45"/>
  <path d="M50 19.8v26.5" stroke="#174a37" stroke-width="1.2" opacity=".6"/>
  <circle cx="50" cy="20.4" r="1.8" fill="#174a37"/>
  <path d="M25 46.5c8-4.2 42-4.2 50 0-3 5.2-44 5.2-50 0z" fill="#174a37"/>
  <path d="M41.5 33.5 50 27.8l8.5 5.7" fill="none" stroke="#fff" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M40.5 42c5-3.6 14-3.6 19 0z" fill="#6fae6a"/>
  <path d="M52.5 39.6V34" stroke="#fff" stroke-width="1"/><path d="M52.5 34l3.8 1.2-3.8 1.3z" fill="#f2c94c"/>`;
const SUNNIES = `
  <path d="M34.5 51.5 29.5 50M65.5 51.5l5-1.5" stroke="#1d2233" stroke-width="1.8" stroke-linecap="round"/>
  <rect x="34.5" y="48.5" width="13.5" height="9.5" rx="3.8" fill="#1d2233"/><rect x="52" y="48.5" width="13.5" height="9.5" rx="3.8" fill="#1d2233"/>
  <path d="M48 51.2q2-1.6 4 0" fill="none" stroke="#1d2233" stroke-width="1.8"/>
  <path d="M37.5 51.5l3-1.5M55 51.5l3-1.5" stroke="#fff" stroke-width="1.3" stroke-linecap="round" opacity=".45"/>`;

Object.assign(ART, {
  'blonde-long': {
    name: 'Long blonde hair', group: 'people', bg: '#fdf0c9',
    body: person({ shirt: '#ef7fb0', hairBack: longBack(BLONDE[0]), hairFront: hairTop(...BLONDE, 44), brows: BLONDE[1], iris: BLUE }),
  },
  'blonde-ponytail': {
    name: 'Blonde ponytail', group: 'people', bg: '#e2ecfd',
    body: person({
      shirt: '#7b62d6', brows: BLONDE[1], iris: BLUE,
      hairBack: `<path d="M68 34c12 2 17 14 13 30-2 9-7 15-11 17 3-9 3-20 0-29z" fill="${BLONDE[0]}"/><path d="M69 33c4-1 7 1 8 4" stroke="#ef7fb0" stroke-width="4.5" stroke-linecap="round" fill="none"/>`,
      hairFront: `<path d="M29 54C26.5 32 37 22 50 22s23.5 10 21 32c-1.5-8-4.5-15-9-19-7-4-17-4-24 0-4.5 4-7.5 11-9 19z" fill="${BLONDE[0]}"/>
        <path d="M38 27c5-2.6 11-3 17-1.4" fill="none" stroke="${BLONDE[1]}" stroke-width="1.4" stroke-linecap="round" opacity=".7"/>`,
    }),
  },
  'strawberry-long': {
    name: 'Strawberry blonde', group: 'people', bg: '#e1f4ea',
    body: person({ shirt: '#4f9de8', hairBack: longBack(STRAWBERRY[0]), hairFront: hairTop(...STRAWBERRY, 50), brows: STRAWBERRY[1], iris: BLUE }),
  },
  'strawberry-braid': {
    name: 'Strawberry braid', group: 'people', bg: '#fde4ee',
    body: person({
      shirt: '#2fb39a', brows: STRAWBERRY[1], iris: BLUE,
      hairBack: `<path d="M28 52c-2-18 8-28 22-28s24 10 22 28l-2 6H30z" fill="${STRAWBERRY[0]}"/>`,
      hairFront: `${hairTop(...STRAWBERRY, 44)}
        ${[[68, 66], [70, 74], [69.5, 82], [71, 90]].map(([x, y]) => `<ellipse cx="${x}" cy="${y}" rx="5" ry="5.2" fill="${STRAWBERRY[0]}" stroke="${STRAWBERRY[1]}" stroke-width="1.2"/>`).join('')}
        <circle cx="71" cy="96" r="2.6" fill="#7b62d6"/>`,
    }),
  },
  'clubhouse-cap': {
    name: 'Clubhouse cap', group: 'people', bg: '#e1f1e8',
    body: person({ shirt: '#2f3a6b', brows: '#8b6a50', iris: BLUE, extras: CAP }),
  },
  'cap-sunnies': {
    name: 'Cap & sunnies', group: 'people', bg: '#fff0de',
    body: person({ shirt: '#3d8ad6', brows: '#8b6a50', iris: BLUE, extras: CAP + SUNNIES }),
  },
  'dark-long': {
    name: 'Long dark hair', group: 'people', bg: '#ece5fd',
    body: person({ shirt: '#e0559a', hairBack: longBack(DARK[0]), hairFront: hairTop(...DARK, 44), brows: DARK[0], iris: BLUE_GREEN, freckles: true }),
  },
  'dark-shoulder': {
    name: 'Dark hair over shoulder', group: 'people', bg: '#dcf3ef',
    body: person({
      shirt: '#6c4fd0', brows: DARK[0], iris: BLUE_GREEN, freckles: true,
      hairBack: `<path d="M27 52c-2-20 8-31 23-31s25 11 23 31l1 16c-3 3-7 3-9 0l-1-8H39l-1 8c-3 3-7 3-9 0z" fill="${DARK[0]}"/>`,
      hairFront: hairTop(...DARK, 56),
      extras: `<path d="M27.5 55c-3.5 4-5.5 10-5.5 18 0 9 2 17 5 23 5 3 11 2 14-2-4-7-6-15-6-23 0-5 0-9-1-12-2.5 0-5-1.5-6.5-4z" fill="${DARK[0]}"/>
        <path d="M27 68c0 8 1.5 16 5 23" fill="none" stroke="${DARK[1]}" stroke-width="1.4" stroke-linecap="round" opacity=".8"/>`,
    }),
  },
});
for (const k of Object.keys(ART)) ART[k].group ||= 'animals';

export const AVATAR_KEYS = Object.keys(ART);
export const PEOPLE_KEYS = AVATAR_KEYS.filter((k) => ART[k].group === 'people');
export const ANIMAL_KEYS = AVATAR_KEYS.filter((k) => ART[k].group === 'animals');
export const isPhoto = (key) => /^photo:/.test(key || '');
// Background colours to choose from behind a photo.
export const PHOTO_BGS = ['f9d6e8', 'd6e6fb', 'e6dcfb', 'd5f0e6', 'fde9c4', 'fbd9cc', 'e9e3d6', 'ffffff', 'cfd5ea'];
export const photoWithBg = (key, hex) => `${String(key).split('~')[0]}~${hex}`;
export const photoBg = (key) => (String(key).split('~')[1] || '');
export const avatarName = (key) => (isPhoto(key) ? 'Photo' : ART[key]?.name || 'Animal');

/** An avatar as inline SVG. */
export function avatar(key, { size = 40, label = '' } = {}) {
  const photo = /^photo:(av-[A-Za-z0-9_-]+\.(?:jpg|png|webp))(?:~([0-9a-f]{6}))?$/.exec(key || '');
  if (photo) {
    // The colour sits behind the picture, so it shows through a photo with a see-through background.
    const a11y2 = label ? `role="img" aria-label="${label}"` : 'aria-hidden="true" focusable="false"';
    const id = `avp-${photo[1].replace(/\W/g, '')}`;
    return `<svg class="avatar photo" width="${size}" height="${size}" viewBox="0 0 100 100" ${a11y2}><defs><clipPath id="${id}"><circle cx="50" cy="50" r="50"/></clipPath></defs><g clip-path="url(#${id})"><rect width="100" height="100" fill="#${photo[2] || 'efe8f7'}"/><image href="/api/avatar-photos/${photo[1]}" width="100" height="100" preserveAspectRatio="xMidYMid slice"/></g></svg>`;
  }
  const a = ART[key] || ART.bear;
  const a11y = label ? `role="img" aria-label="${label}"` : 'aria-hidden="true" focusable="false"';
  return `<svg class="avatar" width="${size}" height="${size}" viewBox="0 0 100 100" ${a11y}><defs><clipPath id="av-${key}"><circle cx="50" cy="50" r="50"/></clipPath></defs><g clip-path="url(#av-${key})"><rect width="100" height="100" fill="${a.bg}"/>${a.body}</g></svg>`;
}
