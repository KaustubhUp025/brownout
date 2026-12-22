import os, sys, json
B = sys.argv[1]
INK, PAPER, RUST, RUST_D, PAPER_INK = '#0f0d0b', '#f5f1eb', '#b14420', '#df784e', '#eae7e2'
def plug(ink, cord):
    return (f'<rect x="14" y="3" width="6" height="11" fill="{ink}"/><rect x="28" y="3" width="6" height="11" fill="{ink}"/>'
            f'<rect x="8" y="13" width="32" height="19" rx="4" fill="{ink}"/><path d="M16 32H32L28.5 38H19.5Z" fill="{ink}"/>'
            f'<path d="M21 38H27V40C27 43.5 30 45 33 45H44V48H33C27.5 48 24 46 24 41.5C24 46 20.5 48 15 48H4V45H15C18 45 21 43.5 21 40Z" fill="{cord}"/>')
def plug16(ink, cord):
    return (f'<rect x="4" y="0.5" width="2.5" height="4" fill="{ink}"/><rect x="9.5" y="0.5" width="2.5" height="4" fill="{ink}"/>'
            f'<rect x="2" y="4" width="12" height="7" rx="1.5" fill="{ink}"/><rect x="6" y="11" width="4" height="5" fill="{cord}"/>')
X = 'xmlns="http://www.w3.org/2000/svg"'
files = {
 'mark.svg': f'<svg {X} viewBox="0 0 48 48" role="img" aria-label="Brownout CI">{plug(INK, RUST)}</svg>',
 'mark-on-ink.svg': f'<svg {X} viewBox="0 0 48 48" role="img" aria-label="Brownout CI">{plug(PAPER_INK, RUST_D)}</svg>',
 'mark-mono.svg': f'<svg {X} viewBox="0 0 48 48" role="img" aria-label="Brownout CI">{plug("currentColor", "currentColor")}</svg>',
 'mark-small.svg': f'<svg {X} viewBox="0 0 16 16" role="img" aria-label="Brownout CI">{plug16(INK, RUST)}</svg>',
 'favicon.svg': f'<svg {X} viewBox="0 0 16 16">{plug16(INK, RUST)}</svg>',
 'avatar.svg': f'<svg {X} viewBox="0 0 64 64" role="img" aria-label="Brownout CI"><rect width="64" height="64" fill="{INK}"/><g transform="translate(10 8)">{plug(PAPER_INK, RUST_D)}</g></svg>',
}
WM = 'font-family="Syne, ui-sans-serif, sans-serif" font-weight="700" font-size="30" letter-spacing="-0.6"'
def logo(ink, cord, ci):
    return (f'<svg {X} viewBox="0 0 252 52" role="img" aria-label="Brownout CI"><g transform="translate(2 2)">{plug(ink, cord)}</g>'
            f'<text x="60" y="37" {WM} fill="{ink}">Brownout <tspan fill="{ci}">CI</tspan></text></svg>')
files['logo.svg'] = logo(INK, RUST, RUST)
files['logo-on-ink.svg'] = logo(PAPER_INK, RUST_D, RUST_D)
files['logo-mono.svg'] = logo('currentColor', 'currentColor', 'currentColor')
for k, v in files.items():
    open(os.path.join(B, k), 'w', encoding='utf-8').write(v + '\n')

tokens = {
 "paper": {"light": "oklch(96% 0.009 82)", "hex": "#f5f1eb", "role": "page, the morning report"},
 "plate": {"light": "oklch(99.5% 0.003 82)", "hex": "#fefdfb", "role": "cards"},
 "ink": {"light": "oklch(16% 0.006 60)", "hex": "#0f0d0b", "role": "text, slabs, the night's logs"},
 "muted": {"light": "oklch(46% 0.01 60)", "hex": "#5c5753", "role": "secondary text"},
 "rule": {"light": "oklch(81% 0.012 80)", "hex": "#c5c0b8", "role": "hairlines"},
 "rust": {"light": "oklch(53% 0.15 38)", "hex": "#b14420", "dark": "oklch(68% 0.14 42)", "darkHex": "#df784e", "role": "the one accent: Tirion's fix, the plug's cord"},
}
states = {
 "pass":    {"label": "pass",  "icon": "check", "light": "#21763c", "dark": "#75d78d", "code": "CheckStatus \"pass\"; SonarQube gate passed; brownout/guard success"},
 "review":  {"label": "review", "icon": "diamond", "light": "#875800", "dark": "#e9b452", "code": "CheckStatus \"review\""},
 "block":   {"label": "block", "icon": "cross", "light": "#be2323", "dark": "#ff7f6c", "code": "CheckStatus \"block\"; SonarQube gate failed"},
 "pending": {"label": "pending", "icon": "ring", "light": "#5c5753", "dark": "#a9a49e", "code": "brownout/guard pending, before both keys are in"},
 "regression": {"label": "environment regression", "icon": "sag", "light": "#b14420", "dark": "#df784e", "code": "Diagnoser class environment-regression"},
 "needs-human": {"label": "needs a person", "icon": "hand", "light": "#0f0d0b", "dark": "#eae7e2", "code": "needs-human; also the ready/<label> wait"},
 "drill":   {"label": "drill", "icon": "hatch", "light": "#5c5753", "dark": "#a9a49e", "code": "evidence kind \"drill\"; never added into real counts"},
}
agents = {
 "scout":     {"light": "#1666aa", "dark": "#5b9ddf", "oklch": "oklch(50% 0.13 250)"},
 "canary":    {"light": "#aa7e00", "dark": "#c3972a", "oklch": "oklch(62% 0.13 85)"},
 "diagnoser": {"light": "#7f3e8e", "dark": "#b576c3", "oklch": "oklch(48% 0.14 320)"},
 "migrator":  {"light": "#b14420", "dark": "#df784e", "oklch": "oklch(53% 0.15 38)", "note": "runs Tirion, so it wears the rust"},
 "verifier":  {"light": "#00839b", "dark": "#35afc9", "oklch": "oklch(56% 0.105 215)"},
}
json.dump({"name": "Brownout CI", "theme": "Hallmark Terrazzo", "fonts": {"display": "Syne 700", "body": "Onest 400/500", "data": "JetBrains Mono 500"},
           "colour": tokens, "states": states, "agents": agents,
           "validated": "agents: dataviz validate_palette.js, all checks pass on #f5f1eb (light) and #0f0d0b (dark); state text >= 5:1 on paper and >= 7.8:1 on ink"},
          open(os.path.join(B, 'tokens.json'), 'w', encoding='utf-8'), indent=2, ensure_ascii=False)

concept = open(os.path.join(B, 'concept', 'tokens.css'), encoding='utf-8').read()
extra = "\n/* Brownout brand additions: slab (ink surface), states and agents (validated, see tokens.json) */\n:root {\n  --color-slab: var(--color-ink); --color-slab-ink: oklch(93% 0.008 82); --color-slab-muted: oklch(72% 0.01 70);\n  --color-slab-rule: oklch(30% 0.006 60);\n  --color-pass-on-slab: oklch(80% 0.14 150); --color-fail-on-slab: oklch(74% 0.16 30); --color-rust-on-slab: oklch(74% 0.14 45);\n  --color-pass: var(--color-success); --color-fail: var(--color-error);\n"
extra += ''.join(f"  --state-{k}: {v['light']};\n" for k, v in states.items())
extra += ''.join(f"  --agent-{k}: {v['light']};\n" for k, v in agents.items())
extra += "}\n.on-ink, [data-surface=\"ink\"] {\n"
extra += ''.join(f"  --state-{k}: {v['dark']};\n" for k, v in states.items())
extra += ''.join(f"  --agent-{k}: {v['dark']};\n" for k, v in agents.items())
extra += "}\n"
open(os.path.join(B, 'tokens.css'), 'w', encoding='utf-8').write(concept.rstrip() + '\n' + extra)
print('wrote', len(files) + 3, 'files')
