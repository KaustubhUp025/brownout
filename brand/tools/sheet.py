import os, sys, json, html as H
B = sys.argv[1]
T = json.load(open(os.path.join(B, 'tokens.json'), encoding='utf-8'))
def plug(ink='currentColor', cord='var(--color-accent)'):
    return (f'<rect x="14" y="3" width="6" height="11" fill="{ink}"/><rect x="28" y="3" width="6" height="11" fill="{ink}"/>'
            f'<rect x="8" y="13" width="32" height="19" rx="4" fill="{ink}"/><path d="M16 32H32L28.5 38H19.5Z" fill="{ink}"/>'
            f'<path d="M21 38H27V40C27 43.5 30 45 33 45H44V48H33C27.5 48 24 46 24 41.5C24 46 20.5 48 15 48H4V45H15C18 45 21 43.5 21 40Z" fill="{cord}"/>')
def plug16(ink='currentColor', cord='var(--color-accent)'):
    return (f'<rect x="4" y="0.5" width="2.5" height="4" fill="{ink}"/><rect x="9.5" y="0.5" width="2.5" height="4" fill="{ink}"/>'
            f'<rect x="2" y="4" width="12" height="7" rx="1.5" fill="{ink}"/><rect x="6" y="11" width="4" height="5" fill="{cord}"/>')
def M(s, small=False, label=None):
    a = f'role="img" aria-label="{label}"' if label else 'aria-hidden="true"'
    return f'<svg width="{s}" height="{s}" viewBox="0 0 {16 if small else 48} {16 if small else 48}" {a}>{plug16() if small else plug()}</svg>'
ICON = {
 'check': '<path d="M2.5 8.5L6.2 12L13.5 4.5" fill="none" stroke="currentColor" stroke-width="2.6"/>',
 'cross': '<path d="M3.5 3.5L12.5 12.5M12.5 3.5L3.5 12.5" fill="none" stroke="currentColor" stroke-width="2.6"/>',
 'diamond': '<path d="M8 1.5L14.5 8L8 14.5L1.5 8Z" fill="currentColor"/>',
 'ring': '<circle cx="8" cy="8" r="5" fill="none" stroke="currentColor" stroke-width="2.6"/>',
 'sag': '<path d="M0.5 4.5H4.5L8 11.5L11.5 4.5H15.5" fill="none" stroke="currentColor" stroke-width="2.6"/>',
 'hand': '<circle cx="8" cy="4.3" r="3" fill="currentColor"/><path d="M2 15.5C2 11.5 4.5 9 8 9C11.5 9 14 11.5 14 15.5Z" fill="currentColor"/>',
 'hatch': '<rect x="1.5" y="1.5" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2"/><path d="M1.5 10.5L10.5 1.5M5.5 14.5L14.5 5.5" stroke="currentColor" stroke-width="2"/>',
}
def chip(k, v):
    cls = ' chip--drill' if k == 'drill' else ''
    return f'<li class="chip{cls}" style="--c: var(--state-{k})"><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">{ICON[v["icon"]]}</svg>{v["label"]}</li>'
chips = ''.join(chip(k, v) for k, v in T['states'].items())
rows = ''.join(f'<tr><td><ul class="chips chips--one">{chip(k, v)}</ul></td><td class="code">{H.escape(v["code"])}</td></tr>' for k, v in T['states'].items())
starts = {'scout': 11, 'canary': 14, 'diagnoser': 15, 'migrator': 1, 'verifier': 1}
agents = ''.join(f'<li><span class="sw" style="--c: var(--agent-{k})"></span><span class="ag__name">{k}</span><span class="ag__bar" style="--c: var(--agent-{k}); --w: {starts[k]/15:.3f}"></span><span class="num">{starts[k]}</span></li>' for k in T['agents'])
html = f'''<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="description" content="The Brownout CI brand: the plug mark, lockups, colour, the state language, agent colours and type.">
<title>Brownout CI: brand</title>
<link rel="icon" href="favicon.svg" type="image/svg+xml">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Syne:wght@700&family=Onest:wght@400;500&family=JetBrains+Mono:wght@500&display=swap" rel="stylesheet">
<style>
/* Hallmark · shape: Index-First · genre: modern-minimal · theme: Terrazzo (deal 3/3, seed brownout-overnight-tester-next-c5f7·04b153bc·2026-12-22·r0) · job: reference · draw: brand sheet
 * hero: the mark at size · nav: none · footer: file list · imagery: the marks and chips themselves · signature: the plug at five sizes on paper and ink · terrazzo: off-white
 * axes: light/geometric-sans/warm · posture: restrained · contrast: pass · fold: pass · v2.0.0 */
/* Hallmark · pre-emit critique: P4 H4 E4 S4 R4 V4 · weakest: H, a reference sheet; the mark carries the first screen */
/* answered 58: a brand reference lists every state and file; the words are the specification */
@import url("tokens.css");
@import url("base.css");
.wrap {{ padding-block: var(--space-2xl) var(--section-gap-s); display: flex; flex-direction: column; gap: var(--section-gap-s); }}
h1 {{ font-size: var(--text-display-s); }}
h2 {{ font-size: var(--text-section); max-width: 18ch; }}
.lead {{ color: var(--color-ink-2); font-size: var(--text-lg); max-width: 56ch; margin-top: var(--space-md); }}
.sec {{ display: grid; grid-template-columns: minmax(0, 4fr) minmax(0, 8fr); gap: var(--gap-columns); border-top: var(--rule-bar) solid var(--color-ink); padding-top: var(--space-lg); }}
.sec__head p {{ color: var(--color-ink-2); margin-top: var(--space-sm); max-width: 40ch; }}
.card {{ background: var(--color-plate); border: var(--rule-bar) solid var(--color-ink); box-shadow: var(--shadow-card); }}
.slab {{ background: var(--color-slab); color: var(--color-slab-ink); --color-accent: var(--color-rust-on-slab); }}
.marks {{ display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }}
.marks > div {{ display: flex; align-items: flex-end; justify-content: center; gap: var(--space-xl); padding: var(--space-xl) var(--space-lg); }}
.marks > div:first-child {{ color: var(--color-ink); }}
.lockups {{ display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--space-md); }}
.lockups > div {{ padding: var(--space-lg); display: flex; flex-direction: column; gap: var(--space-sm); }}
.lk {{ display: flex; align-items: center; gap: var(--space-sm); }}
.lk__name {{ font-family: var(--font-display); font-weight: 700; font-size: var(--text-xl); letter-spacing: var(--tracking-display); }}
.lk__name span {{ color: var(--color-accent); }}
.mono {{ --color-accent: var(--color-ink); }}
.lockups p, .note {{ font-size: var(--text-sm); color: var(--color-muted); }}
.slab .note, .slab p {{ color: var(--color-slab-muted); }}
.rules {{ display: flex; flex-direction: column; gap: var(--space-xs); margin-top: var(--space-md); padding-left: var(--space-lg); color: var(--color-ink-2); }}
.chips {{ list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: var(--space-xs); }}
.chip {{ display: inline-flex; align-items: center; gap: var(--space-xs); padding: var(--space-2xs) var(--space-sm) var(--space-2xs) var(--space-xs); border: var(--rule-hair) solid var(--color-rule); background: var(--color-plate); font-size: var(--text-sm); font-weight: 500; color: var(--color-ink); }}
.chip svg {{ color: var(--c); flex: none; }}
.chip--drill {{ background: repeating-linear-gradient(135deg, var(--color-plate) 0 6px, var(--color-paper-2) 6px 8px); }}
.slab .chip {{ background: var(--color-ink-2); border-color: var(--color-slab-rule); color: var(--color-slab-ink); }}
.slab .chip--drill {{ background: repeating-linear-gradient(135deg, var(--color-ink-2) 0 6px, var(--color-slab-rule) 6px 8px); }}
.states {{ display: flex; flex-direction: column; gap: var(--space-md); }}
.states .slab {{ padding: var(--space-lg); }}
table {{ width: 100%; border-collapse: collapse; font-size: var(--text-sm); }}
td {{ padding: var(--space-xs) var(--space-sm) var(--space-xs) 0; border-bottom: var(--rule-hair) solid var(--color-rule); vertical-align: middle; }}
.code {{ font-family: var(--font-outlier); font-size: var(--text-xs); color: var(--color-ink-2); }}
.agents {{ list-style: none; margin: 0; padding: var(--space-lg); display: flex; flex-direction: column; gap: var(--space-sm); }}
.agents li {{ display: grid; grid-template-columns: 14px 7rem minmax(0, 1fr) 2.5rem; align-items: center; gap: var(--space-sm); }}
.sw {{ width: 14px; height: 14px; background: var(--c); }}
.ag__name {{ font-weight: 500; }}
.ag__bar {{ height: 10px; background: var(--c); transform-origin: left; transform: scaleX(var(--w)); border-radius: 0 4px 4px 0; }}
.num {{ font-family: var(--font-outlier); text-align: right; }}
.colours {{ display: grid; grid-template-columns: 2fr 3fr 1fr; border: var(--rule-bar) solid var(--color-ink); }}
.colours > div {{ padding: var(--space-md); min-height: 9rem; display: flex; flex-direction: column; justify-content: flex-end; gap: var(--space-2xs); font-size: var(--text-sm); }}
.c-paper {{ background: var(--color-paper); }}
.c-ink {{ background: var(--color-ink); color: var(--color-slab-ink); }}
.c-rust {{ background: var(--color-accent); color: var(--color-plate); }}
.type {{ display: flex; flex-direction: column; gap: var(--space-md); }}
.type > div {{ border-bottom: var(--rule-hair) solid var(--color-rule); padding-bottom: var(--space-md); }}
.t-d {{ font-family: var(--font-display); font-weight: 700; font-size: var(--text-display-s); line-height: 1; letter-spacing: var(--tracking-display); }}
.t-b {{ font-size: var(--text-lg); }}
.t-m {{ font-family: var(--font-outlier); }}
.social img {{ width: 100%; height: auto; display: block; }}
.files {{ font-family: var(--font-outlier); font-size: var(--text-sm); columns: 2; }}
a {{ color: inherit; text-underline-offset: 0.2em; }}
a:hover {{ text-decoration-color: var(--color-accent); }}
a:active {{ color: var(--color-accent); }}
a:focus-visible {{ outline: 2px solid var(--color-accent); outline-offset: 2px; }}
@media (max-width: 60rem) {{ .sec {{ grid-template-columns: minmax(0, 1fr); }} .lockups {{ grid-template-columns: minmax(0, 1fr); }} }}
@media (max-width: 40rem) {{ .marks, .colours {{ grid-template-columns: minmax(0, 1fr); }} .files {{ columns: 1; }} }}
</style>
</head>
<body>
<main class="container wrap">
  <header>
    <h1>Brownout CI brand</h1>
    <p class="lead">One plug, one rust accent, and states that never rely on colour.</p>
  </header>

  <section class="sec" aria-labelledby="h-mark">
    <div class="sec__head"><h2 id="h-mark">The plug</h2><p>Two prongs are the two keys. The rust cord sags once. Below 24 pixels use the small drawing.</p></div>
    <div class="card marks">
      <div>{M(160, label="Brownout CI mark")}{M(48)}{M(24, True)}{M(16, True)}</div>
      <div class="slab">{M(160)}{M(48)}{M(24, True)}{M(16, True)}</div>
    </div>
  </section>

  <section class="sec" aria-labelledby="h-lock">
    <div class="sec__head"><h2 id="h-lock">Lockups</h2><p>The wordmark is Syne 700 with CI in rust. Keep one prong’s width clear on every side.</p></div>
    <div class="lockups">
      <div class="card"><div class="lk" role="img" aria-label="Brownout CI">{M(44)}<span class="lk__name">Brownout <span>CI</span></span></div><p>logo.svg and logo.png</p></div>
      <div class="card slab"><div class="lk" role="img" aria-label="Brownout CI">{M(44)}<span class="lk__name">Brownout <span>CI</span></span></div><p>logo-on-ink.svg and logo-on-ink.png</p></div>
      <div class="card mono"><div class="lk" role="img" aria-label="Brownout CI">{M(44)}<span class="lk__name">Brownout <span>CI</span></span></div><p>logo-mono.svg, for one-colour print</p></div>
    </div>
  </section>

  <section class="sec" aria-labelledby="h-col">
    <div class="sec__head"><h2 id="h-col">Colour</h2><p>Paper is the report, ink is the night, rust is the fix. Rust appears once per screen.</p></div>
    <div>
      <div class="colours">
        <div class="c-paper"><strong>Paper</strong><span class="code">#f5f1eb</span></div>
        <div class="c-ink"><strong>Ink</strong><span class="code" style="color: var(--color-slab-muted)">#0f0d0b</span></div>
        <div class="c-rust"><strong>Rust</strong><span class="code" style="color: inherit">#b14420</span></div>
      </div>
      <ul class="rules">
        <li>Sponsor names are text in ink, never their logos inside ours.</li>
        <li>Never a gradient, a glow or a second accent.</li>
      </ul>
    </div>
  </section>

  <section class="sec" aria-labelledby="h-state">
    <div class="sec__head"><h2 id="h-state">States</h2><p>Every state is an icon and a word. The words match the code, so the site and the report say the same thing.</p></div>
    <div class="states">
      <ul class="chips">{chips}</ul>
      <div class="card slab"><ul class="chips on-ink">{chips}</ul></div>
      <table><tbody>{rows}</tbody></table>
      <p class="note">A drill is hatched and labelled, and its counts never join real ones. A sample screen carries a SAMPLE watermark.</p>
    </div>
  </section>

  <section class="sec" aria-labelledby="h-agent">
    <div class="sec__head"><h2 id="h-agent">The crew</h2><p>One colour per Omega workflow, for ledger rails and timelines. Names always sit beside the colour.</p></div>
    <div>
      <ul class="card agents">{agents}</ul>
      <p class="note" style="margin-top: var(--space-sm)">Bars are workflow starts in the committed Omega ledgers. Checked for colour-blind separation on paper and on ink.</p>
    </div>
  </section>

  <section class="sec" aria-labelledby="h-type">
    <div class="sec__head"><h2 id="h-type">Type</h2></div>
    <div class="type">
      <div class="t-d">Syne 700, heads</div>
      <div class="t-b">Onest 400 and 500 for reading and labels</div>
      <div class="t-m">JetBrains Mono for SHAs, checks and spend: 9b75440, $0.0079</div>
    </div>
  </section>

  <section class="sec" aria-labelledby="h-social">
    <div class="sec__head"><h2 id="h-social">Social card</h2><p>1280 by 640, for the GitHub repository and the post.</p></div>
    <div class="card social"><img src="social-preview.png" alt="Brownout CI social card: Two keys before any fix lands." width="1280" height="640"></div>
  </section>

  <footer class="sec">
    <div class="sec__head"><h2>Files</h2></div>
    <ul class="files">
      <li><a href="mark.svg">mark.svg</a></li><li><a href="mark-on-ink.svg">mark-on-ink.svg</a></li><li><a href="mark-mono.svg">mark-mono.svg</a></li><li><a href="mark-small.svg">mark-small.svg</a></li>
      <li><a href="favicon.svg">favicon.svg</a></li><li><a href="avatar.svg">avatar.svg</a></li><li><a href="logo.svg">logo.svg</a></li><li><a href="logo-on-ink.svg">logo-on-ink.svg</a></li>
      <li><a href="logo-mono.svg">logo-mono.svg</a></li><li><a href="logo.png">logo.png</a></li><li><a href="logo-on-ink.png">logo-on-ink.png</a></li><li><a href="avatar.png">avatar.png</a></li><li><a href="social-preview.png">social-preview.png</a></li><li><a href="tokens.css">tokens.css</a></li><li><a href="tokens.json">tokens.json</a></li>
    </ul>
  </footer>
</main>
</body>
</html>
'''
open(os.path.join(B, 'index.html'), 'w', encoding='utf-8').write(html)

social = f'''<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="description" content="The 1280 by 640 social card for Brownout CI."><title>Brownout CI social card</title>
<link href="https://fonts.googleapis.com/css2?family=Syne:wght@700&family=Onest:wght@400;500&family=JetBrains+Mono:wght@500&display=swap" rel="stylesheet">
<style>
/* Hallmark · shape: poster · genre: modern-minimal · theme: Terrazzo · job: share · v2.0.0 */
/* Hallmark · pre-emit critique: P4 H4 E4 S4 R4 V4 · weakest: none, a fixed 1280x640 card */
@import url("tokens.css");
@import url("base.css");
html, body {{ margin: 0; width: 1280px; height: 640px; }}
.card {{ box-sizing: border-box; width: 1280px; height: 640px; padding: 72px 80px; display: grid; grid-template-columns: 1fr 360px; gap: 48px; background: var(--color-paper); border-bottom: 28px solid var(--color-ink); }}
.l {{ display: flex; flex-direction: column; justify-content: space-between; }}
.brand {{ display: flex; align-items: center; gap: var(--space-md); font-family: var(--font-display); font-weight: 700; font-size: 40px; letter-spacing: var(--tracking-display); }}
.brand span {{ color: var(--color-accent); }}
h1 {{ font-family: var(--font-display); font-weight: 700; font-size: 84px; line-height: 0.98; letter-spacing: var(--tracking-display); margin: 0; max-width: 11ch; }}
p {{ margin: 0; font-size: 25px; color: var(--color-ink-2); max-width: 34ch; line-height: 1.4; }}
.r {{ display: flex; align-items: center; justify-content: center; background: var(--color-ink); color: var(--color-slab-ink); --color-accent: var(--color-rust-on-slab); }}
.url {{ font-family: var(--font-outlier); font-size: 20px; color: var(--color-muted); }}
</style></head>
<body><div class="card">
  <div class="l">
    <div class="brand">{M(56)}Brownout <span>CI</span></div>
    <h1>Two keys before any fix lands.</h1>
    <p>Omega runs the night, Tirion writes the fix, and SonarQube and the Merge Guard must both pass.</p>
    <div class="url">github.com/KaustubhUp025/brownout</div>
  </div>
  <div class="r">{M(240)}</div>
</div></body></html>
'''
open(os.path.join(B, 'social-preview.html'), 'w', encoding='utf-8').write(social)
print('ok')

lk = lambda bg, ink, cord: f'''<!DOCTYPE html><html><head><meta charset="utf-8"><link href="https://fonts.googleapis.com/css2?family=Syne:wght@700&display=swap" rel="stylesheet"><style>html,body{{margin:0;background:{bg}}} .l{{display:inline-flex;align-items:center;gap:24px;padding:24px 32px;font-family:Syne;font-weight:700;font-size:64px;letter-spacing:-0.02em;color:{ink}}} .l span{{color:{cord}}}</style></head><body><div class="l"><svg width="104" height="104" viewBox="0 0 48 48">{plug(ink, cord)}</svg>Brownout <span>CI</span></div></body></html>'''
open(os.path.join(B, 'png-logo.html'), 'w', encoding='utf-8').write(lk('transparent', '#0f0d0b', '#b14420'))
open(os.path.join(B, 'png-logo-ink.html'), 'w', encoding='utf-8').write(lk('#0f0d0b', '#eae7e2', '#df784e'))
