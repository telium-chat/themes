# Telium Themes

The community theme marketplace for [Telium](https://github.com/telium-chat/telium).
Themes are BetterDiscord-style `.theme.css` files: one file whose meta header
(`@name`, `@author`, `@description`) is read by machines and whose CSS body is
applied over the app as-is. Everything here runs on GitHub — no server, no
database.

```
submit an issue ──▶ theme-pr.yml turns it into a pull request
                    (validate-theme.mjs + moderate-theme.mjs run first,
                     and again on every PR update)
                          │
                          ▼
               a maintainer merges
                          │
                          ▼
catalog.yml rebuilds catalog.json hourly, refreshing download
counts from the jsDelivr stats API (per-file hit counts for
files served from this repo)
                          │
                          ▼
the Telium client lists themes from catalog.json and installs
the raw .theme.css with one click
```

## Submitting a theme

1. Open a new issue with the **Submit a theme** template.
2. Paste the full contents of your `.theme.css` (BetterDiscord header included),
   and a URL to a thumbnail (optional but strongly recommended — it is what
   people see in the marketplace grid).
3. The bot validates the file, moderates it (blocklist plus an AI moderation
   pass over the text), and opens a pull request. A maintainer merges it.
4. Your theme appears in the app under **Settings → Themes → Theme
   marketplace**.

Pull requests are equally welcome if you prefer Git — the same validators and
the same moderation run on them.

## Theme format

`themes/<id>/<id>.theme.css`, where `<id>` is a lowercase slug (3–40 chars).
The file must start with a BetterDiscord meta block; `@name`, `@author` and
`@description` are required:

```css
/**
 * @name    Midnight Glass
 * @author  nova
 * @version 1.2.0
 * @description A glassy dark theme.
 * @license MIT
 * @tags    dark, glass, blur
*/

:root { --background: oklch(14% 0.02 286); }
```

Optional header fields the marketplace understands: `@version`, `@license`,
`@tags` (comma-separated), `@website`, `@source`, `@authorLink`.

### Images, wallpapers, fonts

A theme folder may ship up to **10 assets**: images (png / jpg / jpeg / webp /
gif / svg) and fonts (woff2 / woff / ttf / otf), ≤2 MB each, alongside the CSS. Reference them by bare filename and
the app rewrites the name to the catalog URL at injection time:

```css
body {
  background: url('background.svg') center / cover no-repeat fixed, oklch(16% 0.03 250);
}
:root {
  /* Translucent surfaces let the wallpaper show through. */
  --background: oklch(16% 0.03 250 / 62%);
}
```

Fonts work the same way. Ship the file and point the app's font variables at it:

```css
@font-face {
  font-family: 'Inter';
  src: url('inter.woff2') format('woff2');
}
:root {
  --font-sans: 'Inter', system-ui, sans-serif;
  --font-mono: ui-monospace, monospace;
}
```

The validator checks that every relative `url(...)` names a file the folder
actually ships — a theme whose wallpaper is missing renders broken and never
reaches the marketplace.

### Where a theme may load files from

Every `url(...)` in CSS is a network request, and whoever runs the server it
points at sees the IP address and online times of everyone using the theme.
So the Telium client only lets a theme load files from **this catalog**
(`cdn.jsdelivr.net/gh/telium-chat/themes@main/…`), from `data:` URLs, or by
relative filename. Anything else, including font CDNs and image hosts, makes
the client refuse the whole theme, and `@import` is refused outright. The
validator applies the same rules, so a submission finds out at review time.
Ship images and fonts in the theme folder instead.

### Changing the app's wording

An optional `strings.json` (≤16 KB, ≤400 entries, values ≤200 chars) lets a
theme reword UI strings:

```json
{
  "settings.theme.locked": "Midnight Glass is on, so the included palettes are paused."
}
```

Some wording can't be changed: sign-in, recovery, encryption, verification
and other security text, permissions, update warnings, errors, the shared
buttons (`common.*`), and the controls that turn the theme off. The validator
rejects those keys and the client ignores them, because a theme should never
be able to make a "Cancel" button read "Confirm".

Only keys the running app actually knows take effect — a theme cannot invent
new screens or rename things that don't exist, and unknown keys are dropped
at apply time. Interpolation placeholders in the original string (like
`{count}`) should be kept in the override or the sentence will lose its
number. The strings apply while the theme is active and revert when it is
turned off.

Put a thumbnail at `themes/<id>/thumbnail.png` (jpg/webp/svg also accepted,
≤200 KB). Themes are capped at 512 KB.

### What a theme can style

Telium's palette is CSS custom properties, so most themes only need to
override variables on `:root`:

| Token | Role |
|---|---|
| `--background`, `--background-secondary` | page and app background |
| `--surface`, `--surface-secondary`, `--surface-tertiary` | cards, panels, inputs |
| `--border`, `--border-secondary`, `--separator` | edges |
| `--foreground`, `--muted` | text |
| `--accent`, `--accent-solid`, `--accent-hover`, `--accent-soft` | links, buttons, highlights |
| `--rail`, `--rail-hover`, `--rail-active`, `--strip` | the guild rail |

Arbitrary selectors are allowed too, as in BetterDiscord
(`.rail-tile__face { border-radius: 9999px; }` and so on). The theme engine
layers the file over the app's own palette; the six-knob schemes in the app
keep working underneath.

## Moderation and quality

Nothing merges without three passes over the submission:

1. **`validate-theme.mjs`** — mechanical checks: meta header present, id
   slug-shaped, size caps, thumbnail format and size, **and a CSS linter**
   (unbalanced or unclosed braces, unterminated comments or strings, HTML
   tags or markdown fences pasted into the file, files with no actual
   declarations). This layer needs no key and no network, so it runs on
   every path.
2. **`moderate-theme.mjs`, appropriateness pass** — a blocklist scan
   (leetspeak-normalised) over every field *and* the CSS body, then an AI
   moderation pass (OpenAI moderation endpoint, `MODERATION_API_KEY`
   secret) over the name, author, description and tags.
3. **`moderate-theme.mjs`, code review pass** — a second AI job that reads
   the CSS and judges whether the theme **works**: selectors that can never
   match, declarations with no effect, overrides of custom properties the
   app never reads, or a file whose visible effect contradicts its own
   header. Ugly-but-working themes pass; taste is not the reviewer's job.

If the key is set and the endpoint is unreachable, the check **fails
closed** — a submission is never waved through because a reviewer was down.
With no key configured, gate 1 still runs everywhere and gates 2–3 run as
the blocklist/linter only.

A flagged or broken submission never becomes a pull request, and a PR that
edits a theme into something flagged or broken fails its required check.
Human merge is the final gate either way.

## One-time setup

- Create the labels `theme`, `moderated`, and `flagged` (GitHub does not
  create labels named in issue templates).
- Add `MODERATION_API_KEY` as an Actions secret (optional — without it the
  blocklist still runs, and the AI pass is skipped with a note).
- Optional: a `THEMES_BOT_TOKEN` PAT so bot-created PRs trigger CI without
  manual approval, mirroring `REGISTRY_BOT_TOKEN` in the main repo.
- Serve through jsDelivr (automatic for any public GitHub repo) so the client
  can resolve `cdn.jsdelivr.net/gh/telium-chat/themes@main/...` URLs and the
  hourly workflow can read per-file download counts.

## Testing without making anything public

The pipeline and the app test separately, because they have different
privacy limits: GitHub Actions, issue forms and secrets all work in private
repositories, but **jsDelivr and unauthenticated raw URLs only serve public
repos** — so the client can't fetch a catalog from a private repo. Local
testing covers the client; a private test repo covers the pipeline.

### 1. The client, fully local (no GitHub at all)

```bash
# In the themes repo — one command:
node scripts/dev-serve.mjs
# serves catalog + themes + thumbnails, AND every 30s pulls main from
# origin and rebuilds the catalog with local URLs (THEMES_SYNC_MS tunes
# the interval), so merged submissions arrive without touching anything.

# In telium/web (restart the dev server after setting this):
VITE_TELIUM_THEMES_URL=http://127.0.0.1:8787/catalog.json npm run dev
```

Settings → Themes now shows this repo's catalog from your machine:
thumbnails, search, install/apply/remove, favorites, and the trending row
all work. To exercise download counts and the weekly rotation, hand-edit
`downloads` in `catalog.json` (the local build writes zeros) — trending is a
pure function of those numbers and the ISO week, so changing counts and
reload shows the same card order a real week boundary would produce. The
client refreshes its catalog copy every 5 minutes, so a theme merged on
GitHub appears in the app within about five minutes of the sync — no cache
surgery.

### 2. The submission pipeline, in a private test repo

Push `telium-themes/` to a **private** repo and file a test issue. Everything
mechanical works there on the free plan: the issue form, the
`theme-pr.yml` workflow, `MODERATION_API_KEY` as an Actions secret, the
bot-opened pull request, and re-validation on the PR. The client can't read
the private catalog, so pair this with step 1: after merging locally, run
`git pull && node scripts/build-catalog.mjs --no-counts` and keep the dev
server pointed at the checkout.

Moderation also runs locally with no CI and no repo at all:

```bash
MODERATION_API_KEY=sk-... node scripts/moderate-theme.mjs themes/midnight-glass
```

### 3. The real CDN path, before the real repo exists

jsDelivr needs a public repo, so the one thing that can't be tested
privately is the production fetch (CDN URLs + real download counts). A
throwaway **public** repo with an unguessable name works for that — the
name is the only thing disclosed, and the client is pointed at it by
`VITE_TELIUM_THEMES_URL` — and can be deleted afterwards. This is the only
step that ever needs to be public, and nothing in it has to be the final
`telium-chat/themes`.

### 4. Unit tests

```bash
cd telium/web && npm test          # or: npx vitest run src/test/themes.test.js src/test/theme-marketplace.test.jsx
```

## Scripts

| Script | Role |
|---|---|
| `scripts/theme-issue.mjs` | turns a submitted issue into the files of one PR |
| `scripts/validate-theme.mjs` | mechanical checks, usable standalone |
| `scripts/moderate-theme.mjs` | blocklist + AI moderation, usable standalone |
| `scripts/build-catalog.mjs` | rebuilds `catalog.json`, merging download counts |
