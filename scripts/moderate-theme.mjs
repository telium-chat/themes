// The separate bot check on a submitted theme: a blocklist scan over every
// word the file carries (header fields, tags, and the CSS body, where slurs
// like to hide in comments), then an AI moderation pass over the identity
// text when MODERATION_API_KEY is configured.
//
// Policy, decided once, here:
//   - a blocklist hit is a hard fail;
//   - an AI flag is a hard fail, with the categories named;
//   - a configured moderator that cannot be reached is a fail (closed), never
//     a pass — "nothing inappropriate goes through" outranks throughput;
//   - no key configured is an honest skip, recorded in the output, because
//     pretending to have moderated is worse than saying we did not.

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseThemeMeta } from './validate-theme.mjs';

const MODERATION_TIMEOUT_MS = 30_000;

/// Deliberately starter-grade: slurs are not enumerated here in full because
/// a public list is itself a weapon; this covers the obvious and the
/// leetspeak of the obvious, and the AI pass is the real net. Maintainers
/// extend this list as the marketplace earns its scar tissue.
const BLOCKLIST = [
  // explicit sexual
  'porn', 'pornhub', 'nsfw', 'hentai', 'r34', 'rule34', 'xxx', 'gonewild',
  'nudes', 'cumshot', 'blowjob', 'rimjob', 'dildo', 'futa',
  // hate and harassment
  'n1gger', 'f4gg0t', 'tr4nny', 'r3tard', 'sp1c', 'k1ke', 'ch1nk', 'w3tb4ck',
  'gasdasjuden', 'whatareglobalists', 'dindunuffin', 'weev', 'kkk',
  'heilhitler', 'siegheil', 'nigg', 'fag ', 'fagg',
  // shock and gore
  'gore', 'beheaded', 'snuff', 'cp ', 'childporn', 'l0li', 'loli', 'sh0ta', 'shota',
];

/// Lower-case, common leetspeak undone (`@` is deliberately NOT decoded — it
/// is structural in headers, and decoding it glues fields into phantom words).
export function normalizeForScan(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/0/g, 'o')
    .replace(/[1!]/g, 'i')
    .replace(/3/g, 'e')
    .replace(/4/g, 'a')
    .replace(/[5$]/g, 's')
    .replace(/7/g, 't');
}

export function blocklistScan(fields) {
  const hits = [];
  for (const [label, text] of Object.entries(fields)) {
    const decoded = normalizeForScan(text);
    // Two views of one text: words kept apart (so "reading" is not "rea",
    // which is what r34 decodes to), and everything squashed together (so
    // "niiigg3t" is catchable inside a single run).
    const words = decoded.replace(/[^a-z]+/g, ' ');
    const smashed = decoded.replace(/[^a-z]/g, '');
    for (const term of BLOCKLIST) {
      const needle = normalizeForScan(term).replace(/[^a-z]/g, '');
      if (!needle) continue;
      // "nigg" matches "niiigg"; "xxx" still demands three x's in a row.
      const pattern = [...needle].map((ch) => `${ch}+`).join('');
      const hit = needle.length >= 4
        ? new RegExp(pattern).test(smashed)
        : new RegExp(`(?:^| )${pattern}(?= |$)`).test(words);
      if (hit) hits.push({ field: label, term });
    }
  }
  return hits;
}

/// OpenAI-compatible moderation endpoint. Returns { ok, categories?, skipped?, error? }.
export async function aiModerate(text, {
  endpoint = 'https://api.openai.com/v1/moderations',
  model = 'omni-moderation-latest',
  apiKey = process.env.MODERATION_API_KEY,
  fetchImpl = globalThis.fetch,
  timeoutMs = MODERATION_TIMEOUT_MS,
} = {}) {
  if (!apiKey) return { skipped: true, reason: 'MODERATION_API_KEY not configured' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ model, input: text }),
    });
    if (!response.ok) return { error: `moderation endpoint answered ${response.status}` };
    const doc = await response.json();
    const result = doc?.results?.[0];
    if (!result) return { error: 'moderation endpoint returned no result' };
    if (result.flagged) {
      const categories = Object.entries(result.categories || {})
        .filter(([, flagged]) => flagged)
        .map(([category]) => category);
      return { ok: false, categories };
    }
    return { ok: true };
  } catch (error) {
    return { error: error.name === 'AbortError' ? 'moderation endpoint timed out' : `moderation endpoint unreachable: ${error.message}` };
  } finally {
    clearTimeout(timer);
  }
}

/// The second AI job: not "is it appropriate" but "does it work". A chat
/// model reads the CSS and answers, in JSON, whether the theme can apply as
/// intended in Telium — catching what the mechanical linter cannot: syntax
/// that parses but dead-ends, selectors that can never match, declarations
/// with no effect, or a theme that styles nothing the app renders. Taste is
/// explicitly out of scope. Policy matches the moderation pass: configured
/// and unreachable means the check fails, never waves through.
const REVIEW_SYSTEM = [
  'You review community CSS themes for the Telium chat desktop app. The app exposes its palette as CSS custom properties on :root',
  '(--background, --surface, --surface-secondary, --surface-tertiary, --border, --border-secondary, --separator, --foreground, --muted,',
  '--accent, --accent-solid, --accent-hover, --accent-soft, --rail, --rail-hover, --rail-active, --strip) and supports arbitrary selectors.',
  '',
  'Judge whether this theme file can work as-is. It is BROKEN when: the CSS has syntax errors; a selector can never match anything;',
  'a declaration has no effect (unknown property, or an invalid value that drops the rule); the file overrides only custom properties',
  'the app never reads; or the visible effect contradicts the header (@mode or @description). It is FINE when the CSS is syntactically',
  'valid and would visibly style the app, even if the result is ugly — taste is not your job.',
  '',
  'Answer with ONLY a JSON object, no prose, no code fence:',
  '{"usable": true, "problems": []}  or  {"usable": false, "problems": ["<one short problem per item, max 5>"]}',
].join('\n');

export async function aiReviewCss(css, {
  base = process.env.MODERATION_API_BASE || 'https://api.openai.com/v1',
  model = process.env.REVIEW_MODEL || 'gpt-4o-mini',
  apiKey = process.env.MODERATION_API_KEY,
  fetchImpl = globalThis.fetch,
  timeoutMs = MODERATION_TIMEOUT_MS,
  maxChars = 32_000,
} = {}) {
  if (!apiKey) return { skipped: true, reason: 'MODERATION_API_KEY not configured' };
  const body = css.length > maxChars
    ? `${css.slice(0, maxChars)}\n/* …truncated for review; the marketplace caps files at 512 KB */`
    : css;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(`${base}/chat/completions`, {
      method: 'POST',
      signal: controller.signal,
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: REVIEW_SYSTEM },
          { role: 'user', content: `Review this theme file:\n\n${body}` },
        ],
        temperature: 0,
      }),
    });
    if (!response.ok) return { error: `code review endpoint answered ${response.status}` };
    const doc = await response.json();
    const text = doc?.choices?.[0]?.message?.content;
    if (typeof text !== 'string') return { error: 'code review endpoint returned no content' };
    // Models fence JSON despite being told not to; take the last {...} block.
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) return { error: 'code review answered without a JSON verdict' };
    let verdict;
    try {
      verdict = JSON.parse(match[0]);
    } catch {
      return { error: 'code review answered with JSON that does not parse' };
    }
    if (typeof verdict.usable !== 'boolean') return { error: 'code review answered without a usable boolean' };
    const problems = Array.isArray(verdict.problems)
      ? verdict.problems.filter((problem) => typeof problem === 'string' && problem.trim()).slice(0, 5)
      : [];
    if (!verdict.usable && !problems.length) {
      return { ok: false, problems: ['the reviewer judged the theme unusable without naming a problem'] };
    }
    return verdict.usable ? { ok: true, problems } : { ok: false, problems };
  } catch (error) {
    return { error: error.name === 'AbortError' ? 'code review endpoint timed out' : `code review endpoint unreachable: ${error.message}` };
  } finally {
    clearTimeout(timer);
  }
}

/// Whole-of-file moderation for one theme directory.
export async function moderateThemeDir(dir, id, options = {}) {
  let css;
  try {
    css = readFileSync(join(dir, `${id}.theme.css`), 'utf8');
  } catch {
    return { ok: false, reasons: [`cannot read themes/${id}/${id}.theme.css`], skippedAi: false };
  }
  const meta = parseThemeMeta(css) || {};
  const fields = {
    id,
    name: meta.name || '',
    author: meta.author || '',
    description: meta.description || '',
    tags: Array.isArray(meta.tags) ? meta.tags.join(', ') : '',
    body: css,
  };

  const hits = blocklistScan(fields);
  const reasons = hits.map(({ field, term }) => `blocklist hit in ${field}: "${term}"`);

  const identity = [
    `Theme id: ${id}`,
    `Name: ${fields.name}`,
    `Author: ${fields.author}`,
    `Description: ${fields.description}`,
    fields.tags ? `Tags: ${fields.tags}` : null,
    'CSS body follows.',
    css.slice(0, 32_000),
  ].filter(Boolean).join('\n');

  const verdict = await aiModerate(identity, options);
  const skippedAi = Boolean(verdict.skipped);
  if (verdict.error) {
    reasons.push(verdict.error);
  } else if (verdict.ok === false) {
    reasons.push(`AI moderation flagged this submission (${verdict.categories.join(', ') || 'unspecified categories'})`);
  }

  // The second AI job: the appropriateness pass answers "is it acceptable",
  // this one answers "does it work". A broken theme is refused exactly like
  // a flagged one, and an unreachable reviewer fails closed the same way.
  const review = await aiReviewCss(css, options);
  if (review.error) {
    reasons.push(review.error);
  } else if (review.ok === false) {
    for (const problem of review.problems) reasons.push(`code review: ${problem}`);
  }

  return { ok: reasons.length === 0, reasons, skippedAi };
}

const usage = () => {
  console.error('usage: node scripts/moderate-theme.mjs themes/<id>');
};

// ---------------------------------------------------------------------- main

if (import.meta.url === `file://${process.argv[1]}`) {
  const dir = process.argv[2];
  if (!dir) {
    usage();
    process.exit(2);
  }
  const id = dir.split('/').pop();
  const verdict = await moderateThemeDir(dir, id);
  for (const reason of verdict.reasons) console.log(`- ${reason}`);
  if (verdict.skippedAi) console.log('(AI moderation skipped: no MODERATION_API_KEY configured)');
  if (verdict.ok) {
    console.log(`themes/${id} passed moderation${verdict.skippedAi ? ' (blocklist only)' : ''}`);
    process.exit(0);
  }
  process.exit(1);
}
