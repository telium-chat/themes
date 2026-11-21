// Turns a submitted issue into the one theme that a pull request carries.
// The workflow is a thin shell around three exits, mirroring the main repo's
// registry-issue.mjs:
//   0  the theme is written and valid, ready to commit
//   3  duplicate id — report and close the issue
//   *  anything else — report and leave the issue open
//
// Moderation is NOT this script's job: it runs as its own step and its own
// job, because the "separate bot check" should be separable — see
// moderate-theme.mjs. This script validates format only.

import { mkdirSync, writeFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseThemeMeta, validateThemeDir, MAX_THEME_BYTES, MAX_THUMBNAIL_BYTES } from './validate-theme.mjs';

const THEMES_DIR = 'themes';

const usage = () => {
  console.error('usage: node scripts/theme-issue.mjs --body-file issue-body.md --created <iso-date>');
};

// ------------------------------------------------------- issue-form parsing

/// Issue forms submit markdown; find a named section by its heading and read
/// the fenced block inside it. Untrusted input: everything is treated as
/// text, never interpolated into shell or paths, and the theme id is
/// validated before it touches the filesystem.
export function sectionFor(body, label) {
  const lines = String(body || '').split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim().toLowerCase() === `### ${label.toLowerCase()}`);
  if (start === -1) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^### /.test(line));
  return (end === -1 ? rest : rest.slice(0, end)).join('\n');
}

export function fencedBlock(section) {
  const match = String(section || '').match(/```[a-z]*\r?\n([\s\S]*?)\r?\n```/);
  if (match) return match[1];
  const trimmed = String(section || '').trim();
  return trimmed || null;
}

export function checkboxChecked(section) {
  return /^\s*-\s\[[xX]\]\s/m.test(String(section || ''));
}

// ------------------------------------------------------------------- helpers

export function slugify(name) {
  const slug = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
  return /^[a-z0-9].{2,}/.test(slug) ? slug : null;
}

function existingIds(root) {
  const ids = [];
  try {
    for (const entry of readdirSync(root)) {
      if (existsSync(join(root, entry, `${entry}.theme.css`))) ids.push(entry);
    }
  } catch { /* no themes dir yet */ }
  return ids;
}

function dedupeNote(issueNumber) {
  return [
    'This id is already in the marketplace — themes are matched by id, and a second copy would be a fork pretending to be the first.',
    '',
    'If this is your theme and the listing needs updating, edit the existing files in a pull request instead of submitting the theme again. Otherwise pick a different `@name` and submit anew.',
    '',
    `Submitted in #${issueNumber}; closed as a duplicate.`,
  ].join('\n');
}

// ---------------------------------------------------------------------- main

export async function run({ body, created, issueNumber, root = process.cwd() } = {}) {
  const cssSection = sectionFor(body, 'Theme file');
  const css = fencedBlock(cssSection);
  if (!css) {
    console.log('The **Theme file** section is empty or had no pasteable content. Open a new submission and paste the full .theme.css there.');
    return { exit: 1 };
  }
  if (css.length > MAX_THEME_BYTES) {
    console.log(`The theme file is ${css.length} bytes; the cap is ${MAX_THEME_BYTES}. Split it or slim it down.`);
    return { exit: 1 };
  }

  const meta = parseThemeMeta(css);
  if (!meta) {
    console.log([
      'The file has no readable BetterDiscord header. It must start with a /** ... */ block containing at least:',
      '',
      '```css',
      '/**',
      ' * @name    Midnight Glass',
      ' * @author  nova',
      ' * @version 1.0.0',
      ' * @description A glassy dark theme.',
      '*/',
      '```',
      '',
      'Nothing was written; fix the header and resubmit.',
    ].join('\n'));
    return { exit: 1 };
  }

  const id = slugify(meta.name);
  if (!id) {
    console.log(`@name "${meta.name}" does not contain a usable id: lowercase letters, digits and hyphens, at least 3 characters. Rename the theme and resubmit.`);
    return { exit: 1 };
  }

  if (!checkboxChecked(sectionFor(body, 'Ownership'))) {
    console.log('The Ownership checkbox was not ticked. The marketplace only lists themes the submitter made or has the right to submit; tick the box and resubmit.');
    return { exit: 1 };
  }

  const ids = existingIds(join(root, THEMES_DIR));
  if (ids.includes(id)) {
    console.log(dedupeNote(issueNumber));
    return { exit: 3 };
  }

  const dir = join(root, THEMES_DIR, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${id}.theme.css`), css.endsWith('\n') ? css : `${css}\n`);

  // Thumbnail: fetched from the claimed URL by the workflow step (never by
  // this script, which has no network role); the URL is recorded so the step
  // can. A hostile URL can only waste one fetch — the validator caps the file
  // and rejects non-image extensions.
  const thumbSection = sectionFor(body, 'Thumbnail URL');
  const thumbnailUrl = (fencedBlock(thumbSection) || '').trim() || null;

  // Mechanical validation of what was just written, so the commit step never
  // ships something the PR check would bounce.
  const verdict = validateThemeDir(dir, id);
  if (!verdict.ok) {
    for (const error of verdict.errors) console.log(`- ${error}`);
    return { exit: 1 };
  }

  const title = `${meta.name} by ${meta.author}`;
  const identity = id;
  return { exit: 0, id, title, identity, thumbnailUrl, created };
}

const isMain = import.meta.url === `file://${process.argv[1]}`;

if (isMain) {
  const args = process.argv.slice(2);
  const read = (flag) => {
    const at = args.indexOf(flag);
    return at !== -1 ? args[at + 1] : null;
  };
  const bodyFile = read('--body-file');
  const created = read('--created');
  if (!bodyFile) {
    usage();
    process.exit(2);
  }
  let body = '';
  try {
    body = readFileSync(bodyFile, 'utf8');
  } catch (error) {
    console.error(`cannot read ${bodyFile}: ${error.message}`);
    process.exit(2);
  }
  const issueNumber = Number(read('--issue-number')) || 0;
  const outcome = await run({ body, created, issueNumber });

  // The workflow reads these with `$GITHUB_OUTPUT`.
  const output = [];
  if (outcome.exit === 0) {
    output.push(`identity=${outcome.identity}`);
    output.push(`slug=${outcome.id}`);
    output.push(`title=${outcome.title}`);
  }
  const outputFile = process.env.GITHUB_OUTPUT;
  if (outputFile && output.length) {
    writeFileSync(outputFile, `${output.join('\n')}\n`, { flag: 'a' });
  }
  console.log(outcome.exit === 0 ? `wrote themes/${outcome.id}/` : '');
  process.exit(outcome.exit);
}
