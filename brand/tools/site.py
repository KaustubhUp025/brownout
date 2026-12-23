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

# ---- five-section page (cut after the Gemini Neon review, 23 Dec) ----
KT = json.loads(_git('show', 'origin/main:evidence/kill-test.json'))['records']
KT = [r for r in KT if r['kind'] == 'real'][0]
NSKIP = len(KT['stagesSkippedOnResume'])
hb_before = [i+1 for i, x in enumerate(L[:nres]) if x['event'] == 'heartbeat'][-1]
hb_after = find(lambda x: x['event'] == 'heartbeat' and x['ts'] >= L[nres-1]['ts'])[0]
llm = find(lambda x: x['step'] == 'llm.call' and 'inputTokens' in x['data'])
blocked = [c for c in gm['checks'] if c['status'] != 'pass']
bnames = ', '.join(c['id'] for c in blocked)
EV = f'{R}/brownout/blob/main/evidence'

css = '''
/* site additions */
.verdicts { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--space-md); }
.vrow { background: var(--color-plate); border: var(--rule-hair) solid var(--color-rule); }
.vrow__head { display: flex; justify-content: space-between; align-items: baseline; gap: var(--space-md); padding: var(--space-md) var(--space-lg); border-bottom: var(--rule-hair) solid var(--color-rule); }
.vrow__head h2 { font-size: var(--text-lg); margin: 0; }
.vrow__keys { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
.vrow__keys > div { padding: var(--space-sm) var(--space-lg); display: flex; flex-direction: column; gap: var(--space-2xs); }
.vrow__keys > div + div { border-left: var(--rule-hair) solid var(--color-rule); }
.vrow__k { font-size: var(--text-xs); color: var(--color-muted); }
.night__row { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--space-md) var(--gap-columns); border-top: var(--rule-bar) solid var(--color-ink); padding-top: var(--space-md); }
.night__row li { display: flex; flex-direction: column; gap: var(--space-2xs); }
.night__n { font-family: var(--font-outlier); font-weight: 500; font-size: clamp(1.75rem, 2.5vw, 2.25rem); line-height: 1; }
.night__n.rust { color: var(--color-accent); }
.night__t { font-size: var(--text-sm); color: var(--color-ink-2); }
.chain { list-style: none; margin: 0 0 var(--space-xl); padding: 0; display: flex; flex-wrap: wrap; gap: var(--space-xs); align-items: center; }
.chain li { display: inline-flex; align-items: center; gap: var(--space-xs); font-size: var(--text-sm); font-weight: 500; padding: var(--space-2xs) var(--space-sm) var(--space-2xs) var(--space-xs); border: var(--rule-hair) solid var(--color-rule); background: var(--color-plate); }
.chain .sw { width: 12px; height: 12px; background: var(--c); }
.chain .to { border: 0; background: none; color: var(--color-muted); padding: 0; }
.cmd { background: var(--color-slab); color: var(--color-slab-ink); padding: var(--space-lg); font-family: var(--font-outlier); font-size: var(--text-sm); line-height: 1.9; overflow-x: auto; margin: 0; }
.cmd .s { color: var(--color-slab-muted); }
.limits { margin: var(--space-md) 0 0; padding-left: 1.1em; color: var(--color-ink-2); font-size: var(--text-sm); display: flex; flex-direction: column; gap: var(--space-2xs); }
.figs .tally__fig { font-family: var(--font-outlier); font-weight: 500; }
.note { font-size: var(--text-sm); color: var(--color-ink-2); margin-top: var(--space-sm); }
.stack { display: flex; flex-direction: column; gap: var(--space-lg); min-width: 0; }
@media (max-width: 40rem) { .vrow__keys { grid-template-columns: minmax(0, 1fr); } .vrow__keys > div + div { border-left: 0; border-top: var(--rule-hair) solid var(--color-rule); } }
'''
PLUG = '<svg width="44" height="44" viewBox="0 0 48 48" fill="none" aria-hidden="true"><rect x="14" y="3" width="6" height="11" fill="currentColor"/><rect x="28" y="3" width="6" height="11" fill="currentColor"/><rect x="8" y="13" width="32" height="19" rx="4" fill="currentColor"/><path d="M16 32H32L28.5 38H19.5Z" fill="currentColor"/><path d="M21 38H27V40C27 43.5 30 45 33 45H44V48H33C27.5 48 24 46 24 41.5C24 46 20.5 48 15 48H4V45H15C18 45 21 43.5 21 40Z" fill="var(--color-accent)"/></svg>'

def kline(n):
    x = L[n-1]; d = x['data']
    extra = f' session <span class="r">{d["session"]}</span>' if x['event'] == 'heartbeat' else ''
    cls = 'p' if x['event'] in ('night.resumed', 'resumed') else 's'
    return ll(n, f'{x["ts"][11:23]} {x["step"]} <span class="{cls}">{x["event"]}</span>{extra}')

body = f'''</style>
</head>
<body>
<header class="mast">
  <div class="container">
    <a class="brand" href="#top" aria-label="Brownout CI, home">{PLUG}<span class="brand__name">Brownout <span>CI</span></span></a>
    <nav aria-label="Main"><a href="{R}/brownout">GitHub</a></nav>
  </div>
</header>

<main id="top">
<section class="hero">
  <div class="container">
    <div class="hero__text">
      <h1>Your code didn’t change. The runner did.</h1>
      <p class="lead">Omega compares both images. Tirion writes the fix. Two keys decide.</p>
      <div class="actions">
        <a class="btn btn--primary" href="#kill">Run the kill test</a>
        <a class="btn btn--secondary" href="{LEDGER}">Raw night ledger</a>
      </div>
      <p class="credit"><code>ubuntu-latest</code> is already 26.04. Five <b>Omega</b> workflows run the crew, <b>Tirion</b> writes the fix, and <b>SonarQube Cloud</b> and our 14-check Merge Guard must both pass before GitHub merges into a ready branch, never main.</p>
    </div>
    <div class="stack">
    <ol class="verdicts" aria-label="The two fixes of the night of 22 December">
      <li class="vrow">
        <div class="vrow__head"><h2>quote-selection, Tirion’s fix</h2><a class="src" href="{R}/quote-selection/pull/3">PR #3</a></div>
        <div class="vrow__keys">
          <div><span class="vrow__k">Key one, SonarQube Cloud</span><span class="ok">passed</span></div>
          <div><span class="vrow__k">Key two, Merge Guard</span><span class="ok">14 of 14 passed</span></div>
        </div>
        <div class="verdict verdict--open"><span>Merged into <code>ready/ubuntu-26.04</code></span><a class="src" style="color: inherit" href="{RUNS}/guard-KaustubhUp025-quote-selection-1ea6944.json">guard file</a></div>
      </li>
      <li class="vrow">
        <div class="vrow__head"><h2>motion-render, a fix from an earlier run</h2><a class="src" href="{R}/motion-render/pull/3">PR #3</a></div>
        <div class="vrow__keys">
          <div><span class="vrow__k">Key one, SonarQube Cloud</span><span class="ok">passed</span></div>
          <div><span class="vrow__k">Key two, Merge Guard</span><span class="no">blocked {nblock} of 14</span></div>
        </div>
        <div class="verdict verdict--block"><span>Stopped: {bnames}</span><a class="src" style="color: inherit" href="{RUNS}/guard-KaustubhUp025-motion-render-d64433b.json">guard file</a></div>
      </li>
    </ol>
    <h2 class="visually-hidden">Four numbers, each with its scope</h2>
    <ol class="night__row">
      <li><span class="night__n num">5 of 8</span><span class="night__t">forks with jobs that break only on 26.04, compared on 21 and 22 Dec</span></li>
      <li><span class="night__n num">{CP}</span><span class="night__t">Omega checkpoints and {HO} handoffs in the night of 22 Dec</span></li>
      <li><span class="night__n num">{NTIRION}</span><span class="night__t">Brownout commits by Tirion; SonarQube failed 7 and Tirion repaired each</span></li>
      <li><span class="night__n num rust">3.2 s</span><span class="night__t">from the kill to the resume, in the night of 22 Dec</span></li>
    </ol>
    </div>
  </div>
</section>

<section class="sec" id="crew">
  <div class="container">
    <div class="sec__head">
      <h2>Omega runs the crew.</h2>
      <p>Five Omega workflows hand each repo along and checkpoint every step. This is quote-selection in the night, straight from the ledger.</p>
    </div>
    <ol class="chain" aria-label="Omega handoffs">
      <li><span class="sw" style="--c: var(--agent-scout)"></span>scout</li><li class="to" aria-hidden="true">to</li>
      <li><span class="sw" style="--c: var(--agent-canary)"></span>canary</li><li class="to" aria-hidden="true">to</li>
      <li><span class="sw" style="--c: var(--agent-diagnoser)"></span>diagnoser</li><li class="to" aria-hidden="true">to</li>
      <li><span class="sw" style="--c: var(--agent-migrator)"></span>migrator, Tirion</li><li class="to" aria-hidden="true">to</li>
      <li><span class="sw" style="--c: var(--agent-verifier)"></span>verifier</li><li class="to" aria-hidden="true">to</li>
      <li>Merge Guard</li>
    </ol>
    <div class="slab ledger" aria-label="quote-selection in the night, from the ledger">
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
        {ll(mrg, f'{ts(mrg)} provenance <span class="p">GitHub merged d495775 into ready at {L[mrg-1]["data"]["mergedAt"][11:19]}</span>')}
      </ol>
    </div>
    <div class="figcap"><span>The canary’s 26.04 failure, <span class="code">Playwright does not support chromium on ubuntu26.04-x64</span>, is from 21 Dec; the night reused it.</span><a class="src" href="{R}/quote-selection/actions/runs/50804934638/job/156788164854">Actions job</a></div>
  </div>
</section>

<section class="sec" id="fixes">
  <div class="container">
    <div class="sec__head">
      <h2>Two fixes, two answers.</h2>
      <p>SonarQube passed both. Only one made the failing job green on both images, so only one passed the Guard.</p>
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
            <li style="--i:4"><span>Tirion, 2 attempts, session sess_37ac7b8203aebbbf</span></li>
            <li style="--i:5"><span>cost, both attempts  $0.007803</span></li>
          </ol>
        </div>
        <figure class="card" style="margin: var(--space-lg) 0 0"><img src="shots/qs-pr3-gate-merged.png" width="823" height="533" loading="lazy" alt="quote-selection PR #3: SonarQube Cloud Quality Gate passed, then merged commit d495775 into ready/ubuntu-26.04."></figure>
        <div class="figcap"><span>GitHub merged it at 15:05:40 UTC. Brownout acts through <span class="code">gh</span> with the owner’s login, so the owner’s name shows on the PR.</span><a class="src" href="{RUNS}/migration-KaustubhUp025-quote-selection-2779532.json">migration file</a></div>
      </div>
      <div>
        <div class="tablebox">
          <table class="spec">
            <thead><tr><th scope="col">motion-render: the Guard blocked on</th><th scope="col">Why</th></tr></thead>
            <tbody>
              {''.join(f'<tr class="blk"><td class="code">{c["id"]}</td><td>{H.escape(c.get("detail",""))}</td></tr>' for c in blocked)}
            </tbody>
          </table>
        </div>
        <p class="note">The fix and its verification came from an earlier run; the Guard verdict is from this night. A second <span class="code">package.json</span> still pins the old Playwright, so the Guard was right to stop it. Still a draft; nothing merged.</p>
      </div>
    </div>
  </div>
</section>
'''
tb = open(CONCEPT, encoding='utf-8').read()
R2 = f'{R}/brownout'
rows = [('Step 8b','340c553','reliability C','<span class="code">S6324</span>, control characters in a regex','Step 8c','003473d','11'),
        ('Step 11','63274dd','reliability D','<span class="code">S2871</span>, sort without a compare function','Step 11b','ac7ee17','16'),
        ('Step 14','0cb8753','reliability D','<span class="code">S2871</span>, four critical bugs, PR #21','Step 14d','4f289ee','22')]
tr = ''.join(f'<tr style="--i:{i}"><td><a href="{R2}/commit/{a2}">{a}</a> <span class="code muted">{a2}</span></td><td><span class="gate"><span class="gate__red">failed, {g}</span><span class="gate__green">passed</span></span></td><td>{why}</td><td><a href="{R2}/commit/{b2}">{b}</a> <span class="code muted">{b2}</span></td><td><a class="src" href="{R2}/pull/{pr}">PR #{pr}</a></td></tr>' for i, (a, a2, g, why, b, b2, pr) in enumerate(rows))
built = f'''
<section class="sec" id="built-by-tirion">
  <div class="container">
    <div class="sec__head">
      <h2>Tirion built Brownout. SonarQube failed it seven times.</h2>
      <p>Each red gate went back to Tirion in a later spec until it passed. The gate on main passes today.</p>
    </div>
    <div class="figs">
      <div><span class="tally__fig tally__fig--s num">{NPROMPTS}</span><p>prompt files, the specs Tirion built from</p></div>
      <div><span class="tally__fig tally__fig--s num">{NTIRION}</span><p>commits on main titled “built by Tirion”</p></div>
      <div><span class="tally__fig tally__fig--s num">7</span><p>red SonarQube gates, each repaired by Tirion</p></div>
    </div>
    <div class="tablebox">
      <table class="spec gates">
        <thead><tr><th scope="col">Tirion built</th><th scope="col">SonarQube Cloud</th><th scope="col">What failed</th><th scope="col">Tirion fixed in</th><th scope="col">Where</th></tr></thead>
        <tbody>{tr}</tbody>
      </table>
    </div>
    <div class="figcap"><span>Three of the seven. The README lists all seven, with their commits; GitHub shows SonarQube’s result on each.</span><a class="src" href="{R}/brownout#tirion-built-brownout-and-sonarqube-failed-it-seven-times">all seven, in the README</a></div>
  </div>
</section>
'''
kill = f'''
<section class="sec" id="kill">
  <div class="container">
    <div class="sec__head">
      <h2>Pull the plug. It picks up where it stopped.</h2>
      <p>At 15:11 UTC the night was killed with <span class="code">kill -9</span> during a canary. A new process resumed from Omega’s last checkpoint 3.2 seconds later; {NSKIP} finished stages were not run or paid again.</p>
    </div>
    <div class="split">
      <div class="slab ledger" aria-label="Kill and resume in the night ledger">
        <div class="slab__top"><span>night ledger</span><span>process session changes</span></div>
        <ol>
          {kline(hb_before)}
          {''.join(kline(n) for n in range(nres-2, nres+4))}
        </ol>
      </div>
      <div class="stack">
        <pre class="cmd" aria-label="Run the kill test yourself"><span class="s">$</span> git clone https://github.com/KaustubhUp025/brownout
<span class="s">$</span> cd brownout &amp;&amp; npm ci
<span class="s">$</span> npm run judge:kill-test</pre>
        <p class="note">A replay, no keys and no spend: it kills Brownout right after it opens a fix PR, and the resume ends with 1 pull request and 1 paid call, not two.</p>
        <ul class="limits" aria-label="Limits">
          <li>The one merged fix kind is a Playwright upgrade; other breakage goes to a person.</li>
          <li>Only the root <span class="code">package.json</span> and lockfile are fixed.</li>
          <li>The Guard’s known blind spots are listed in <a href="{R}/brownout/blob/main/docs/HANDOFF.md">docs/HANDOFF.md</a>.</li>
        </ul>
      </div>
    </div>
    <div class="figcap"><span>Recorded spend in the night: $0.007803 for Tirion. One diagnoser model call (ledger line {llm[0]}) has no recorded cost.</span><a class="src" href="{EV}/kill-test.json">kill-test.json</a></div>
  </div>
</section>
</main>

<footer class="close">
  <div class="container">
    <p>Apache-2.0. Built with Omega by Future AGI, Tirion and SonarQube Cloud; the names belong to their owners. Every number links to its run file.</p>
    <a class="btn btn--primary" href="{R}/brownout">Read the code</a>
  </div>
</footer>
'''
foot = tb[tb.index('<script>'):]
foot = foot.replace("'.lock, .run, .rail, .ledger, .diff, .gates'", "'.ledger, .diff, .gates'")
page = head + css + body + built + kill + foot
open(os.path.join(OUT, 'index.html'), 'w', encoding='utf-8').write(page)
print('ok', CP, HO, NL, 'skip', NSKIP, 'hb', hb_before, hb_after, 'llm', llm, 'blocked', bnames)
