// Nicknames without accounts: pick a name of 2 to 24 characters, kept only on this device.
// Two people with the same name can meet: whoever comes second is shown with a short random
// suffix ("Ada-7kq2x") for that room only; the saved nickname does not change.
export const NICK_MIN = 2;
export const NICK_MAX = 24;
const SUFFIX_ABC = 'abcdefghjkmnpqrstuvwxyz23456789';

// NFC, no control / invisible / direction characters, single spaces, at most NICK_MAX characters.
export function cleanNick(s) {
  const plain = String(s ?? '').normalize('NFC').replace(/\s+/g, ' ').replace(/[\p{C}\u200B-\u200F\u2028-\u202F\u2060-\u206F]/gu, '');
  return [...plain.replace(/ +/g, ' ').trim()].slice(0, NICK_MAX).join('').trim();
}
export const validNick = (s) => [...cleanNick(s)].length >= NICK_MIN;
export const sameNick = (a, b) => cleanNick(a).toLowerCase() === cleanNick(b).toLowerCase();

const randomSuffix = () => Array.from(crypto.getRandomValues(new Uint8Array(5)), (n) => SUFFIX_ABC[n % SUFFIX_ABC.length]).join('');
export const withSuffix = (nick, suffix) => `${[...nick].slice(0, NICK_MAX - suffix.length - 1).join('')}-${suffix}`;

// The name to show in a place where `taken` names are already in use.
export function uniqueNick(nick, taken, suffix = randomSuffix) {
  const base = cleanNick(nick);
  let name = base;
  while (taken.some((n) => sameNick(n, name))) name = withSuffix(base, suffix());
  return name;
}
