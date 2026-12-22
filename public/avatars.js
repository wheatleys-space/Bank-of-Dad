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

export const AVATAR_KEYS = Object.keys(ART);
export const avatarName = (key) => ART[key]?.name || 'Animal';

/** An avatar as inline SVG. */
export function avatar(key, { size = 40, label = '' } = {}) {
  const a = ART[key] || ART.bear;
  const a11y = label ? `role="img" aria-label="${label}"` : 'aria-hidden="true" focusable="false"';
  return `<svg class="avatar" width="${size}" height="${size}" viewBox="0 0 100 100" ${a11y}><defs><clipPath id="av-${key}"><circle cx="50" cy="50" r="50"/></clipPath></defs><g clip-path="url(#av-${key})"><rect width="100" height="100" fill="${a.bg}"/>${a.body}</g></svg>`;
}
