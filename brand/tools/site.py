import json, os, sys, html as H, subprocess as SP
def _git(*a): return SP.run(['git',*a],capture_output=True,text=True,check=True).stdout
NPROMPTS = len([l for l in _git('ls-tree','--name-only','origin/main','prompts/').splitlines() if l.strip()])
NTIRION = sum('(built by Tirion)' in l for l in _git('log','origin/main','--format=%s').splitlines())
CONCEPT, NIGHT, OUT = sys.argv[1], sys.argv[2], sys.argv[3]
R = 'https://github.com/KaustubhUp025'
RUNS = f'{R}/brownout/blob/main/runs/2026-12-22'
LEDGER = f'{RUNS}/night-20261222T142613Z-4597.jsonl'
def j(f): return json.load(open(os.path.join(NIGHT, f), encoding='utf-8'))
L = [json.loads(l) for l in open(os.path.join(NIGHT, 'night-20261222T142613Z-4597.jsonl'), encoding='utf-8') if l.strip()]
gq, gm = j('guard-KaustubhUp025-quote-selection-1ea6944.json'), j('guard-KaustubhUp025-motion-render-d64433b.json')
cnt = lambda e: sum(x['event'] == e for x in L)
CP, HO, WF, NL = cnt('workflow.checkpointed'), cnt('omega.handoff'), cnt('workflow.started'), len(L)
def checks(g):
    return ''.join(f'<li style="--i:{i}"><span class="code">{c["id"]}</span><span class="{"ok" if c["status"]=="pass" else "no"}">{c["status"]}</span></li>' for i, c in enumerate(g['checks']))
nblock = sum(c['status'] != 'pass' for c in gm['checks'])
def line(i):  # 1-based ledger line
    x = L[i-1]; return x
def ll(n, text):
    return f'<li><span class="ln">{n}</span><span>{text}</span></li>'
def ts(n): return L[n-1]['ts'][11:19]
# find ledger lines
def find(pred):
    return [i+1 for i, x in enumerate(L) if pred(x)]
qs = lambda x: 'quote-selection' in json.dumps(x)
ho = {(x['data']['from'], x['data']['to']): i+1 for i, x in enumerate(L) if x['event'] == 'omega.handoff' and qs(x)}
lost = find(lambda x: x['event'] == 'stage.failed' and qs(x))[0]
res = find(lambda x: x['event'] == 'resumed' and x['ts'] > L[lost-1]['ts'])[0]
tir = find(lambda x: x['event'] == 'failed' and x['step'] == 'run_tirion')[0]
arm = find(lambda x: x['event'] == 'armed')[0]
mrg = find(lambda x: x['event'] == 'merged')[0]
nres = find(lambda x: x['event'] == 'night.resumed')[0]
head = open(CONCEPT, encoding='utf-8').read().split('</style>')[0]
head = head.replace('<meta name="description" content="Brownout CI runs your unchanged main on the next GitHub runner image overnight; Tirion writes the fix, and SonarQube Cloud plus a 14-check Guard must both pass.">',
  '<meta name="description" content="ubuntu-latest moved to 26.04 under unchanged code. Brownout CI finds what broke overnight, Tirion writes the fix, and SonarQube Cloud plus a 14-check Merge Guard must both pass.">')
head = head.replace('<title>Brownout CI: test your CI against the next runner image</title>', '<title>Brownout CI: your code did not change, the runner did</title>')
head = head.replace('job: try · draw: 5b9735', 'job: try · draw: 5b9735 (site build of the approved concept)')
head = head.replace('signature: the two-key interlock replaying PR #5 then PR #8', 'signature: the two-key interlock replaying the night’s merged fix then its blocked fix')
css = '''
/* site additions */
.night { border-top: var(--rule-bar) solid var(--color-ink); }
.night__row { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); }
.night__row li { padding: var(--space-lg) var(--space-md) var(--space-lg) 0; display: flex; flex-direction: column; gap: var(--space-2xs); border-right: var(--rule-hair) solid var(--color-rule); padding-left: var(--space-md); }
.night__row li:first-child { padding-left: 0; } .night__row li:last-child { border-right: 0; }
.night__n { font-family: var(--font-outlier); font-weight: 500; font-size: clamp(1.75rem, 2.5vw, 2.25rem); line-height: 1; }
.night__n.rust { color: var(--color-accent); }
.night__t { font-size: var(--text-sm); color: var(--color-ink-2); }
.night__src { display: flex; justify-content: space-between; gap: var(--space-md); flex-wrap: wrap; padding-bottom: var(--space-md); font-size: var(--text-xs); color: var(--color-muted); }
.tl { width: 100%; height: auto; display: block; color: var(--color-ink); }
.tl text { font-family: var(--font-body); font-size: 13px; fill: var(--color-ink-2); }
.tl .t-strong { fill: var(--color-ink); font-weight: 500; }
.tl .hit { fill: transparent; cursor: default; }
.tl g.ev:hover .mk, .tl g.ev:focus-visible .mk { stroke: var(--color-ink); stroke-width: 2; }
.tl g.ev:focus-visible { outline: none; }
.chain { list-style: none; margin: 0 0 var(--space-xl); padding: 0; display: flex; flex-wrap: wrap; gap: var(--space-xs); align-items: center; }
.chain li { display: inline-flex; align-items: center; gap: var(--space-xs); font-size: var(--text-sm); font-weight: 500; padding: var(--space-2xs) var(--space-sm) var(--space-2xs) var(--space-xs); border: var(--rule-hair) solid var(--color-rule); background: var(--color-plate); }
.chain .sw { width: 12px; height: 12px; background: var(--c); }
.chain .to { border: 0; background: none; color: var(--color-muted); padding: 0; }
.cmd { background: var(--color-slab); color: var(--color-slab-ink); padding: var(--space-lg); font-family: var(--font-outlier); font-size: var(--text-sm); line-height: 1.9; overflow-x: auto; }
.cmd .s { color: var(--color-slab-muted); }
.limits { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0 var(--gap-columns); }
.limits li { padding: var(--space-md) 0; border-top: var(--rule-hair) solid var(--color-rule); display: flex; flex-direction: column; gap: var(--space-2xs); }
.limits b { font-weight: 500; }
.limits span { color: var(--color-ink-2); font-size: var(--text-sm); }
.figs .tally__fig { font-family: var(--font-outlier); font-weight: 500; }
.note { font-size: var(--text-sm); color: var(--color-ink-2); margin-top: var(--space-sm); }
@media (max-width: 60rem) { .night__row { grid-template-columns: repeat(3, minmax(0, 1fr)); } .night__row li:nth-child(3n+1) { padding-left: 0; } .limits { grid-template-columns: minmax(0, 1fr); } }
@media (max-width: 40rem) { .night__row { grid-template-columns: repeat(2, minmax(0, 1fr)); } .night__row li { padding-left: 0; border-right: 0; } }
'''
PLUG = '<svg width="44" height="44" viewBox="0 0 48 48" fill="none" aria-hidden="true"><rect x="14" y="3" width="6" height="11" fill="currentColor"/><rect x="28" y="3" width="6" height="11" fill="currentColor"/><rect x="8" y="13" width="32" height="19" rx="4" fill="currentColor"/><path d="M16 32H32L28.5 38H19.5Z" fill="currentColor"/><path d="M21 38H27V40C27 43.5 30 45 33 45H44V48H33C27.5 48 24 46 24 41.5C24 46 20.5 48 15 48H4V45H15C18 45 21 43.5 21 40Z" fill="var(--color-accent)"/></svg>'

# timeline (UTC 14:26:13 -> 21:26:13)
import datetime as D
t0 = D.datetime.fromisoformat(L[0]['ts'].replace('Z', '+00:00'))
def x(tsv):
    t = D.datetime.fromisoformat(tsv.replace('Z', '+00:00')); return 40 + (t - t0).total_seconds() / 25200 * 1120
cyc = [i+1 for i, e in enumerate(L) if e['event'] == 'cycle.started']
s8, s9 = L[cyc[7]-1]['ts'], L[cyc[8]-1]['ts']
ticks = ''.join(f'<line x1="{x(L[c-1]["ts"]):.1f}" y1="112" x2="{x(L[c-1]["ts"]):.1f}" y2="124" stroke="currentColor" stroke-width="2"/>' for c in cyc)
hours = ''.join(f'<text x="{40 + h/7*1120:.1f}" y="146" text-anchor="middle">{(14+h)%24:02d}:26</text>' for h in range(8))
def ev(tsv, label, y, color, tip, anchor='middle', ln=None):
    xx = x(tsv)
    return (f'<g class="ev" tabindex="0" aria-label="{H.escape(tip)}"><title>{H.escape(tip)}</title>'
            f'<line x1="{xx:.1f}" y1="{y+8}" x2="{xx:.1f}" y2="112" stroke="{color}" stroke-width="2"/>'
            f'<rect class="mk" x="{xx-7:.1f}" y="{y-7}" width="14" height="14" fill="{color}"/>'
            f'<text class="t-strong" x="{xx + (12 if anchor=="start" else -12 if anchor=="end" else 0):.1f}" y="{y-14}" text-anchor="{anchor}">{label}</text>'
            f'<rect class="hit" x="{xx-16:.1f}" y="{y-30}" width="32" height="{142-y}"/></g>')
tl = f'''<svg class="tl" viewBox="0 0 1200 160" role="img" aria-labelledby="tl-t">
  <title id="tl-t">The night of 22 December, 14:26 to 21:26 UTC: 12 cycles; a lost connection at 14:29; the fix merged into ready at 15:05; kill and resume at 15:11; the laptop slept between cycles 8 and 9; finished at 21:26.</title>
  <rect x="{x(s8):.1f}" y="40" width="{x(s9)-x(s8):.1f}" height="72" fill="var(--color-paper-2)"/>
  <text x="{(x(s8)+x(s9))/2:.1f}" y="62" text-anchor="middle">laptop slept 43.5 min</text>
  <text x="{(x(s8)+x(s9))/2:.1f}" y="80" text-anchor="middle">the run went on by itself</text>
  <line x1="40" y1="118" x2="1160" y2="118" stroke="currentColor" stroke-width="2"/>
  {ticks}{hours}
  {ev(L[lost-1]['ts'], 'lost connection', 30, 'var(--state-block)', f'14:29 UTC, ledger line {lost}: GitHub calls failed, cycle 1 failed; the canary resumed from its checkpoint in cycle 2', 'start')}
  {ev(L[mrg-1]['data']['mergedAt'], 'fix merged into ready', 68, 'var(--state-pass)', '15:05:40 UTC: GitHub merged quote-selection PR #3 into ready/ubuntu-26.04 after both keys passed', 'start')}
  {ev(L[nres-1]['ts'], 'kill -9, resume', 98, 'var(--color-accent)', f'15:11:14 last event, 15:11:17 night.resumed (ledger line {nres})', 'start')}
  {ev(L[-1]['ts'], 'finished, 12 cycles', 30, 'var(--color-ink)', '21:26 UTC: night.finished, 12 cycles', 'end')}
</svg>'''

body = f'''</style>
</head>
<body>
<header class="mast">
  <div class="container">
    <a class="brand" href="#top" aria-label="Brownout CI, home">{PLUG}<span class="brand__name">Brownout <span>CI</span></span></a>
    <nav aria-label="Main">
      <a href="#night">The night</a>
      <a href="#fixes">Two fixes</a>
      <a href="#limits">Limits</a>
      <a href="#replay">Try it</a>
      <a href="{R}/brownout">GitHub</a>
    </nav>
  </div>
</header>

<main id="top">
<section class="hero">
  <div class="container">
    <div class="hero__text">
      <h1>Your code didn’t change. The runner did.</h1>
      <p class="lead">Brownout finds it overnight. Tirion fixes it. Two keys decide.</p>
      <div class="actions">
        <a class="btn btn--primary" href="#replay">Run the kill test</a>
        <a class="btn btn--secondary" href="#night">See the night</a>
      </div>
      <p class="credit"><code>ubuntu-latest</code> is already 26.04. The crew runs on <b>Omega</b> by Future AGI, <b>Tirion</b> writes the fix, and <b>SonarQube Cloud</b> and our Merge Guard must both pass.</p>
    </div>
    <div class="card lock" id="interlock" aria-label="Two-key interlock, the night’s two fixes; hover to pause">
      <div class="lock__pane lock__pane--a">
        <div class="lock__head"><h2 class="lock__title">quote-selection, Tirion’s fix</h2><a class="src" href="{R}/quote-selection/pull/3">PR #3</a></div>
        <div class="key key--row"><span class="key__name">Key one</span><span class="key__who">SonarQube Cloud</span><span class="ok">Quality Gate passed</span></div>
        <div class="key">
          <div class="key__line"><span class="key__name">Key two</span><span class="key__who">Merge Guard, 14 checks</span></div>
          <ol class="checks">{checks(gq)}</ol>
        </div>
        <div class="verdict verdict--open"><span>Both keys passed. GitHub merged it into <code>ready/ubuntu-26.04</code>, never <code>main</code>.</span><a class="src" style="color: inherit" href="{RUNS}/guard-KaustubhUp025-quote-selection-1ea6944.json">guard file</a></div>
      </div>
      <div class="lock__pane lock__pane--b">
        <div class="lock__head"><h2 class="lock__title">motion-render, a fix from an earlier night</h2><a class="src" href="{R}/motion-render/pull/3">PR #3</a></div>
        <div class="key key--row"><span class="key__name">Key one</span><span class="key__who">SonarQube Cloud</span><span class="ok">Quality Gate passed</span></div>
        <div class="key">
          <div class="key__line"><span class="key__name">Key two</span><span class="key__who">Merge Guard, 14 checks</span></div>
          <ol class="checks">{checks(gm)}</ol>
        </div>
        <div class="verdict verdict--block"><span>SonarQube said yes. The Guard blocked {nblock} of 14.</span><a class="src" style="color: inherit" href="{RUNS}/guard-KaustubhUp025-motion-render-d64433b.json">guard file</a></div>
      </div>
    </div>
  </div>
</section>

<section class="night" aria-labelledby="night-h">
  <div class="container">
    <h2 id="night-h" class="visually-hidden">The comparisons of 21 and 22 December, and the night of 22 December</h2>
    <ol class="night__row">
      <li><span class="night__n num">8</span><span class="night__t">forks compared on both images, 21 and 22 Dec</span></li>
      <li><span class="night__n num">5</span><span class="night__t">broke only on 26.04, 8 jobs in all</span></li>
      <li><span class="night__n num rust">1</span><span class="night__t">fix merged into a ready branch in the night of 22 Dec</span></li>
      <li><span class="night__n num">1</span><span class="night__t">fix blocked by the Guard; it came from an earlier run</span></li>
      <li><span class="night__n num">3</span><span class="night__t">repos left to a person</span></li>
      <li><span class="night__n num">6 h 11</span><span class="night__t">alive of 7 h planned, through a kill</span></li>
    </ol>
    <div class="night__src"><span>The side-by-side runs are from 21 Dec (12:53 to 13:03 UTC) and 22 Dec (06:41 to 06:50 UTC); the night of 22 Dec (20261222T142613Z-4597) reused them. Recorded spend in the night $0.007803, plus one model call without a recorded cost.</span><a class="src" href="{LEDGER}">night ledger, {NL:,} lines</a></div>
  </div>
</section>

<section class="sec" id="runners">
  <div class="container">
    <div class="sec__head sec__head--stack">
      <h2>Omega’s canary: same commit, two images.</h2>
      <p>The canary runs your unchanged main on 24.04 and 26.04 side by side. Only the image changes.</p>
    </div>
    <div class="split">
      <div class="slab run" aria-label="quote-selection build (24.x) on ubuntu-24.04">
        <div class="slab__top"><span>ubuntu-24.04, build (24.x)</span><span class="p">success, 68s</span></div>
        <ol>
          <li style="--i:0"><span>Set up job</span><span class="p">ok</span></li>
          <li style="--i:1"><span>Use Node.js 24.x</span><span class="p">ok</span></li>
          <li style="--i:2"><span>npm ci</span><span class="p">ok</span></li>
          <li style="--i:3"><span>npm build</span><span class="p">ok</span></li>
          <li style="--i:4"><span>Run npx playwright install chromium</span><span class="p">ok</span></li>
          <li style="--i:5"><span>npm test</span><span class="p">ok</span></li>
        </ol>
      </div>
      <div class="slab run" aria-label="quote-selection build (24.x) on ubuntu-26.04">
        <div class="slab__top"><span>ubuntu-26.04, build (24.x)</span><span class="f">failure, 53s</span></div>
        <ol>
          <li style="--i:0"><span>Set up job</span><span class="p">ok</span></li>
          <li style="--i:1"><span>Use Node.js 24.x</span><span class="p">ok</span></li>
          <li style="--i:2"><span>npm ci</span><span class="p">ok</span></li>
          <li style="--i:3"><span>npm build</span><span class="p">ok</span></li>
          <li style="--i:4"><span>Run npx playwright install chromium</span><span class="f">failed</span></li>
          <li style="--i:5"><span class="s">npm test</span><span class="s">skipped</span></li>
        </ol>
        <p class="err">ERROR: Playwright does not support chromium on ubuntu26.04-x64</p>
      </div>
    </div>
    <div class="figcap"><span>quote-selection fork, base 2779532. This job ran on 21 December at 12:53 UTC; the night reused the result. The diagnoser matched it to the signature <span class="code">playwright-unsupported-os</span>.</span><a class="src" href="{RUNS}/diagnosis-KaustubhUp025-quote-selection-2779532.json">diagnosis file</a></div>
    <figure class="card fit" style="margin: var(--space-xl) 0 0">
      <img src="shots/qs-canary-job.png" width="1242" height="690" loading="lazy" alt="GitHub Actions: canary ubuntu-26.04 at 2779532, build (24.x) failed in 53 s at Run npx playwright install chromium; npm test skipped.">
    </figure>
    <div class="figcap"><span>The same job on GitHub Actions.</span><a class="src" href="{R}/quote-selection/actions/runs/50804934638/job/156788164854">Actions job</a></div>
  </div>
</section>

<section class="sec" id="night">
  <div class="container">
    <div class="sec__head">
      <h2>Omega ran the whole night.</h2>
      <p>Five Omega workflows hand the work along and checkpoint every step, so a lost connection or a kill resumes instead of starting over.</p>
    </div>
    <figure class="card" style="margin: 0 0 var(--space-xl); padding: var(--space-lg)">
      {tl}
      <figcaption class="figcap"><span>Each tick is a cycle start. Hover or focus a marker for its ledger line.</span><a class="src" href="{LEDGER}">night ledger</a></figcaption>
    </figure>
    <ol class="chain" aria-label="Omega handoffs for quote-selection">
      <li><span class="sw" style="--c: var(--agent-scout)"></span>scout</li><li class="to" aria-hidden="true">to</li>
      <li><span class="sw" style="--c: var(--agent-canary)"></span>canary</li><li class="to" aria-hidden="true">to</li>
      <li><span class="sw" style="--c: var(--agent-diagnoser)"></span>diagnoser</li><li class="to" aria-hidden="true">to</li>
      <li><span class="sw" style="--c: var(--agent-migrator)"></span>migrator, Tirion</li><li class="to" aria-hidden="true">to</li>
      <li><span class="sw" style="--c: var(--agent-verifier)"></span>verifier</li><li class="to" aria-hidden="true">to</li>
      <li>Merge Guard</li>
    </ol>
    <div class="split split--wide">
      <div class="slab ledger" aria-label="quote-selection through the night, from the ledger">
        <div class="slab__top"><span>quote-selection, night ledger</span><span>UTC</span></div>
        <ol>
          {ll(ho[("scout","canary")], f'{ts(ho[("scout","canary")])} omega.handoff <span class="r">scout to canary</span>')}
          {ll(lost, f'{ts(lost)} canary <span class="f">failed: lost connection</span>')}
          {ll(res, f'{ts(res)} workflow <span class="p">resumed at superstep {L[res-1]["data"]["superstep"]}</span>')}
          {ll(ho[("canary","diagnose")], f'{ts(ho[("canary","diagnose")])} omega.handoff <span class="r">canary to diagnose</span>')}
          {ll(ho[("diagnose","migrate")], f'{ts(ho[("diagnose","migrate")])} omega.handoff <span class="r">diagnose to migrate</span>')}
          {ll(tir, f'{ts(tir)} Tirion attempt 1 <span class="f">stopped by the sandbox rule</span>')}
          {ll(ho[("migrate","verify")], f'{ts(ho[("migrate","verify")])} omega.handoff <span class="r">migrate to verify</span>')}
          {ll(ho[("verify","guard")], f'{ts(ho[("verify","guard")])} omega.handoff <span class="r">verify to guard</span>')}
          {ll(arm, f'{ts(arm)} guard.armed <span class="p">PR #3, both keys</span>')}
          {ll(mrg, f'{ts(mrg)} provenance <span class="p">merged d495775 into ready</span>')}
        </ol>
      </div>
      <div class="tally">
        <div><span class="tally__fig num">{CP}</span><p>checkpoints in one night</p></div>
        <div><span class="tally__fig tally__fig--s num">{HO}</span><p>handoffs between Omega workflows, across {WF} workflow runs</p></div>
        <a class="src" href="{R}/brownout/tree/main/src/crew">the five workflows in src/crew</a>
      </div>
    </div>
  </div>
</section>

<section class="sec" id="fixes">
  <div class="container">
    <div class="sec__head">
      <h2>Two fixes, two answers.</h2>
      <p>SonarQube passed both. Only one also passed the Guard, because only one made the failing job green on both images.</p>
    </div>
    <div class="split">
      <div>
        <div class="slab diff" aria-label="quote-selection fix by Tirion">
          <div class="slab__top"><span>quote-selection PR #3, commit 1ea6944</span><span class="p">merged into ready</span></div>
          <ol>
            <li style="--i:0"><span class="del">-    "playwright": "^1.60.0",</span></li>
            <li style="--i:1"><span class="add">+    "playwright": "^1.66.1",</span></li>
            <li style="--i:2"><span class="s">package-lock.json regenerated, 2 files</span></li>
            <li style="--i:3"><span>.github/ files touched  <span class="p">0</span></span></li>
            <li style="--i:4"><span>Tirion, 2 attempts, fix in sess_37ac7b8203aebbbf</span></li>
            <li style="--i:5"><span>cost, both attempts  $0.007803</span></li>
            <li style="--i:6"><span>Guard  <span class="p">14 of 14 pass</span></span></li>
          </ol>
        </div>
        <figure class="card" style="margin: var(--space-lg) 0 0"><img src="shots/qs-pr3-gate-merged.png" width="823" height="533" loading="lazy" alt="quote-selection PR #3: SonarQube Cloud Quality Gate passed, then merged commit d495775 into ready/ubuntu-26.04, 2 checks passed."></figure>
        <div class="figcap"><span>Key one, then GitHub’s merge into ready.</span><a class="src" href="{RUNS}/migration-KaustubhUp025-quote-selection-2779532.json">migration file</a></div>
      </div>
      <div>
        <div class="tablebox">
          <table class="spec">
            <thead><tr><th scope="col">motion-render: the Guard blocked on</th><th scope="col">Why</th></tr></thead>
            <tbody>
              {''.join(f'<tr class="blk"><td class="code">{c["id"]}</td><td>{H.escape(c.get("detail",""))}</td></tr>' for c in gm["checks"] if c["status"] != "pass")}
            </tbody>
          </table>
        </div>
        <p class="note">This fix was reused from an earlier, paused night. A second <span class="code">package.json</span> still pins the old Playwright, and one test now fails on both images. Brownout reads only the root manifest, so the Guard was right to stop it.</p>
        <figure class="card" style="margin: var(--space-lg) 0 0"><img src="shots/mr-pr3-body.png" width="884" height="661" loading="lazy" alt="motion-render PR #3, draft: Brownout forward fix for Playwright, diagnosis evidence, Tirion session and cost $0.0066; the commit d64433b has a failing check."></figure>
        <div class="figcap"><span>Still a draft; nothing was merged. Captured as Brownout wrote it on 22 Dec: its line “a person must merge this PR” is the wording before step 35h. Fix PRs into a ready branch now say GitHub may merge them there after both keys pass, never into main.</span><a class="src" href="{RUNS}/guard-KaustubhUp025-motion-render-d64433b.json">guard file</a></div>
      </div>
    </div>
  </div>
</section>
'''
tb = open(CONCEPT, encoding='utf-8').read()
s, e = tb.index('<section class="sec" id="built-by-tirion">'), tb.index('<section class="sec" id="guard">')
built = tb[s:e].replace('<span class="tally__fig tally__fig--s num">61</span><p>specs in prompts/</p>', f'<span class="tally__fig tally__fig--s num">{NPROMPTS}</span><p>prompt files in prompts/, the specs Tirion built from</p>')
built = built.replace('<span class="tally__fig tally__fig--s num">42</span><p>commits on main built by Tirion</p>', f'<span class="tally__fig tally__fig--s num">{NTIRION}</span><p>commits on main titled “built by Tirion”</p>')
R2='https://github.com/KaustubhUp025/brownout'
rows=[('Step 1','6667dff','reliability C, 5.5% duplication','still red at Step 1b and Step 2 (security C)','Step 3','28e0976',None),
('Step 5','62830cf','4.5% duplication','still red through Step 5f','Step 5g','fefc16e','1'),
('Step 6b','0d2c5b3','reliability D','<span class="code">S2871</span>, sort without a compare function','Step 6c','abb4cd8','9'),
('Step 8b','340c553','reliability C','<span class="code">S6324</span>, control characters in a regex','Step 8c','003473d','11'),
('Step 11','63274dd','reliability D','<span class="code">S2871</span> in <span class="code">src/sandbox/workHash.ts</span>, still red at Step 11a','Step 11b','ac7ee17','16'),
('Step 14','0cb8753','reliability D','<span class="code">S2871</span>, four critical bugs, PR #21','Step 14d','4f289ee','22'),
('Step 30','b397bd5','security B','two findings in the replay','Step 30e','ce9d290','40')]
tr=''.join(f'<tr style="--i:{i}"><td><a href="{R2}/commit/{a2}">{a}</a> <span class="code muted">{a2}</span></td><td><span class="gate"><span class="gate__red">failed, {g}</span><span class="gate__green">passed</span></span></td><td>{why}</td><td><a href="{R2}/commit/{b2}">{b}</a> <span class="code muted">{b2}</span></td><td>' + (f'<a class="src" href="{R2}/pull/{pr}">PR #{pr}</a>' if pr else '<span class="muted">pushed to main</span>') + '</td></tr>' for i,(a,a2,g,why,b,b2,pr) in enumerate(rows))
import re as _re
built=_re.sub(r'<tbody>.*?</tbody>', '<tbody>'+tr+'</tbody>', built, flags=_re.S)
built=built.replace('<th scope="col">Rule and file</th>','<th scope="col">What failed</th>')
built=built.replace('When the gate went red, the next spec sent the rule back to Tirion until it passed.','When the gate went red, a later spec sent the findings back to Tirion until it passed.')
built=built.replace('Tirion built Brownout. SonarQube failed it four times.','Tirion built Brownout. SonarQube failed it seven times.')
built=built.replace('<span class="tally__fig tally__fig--s num">4</span><p>red gates, each fixed by Tirion to green</p>','<span class="tally__fig tally__fig--s num">7</span><p>red gates, each repaired by a later Tirion step</p>')
built = built.replace('<p>Brownout’s code is written by Tirion from specs.', '<p>Brownout’s code is written by Tirion from specs. The gate on main passes today.')
kill = f'''
<section class="sec" id="kill">
  <div class="container">
    <div class="sec__head">
      <h2>Pull the plug. It picks up where it stopped.</h2>
      <p>At 15:11 the night was killed with <span class="code">kill -9</span> in the middle of a canary. Three seconds later it resumed from Omega’s last checkpoint; finished stages were not run or paid again.</p>
    </div>
    <div class="split split--wide">
      <div class="slab ledger" aria-label="Kill and resume, ledger lines {nres-2} to {nres+4}">
        <div class="slab__top"><span>night ledger</span><span>lines {nres-2} to {nres+4}</span></div>
        <ol>
          {''.join(ll(n, f'{L[n-1]["ts"][11:23]} {L[n-1]["step"]} <span class="{"p" if L[n-1]["event"] in ("night.resumed","resumed") else "s"}">{L[n-1]["event"]}</span>') for n in range(nres-2, nres+5))}
        </ol>
      </div>
      <div class="tally">
        <div><span class="tally__fig num">3.2</span><p>seconds from the last event to night.resumed</p></div>
        <div><span class="tally__fig tally__fig--s num">1</span><p>pull request and 1 paid call, not two, when the replay kills Brownout right after it opens a fix PR</p></div>
        <a class="src" href="{LEDGER}">night ledger</a>
      </div>
    </div>
  </div>
</section>

<section class="sec" id="limits">
  <div class="container">
    <div class="sec__head">
      <h2>What it does not do yet.</h2>
      <p>Judges should know these before they run it.</p>
    </div>
    <ul class="limits">
      <li><b>One merged fix, and it is a Playwright upgrade.</b><span>Other kinds of breakage were diagnosed and handed to a person.</span></li>
      <li><b>Only the root package.json and lockfile.</b><span>motion-render’s second package.json is why its fix failed.</span></li>
      <li><b>Two forks start before their owners’ own fixes.</b><span>dba-master and kiwi-js run from the commit before the fix, to have a real regression to find.</span></li>
      <li><b>Jobs red on both images are not judged.</b><span>apitap and crx-gcal-url-opener each have one; they are not called healthy.</span></li>
      <li><b>The Guard does not notice removed dependencies or emptied test bodies.</b><span>Named in docs/HANDOFF.md.</span></li>
      <li><b>6 h 11 min alive, not 7 hours unbroken.</b><span>The laptop slept 43.5 minutes and the run went on by itself.</span></li>
    </ul>
  </div>
</section>

<section class="sec" id="replay">
  <div class="container">
    <div class="sec__head">
      <h2>Run the kill test yourself.</h2>
      <p>A replay of a kill and a resume. No keys, no forks, no spend.</p>
    </div>
    <pre class="cmd" aria-label="Commands"><span class="s">$</span> git clone https://github.com/KaustubhUp025/brownout
<span class="s">$</span> cd brownout &amp;&amp; npm ci
<span class="s">$</span> npm run judge:kill-test</pre>
    <div class="figcap"><span>This is a replay. The real kill is the ledger above.</span><a class="src" href="{R}/brownout/tree/main/src/replay">src/replay</a></div>
  </div>
</section>
'''
band = tb[tb.index('<section class="band" id="built">'):tb.index('<section class="sec" id="identity">')]
band = band.replace('Runs the crew as five workflows: 42 workflow runs and 236 checkpoints in the committed ledgers.', f'Runs the crew as five workflows: {HO} handoffs and {CP} checkpoints in one night.')
band = band.replace('Wrote Brownout itself, 42 commits from 61 specs, and writes every fix on a target.', f'Wrote Brownout itself, {NTIRION} commits from {NPROMPTS} prompt files, and wrote the night’s merged fix.')
band = band.replace('Key one on every fix, and the gate on every Brownout PR. It failed Tirion’s code 4 times.', 'Key one on every fix, and the gate on every Brownout PR. It failed Tirion’s own code 7 times.')
foot = tb[tb.index('</main>'):]
foot = foot.replace("'.lock, .run, .rail, .ledger, .diff, .gates'", "'.lock, .run, .rail, .ledger, .diff, .gates'")
page = head + css + body + built + kill + band + foot
open(os.path.join(OUT, 'index.html'), 'w', encoding='utf-8').write(page)
print('ok', CP, HO, WF, NL, 'lines', lost, res, tir, arm, mrg, nres)
