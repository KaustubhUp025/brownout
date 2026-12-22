# Brownout CI brand

Open `brand/index.html` for the brand sheet. This file holds the rules.

## The mark: a plug

- The two prongs are the two keys: the SonarQube Cloud gate and the Merge Guard.
- The rust cord sags once. That is the night's one regression, and the pull-the-plug test the product passes.
- From 24 px up, use `mark.svg` (a 48 grid). Below 24 px, use `mark-small.svg` (a 16 grid: prongs, body and a short cord). `favicon.svg` is the small drawing.
- On ink, use `mark-on-ink.svg`. For one-colour print, use `mark-mono.svg`; it takes `currentColor`.
- `avatar.svg` and `avatar.png` (512 px) are the GitHub and social avatar: the plug on an ink square.
- Keep one prong's width clear on every side. Never rotate, outline, animate the shape apart, or add a glow.

## Lockups

- The wordmark is "Brownout CI" in Syne 700 with "CI" in rust, set to the right of the mark.
- `logo.svg`, `logo-on-ink.svg` and `logo-mono.svg` have the wordmark as outlines (Syne 700, SIL Open Font License), so they render the same everywhere without the font.
- `logo.png` (transparent) and `logo-on-ink.png` are raster copies for places that take no SVG.

## Colour

| Token | Hex | Job |
|---|---|---|
| paper | `#f5f1eb` | the page, the morning report |
| ink | `#0f0d0b` | text, slabs, the night's logs |
| rust | `#b14420` (on ink `#df784e`) | the one accent: Tirion's fix, the plug's cord |
| muted | `#5c5753` | secondary text |

- Rust appears once per screen. Never a gradient, a glow or a second accent.
- Sponsors are named in text: Omega (Future AGI), Tirion and SonarQube Cloud (SonarSource). Their logos never go inside ours or beside it as a lockup.

## States

Every state is an icon and a word, never colour alone. The words match the code.

| State | Icon | Light | On ink | In the code |
|---|---|---|---|---|
| pass | check | `#21763c` | `#75d78d` | `CheckStatus "pass"`, SonarQube gate passed, `brownout/guard` success |
| review | diamond | `#875800` | `#e9b452` | `CheckStatus "review"` |
| block | cross | `#be2323` | `#ff7f6c` | `CheckStatus "block"`, SonarQube gate failed |
| pending | ring | `#5c5753` | `#a9a49e` | `brownout/guard` pending, before both keys are in |
| environment regression | sag | `#b14420` | `#df784e` | Diagnoser class `environment-regression` |
| needs a person | person | ink | paper | `needs-human`, and the wait in `ready/<label>` |
| drill | hatch | `#5c5753` | `#a9a49e` | evidence `kind: "drill"` |

- A drill is hatched and labelled "drill". Its counts never join real counts, as `docs/evidence-schema.md` requires.
- A sample screen carries a SAMPLE watermark.
- State text contrast is at least 5:1 on paper and 7.8:1 on ink.

## The crew: agent colours

One colour per Omega workflow, for ledger rails and timelines. The name always sits beside the colour, and text stays in ink.

| Workflow | Light | On ink |
|---|---|---|
| scout | `#1666aa` | `#5b9ddf` |
| canary | `#aa7e00` | `#c3972a` |
| diagnoser | `#7f3e8e` | `#b576c3` |
| migrator (runs Tirion, so it wears the rust) | `#b14420` | `#df784e` |
| verifier | `#00839b` | `#35afc9` |

These pass every check of the dataviz palette validator, on paper (`#f5f1eb`) and on ink (`#0f0d0b`): lightness band, chroma floor, colour-blind separation, normal-vision separation and contrast.

## Type

- Syne 700 for heads.
- Onest 400 and 500 for reading and labels.
- JetBrains Mono 500 for SHAs, checks and spend.
- Labels are sentence case and untracked. Never tracked capitals.

## Files

- `tokens.css`: the Hallmark Terrazzo tokens plus slab, state (`--state-*`) and agent (`--agent-*`) tokens. `.on-ink` switches to the ink values.
- `tokens.json`: the same values for the site, the video and the report theme.
- `base.css`: the Hallmark base.
- `social-preview.png`: 1280×640, from `social-preview.html`.
- `tools/gen.py`, `tools/sheet.py` and `tools/outline.py` (needs the Syne font file as its first argument): regenerate every file above (`python brand/tools/gen.py brand`, then `sheet.py brand`; the PNGs are rendered with a headless browser).
- `concept/`: the identity page.
- `logo-options/`: the six marks the user chose from (logo 3, the plug, won).
