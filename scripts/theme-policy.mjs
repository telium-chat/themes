// The network and wording policy the Telium client enforces on every theme,
// mirrored here so a submission learns about a violation at review time
// rather than by the client silently refusing it. The client is the real
// enforcement (web/src/lib/themes.js and i18n/catalog/index.js); keep the
// two in step — the scanner below is a verbatim copy of the client's.

/// Where theme CSS may load files from: this repository's reviewed files on
/// `main`, nowhere an author controls. Relative names and data: URLs are fine.
export const ALLOWED_PREFIXES = [
  'https://cdn.jsdelivr.net/gh/telium-chat/themes@main/',
  'https://raw.githubusercontent.com/telium-chat/themes/main/',
];

const HEX = /[0-9a-fA-F]/;
const SPACE = /[ \t\n\r\f]/;
const isNameChar = (c) => c !== undefined && (/[A-Za-z0-9_-]/.test(c) || c.charCodeAt(0) >= 0x80);
const validEscape = (css, i) => css[i] === '\\' && css[i + 1] !== undefined && !/[\n\r\f]/.test(css[i + 1]);

function consumeEscape(css, i) {
  let j = i + 1;
  if (j >= css.length) return ['\uFFFD', j];
  if (!HEX.test(css[j])) return [css[j], j + 1];
  let hex = '';
  while (j < css.length && hex.length < 6 && HEX.test(css[j])) hex += css[j++];
  if (css[j] === '\r' && css[j + 1] === '\n') j += 2;
  else if (SPACE.test(css[j] || '')) j += 1;
  const cp = parseInt(hex, 16);
  const bad = cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff);
  return [bad ? '\uFFFD' : String.fromCodePoint(cp), j];
}

/// A tokenizer just deep enough for the policy, following CSS Syntax 3 where
/// it matters: comments are skipped, strings and unquoted `url()` bodies are
/// read with escapes decoded, and identifiers are decoded too — so `\75rl(`
/// and `@\69mport` are seen for what the browser will see. Regexes over the
/// raw text cannot be trusted with this; escapes and quote games walk past
/// them. Strings inside `[...]` are attribute-selector operands (never
/// fetched) and are left out, so `a[href^="https://…"]` is not a violation.
export function scanThemeCss(css) {
  const refs = [];
  let imports = 0;
  if (typeof css !== 'string') return { refs, imports };
  const n = css.length;
  let i = 0;
  let brackets = 0;
  const readName = () => {
    let name = '';
    while (i < n) {
      if (isNameChar(css[i])) { name += css[i]; i += 1; } else if (validEscape(css, i)) {
        const [ch, j] = consumeEscape(css, i);
        name += ch;
        i = j;
      } else break;
    }
    return name;
  };
  const readString = (quote) => {
    i += 1;
    let value = '';
    while (i < n) {
      const c = css[i];
      if (c === quote) { i += 1; break; }
      if (c === '\n' || c === '\r' || c === '\f') break;
      if (c === '\\') {
        const next = css[i + 1];
        if (next === undefined) { i += 1; break; }
        if (next === '\n' || next === '\f') { i += 2; continue; }
        if (next === '\r') { i += css[i + 2] === '\n' ? 3 : 2; continue; }
        const [ch, j] = consumeEscape(css, i);
        value += ch;
        i = j;
        continue;
      }
      value += c;
      i += 1;
    }
    return value;
  };
  while (i < n) {
    const c = css[i];
    if (c === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      i = end < 0 ? n : end + 2;
      continue;
    }
    if (c === '"' || c === "'") {
      const value = readString(c);
      if (brackets === 0) refs.push(value);
      continue;
    }
    if (c === '[') { brackets += 1; i += 1; continue; }
    if (c === ']') { brackets = Math.max(0, brackets - 1); i += 1; continue; }
    if (c === '{' || c === '}' || c === ';') { brackets = 0; i += 1; continue; }
    if (c === '@') {
      i += 1;
      if (readName().toLowerCase() === 'import') imports += 1;
      continue;
    }
    if (isNameChar(c) || validEscape(css, i)) {
      const name = readName();
      if (css[i] === '(' && name.toLowerCase() === 'url') {
        i += 1;
        while (i < n && SPACE.test(css[i])) i += 1;
        // A quoted argument is an ordinary string token: the branch above
        // reads it on the next turn of the loop.
        if (css[i] === '"' || css[i] === "'") continue;
        let value = '';
        while (i < n && css[i] !== ')') {
          if (validEscape(css, i)) {
            const [ch, j] = consumeEscape(css, i);
            value += ch;
            i = j;
          } else { value += css[i]; i += 1; }
        }
        i += 1;
        refs.push(value.trim());
      }
      continue;
    }
    i += 1;
  }
  return { refs, imports };
}

const BASE = 'https://telium.invalid/';

/// `{ ok, blocked: [host], imports }` — `@import` is refused outright.
export function checkThemeUrls(css, prefixes = ALLOWED_PREFIXES) {
  const { refs, imports } = scanThemeCss(css);
  const blocked = new Set();
  for (const ref of refs) {
    let url;
    try { url = new URL(ref.trim(), BASE); } catch { continue; }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') continue;
    if (url.origin === new URL(BASE).origin) continue;
    if (prefixes.some((prefix) => url.href.startsWith(prefix))) continue;
    blocked.add(url.host || url.href);
  }
  return { ok: blocked.size === 0 && imports === 0, blocked: [...blocked], imports };
}

/// Wording themes may not change (security, sign-in, shared buttons, the
/// theme's own off switch). The client drops these at apply time.
const PROTECTED_PREFIXES = [
  'common.', 'errors.', 'auth.', 'security.', 'migration.', 'privacy.', 'perms.', 'updates.',
  'app.crash.', 'onboarding.recoveryKey.', 'chat.encryption.', 'chat.delivery.',
  'bots.install.', 'bots.intent.', 'bots.capability.', 'settings.market.local.',
];
const PROTECTED_KEYS = new Set([
  'settings.market.active', 'settings.market.activeHint', 'settings.market.activeBanner',
  'settings.market.missingBanner', 'settings.market.remove', 'settings.market.blockedBanner',
  'settings.market.blocked', 'settings.market.blockedImport',
]);

export function themeMayReword(key) {
  return typeof key === 'string'
    && !PROTECTED_KEYS.has(key)
    && !PROTECTED_PREFIXES.some((prefix) => key.startsWith(prefix));
}
