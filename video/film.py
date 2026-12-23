# Writes film/index.html, the page HyperFrames renders. See README.md and SCRIPT.md.
# Writes film/index.html. Times are narration start + word time, so picture and voice stay together.
import html, io
A = [0, 0.5, 20.7, 34.6, 47.3, 71.2, 95.8, 120.2, 142.0]
D = [0, 19.04, 12.8, 11.28, 22.56, 23.12, 22.8, 20.0, 11.44]
END = 159.0
S = [0, 0, 20.2, 34.1, 46.8, 70.7, 95.3, 119.7, 141.5, END]
tl, body = [], []
def t(n, x): return round(A[n] + x, 2)
def up(sel, at, y=36, d=.55): tl.append(f'tl.fromTo("{sel}",{{y:{y},opacity:0}},{{y:0,opacity:1,duration:{d},ease:"expo.out"}},{at});')
def fade(sel, at, d=.3): tl.append(f'tl.fromTo("{sel}",{{opacity:0}},{{opacity:1,duration:{d}}},{at});')
def out(sel, at, d=.25): tl.append(f'tl.to("{sel}",{{opacity:0,duration:{d}}},{at});')
def js(s): tl.append(s)
def e(s): return html.escape(s)
def scene(n, inner, cls=""):
    body.append(f'<section id="s{n}" class="clip {cls}" data-start="{S[n]}" data-duration="{round(S[n+1]-S[n],2)}" data-track-index="1">{inner}</section>')
def beat(i, inner, cls=""): return f'<div class="beat {cls}" id="{i}">{inner}</div>'

# ---------- 1 problem
scene(1, beat("b1a", '<h1><span id="h1a">Your code did not change.</span><span id="h1b" class="rust">The machine under it did.</span></h1>', "center")
 + beat("b1b", '<div class="shot" id="cl"><img src="assets/changelog.png" alt="" style="width:1100px"></div><div class="move mono"><span>ubuntu-latest</span><b id="mv1">24.04</b><i id="mv2">→</i><b id="mv3" class="rust">26.04</b></div><p class="src">GitHub changelog, 17 September 2026</p>', "center col")
 + beat("b1c", '<h2>One commit, <span class="mono">2779532</span>, on both images</h2><div class="two"><figure id="g24"><figcaption><b>ubuntu-24.04</b><strong class="ok" id="ok24">✓ passed</strong></figcaption><div class="shot"><img src="assets/r24.png" alt=""></div></figure><figure id="g26"><figcaption><b>ubuntu-26.04</b><strong class="bad" id="bad26">✕ failed</strong></figcaption><div class="shot"><img src="assets/r26.png" alt=""></div></figure></div><div class="log mono" id="lg"><small>build (24.x) is Node.js 24. Log of 21 December, 12:54:20 UTC</small><span>Error: ERROR: <em>Playwright does not support chromium on ubuntu26.04-x64</em></span></div>'))
up("#h1b", t(1, 1.9)); out("#b1a", t(1, 3.85))
fade("#b1b", t(1, 4.1)); up("#cl", t(1, 4.1)); up(".move", t(1, 5.6)); fade("#mv1", t(1, 6.8)); fade("#mv2", t(1, 7.9)); up("#mv3", t(1, 8.1)); out("#b1b", t(1, 9.4))
fade("#b1c", t(1, 9.65)); up("#g24", t(1, 9.7)); up("#g26", t(1, 9.95)); up("#ok24", t(1, 12.2), 20, .35); up("#bad26", t(1, 13.8), 20, .35); up("#lg", t(1, 15.4)); js(f'tl.fromTo("#lg em",{{backgroundSize:"0% 5px"}},{{backgroundSize:"100% 5px",duration:1.4,ease:"power2.out"}},{t(1,17.2)});')

# ---------- 2 size
forks = [("quote-selection", 1), ("motion-render", 1), ("EX-Installer", 1), ("dba-master", 1), ("kiwi-js", 1), ("apitap", 0), ("crx-gcal-url-opener", 0), ("playwright", 2)]
word = {1: "breaks only on 26.04", 0: "fails on both, not judged", 2: "passes on both"}
scene(2, '<div class="pad"><div class="nums"><div id="n1"><b>124M</b><span>GitHub Actions jobs a day</span><small>Source: Octoverse 2026</small></div><div id="n2"><b>31 days</b><span>to move ubuntu-latest to 26.04</span><small>19 October to 19 November, GitHub changelog</small></div></div>'
 + '<div id="fk"><h2><span id="five" class="rust">5</span> of 8 public forks broke only on 26.04</h2><div class="forks">' + "".join(f'<div class="fork f{k}"><b>{n}</b><span class="w" >{word[k]}</span></div>' for n, k in forks) + '</div><small>Our comparisons, 21 and 22 December. dba-master and kiwi-js start from the commit before their owners’ own fix.</small></div></div>')
up("#n1", t(2, .4)); up("#n2", t(2, 5.2)); up("#fk", t(2, 7.3)); js(f'tl.fromTo(".fork",{{y:24,opacity:0}},{{y:0,opacity:1,duration:.35,stagger:.07,ease:"expo.out"}},{t(2,7.9)});')
js(f'tl.fromTo(".f1 .w",{{opacity:0}},{{opacity:1,duration:.2,stagger:.12}},{t(2,9.7)});'); js(f'tl.fromTo(".f1",{{borderColor:"#3a3632"}},{{borderColor:"#ff7f6c",duration:.2,stagger:.12}},{t(2,9.7)});'); js(f'tl.fromTo(".f0 .w,.f2 .w",{{opacity:0}},{{opacity:1,duration:.25}},{t(2,11.4)});')

# ---------- 3 solution
scene(3, '<div class="pad colc"><img id="lk" src="assets/logo-on-ink.svg" alt="Brownout CI"><div class="flow"><div class="tile" id="p1"><img src="assets/future-agi.svg" alt=""><b>Omega</b><span>by Future AGI</span><p>runs the crew</p></div><div class="ar" id="a1">→</div><div class="tile" id="p2"><div class="lite"><img src="assets/tirion.svg" alt=""></div><b>Tirion</b><span>by SonarSource</span><p>writes the fix</p></div><div class="ar" id="a2">→</div>'
 '<div class="keys" id="kk"><h3>Two keys</h3><div class="tile" id="p3"><div class="lite"><img src="assets/sonarqube-cloud-mark.svg" alt=""></div><b>SonarQube Cloud</b><p>judges the code</p></div><div class="tile" id="p4"><img src="assets/mark-on-ink.svg" alt=""><b>Merge Guard</b><p>14 fixed checks</p></div></div></div><small id="na">Independent hackathon project. Not affiliated with or endorsed by SonarSource or Future AGI.</small></div>')
up("#lk", t(3, 0)); up("#p1", t(3, 2.6)); fade("#a1", t(3, 3.9)); up("#p2", t(3, 4.1)); fade("#a2", t(3, 5.8)); up("#kk", t(3, 7.2)); up("#p3", t(3, 8.4)); up("#p4", t(3, 9.9)); fade("#na", t(3, 2.6))

# ---------- 4 at work
rows = [("179", "14:28:33", "scout", "canary", "5b9e6808", "scout"), ("264", "15:01:25", "canary", "diagnose", "3ce0a8c7", "canary"), ("316", "15:01:33", "diagnose", "migrate", "01d0d231", "diag"), ("401", "15:02:33", "migrate", "verify", "57133d8d", "mig"), ("461", "15:05:14", "verify", "guard", "caac2a6c", "ver")]
led = "".join(f'<div class="lr mono" id="r{i}"><small>{l}</small><span>{ts}</span><span class="dim">omega.handoff</span><b class="{c}">{a} → {b}</b><span class="ck">checkpoint {k}</span></div>' for i, (l, ts, a, b, k, c) in enumerate(rows))
scene(4, beat("b4a", f'<h2>quote-selection, in our overnight run</h2><p class="sub">Night log of 22 December. Line number, time in UTC, event.</p><div class="led">{led}</div>')
 + beat("b4b", '<h2>Omega hands over. Tirion works in a sandbox.</h2><div class="hand"><div class="card" id="c1"><small>Omega checkpoint 01d0d231</small><b>Diagnosis</b><p class="mono">playwright: os-support<br>ubuntu-26.04</p></div><div class="ar" id="a3">→</div><div class="card wide" id="c2"><small>Tirion, attempt 1 <i>15:01:43 UTC</i></small><p class="mono">npm view "playwright" version &amp;&amp; npm view "playwright@^1.66.1" version …</p><strong class="bad" id="pf">✕ permission_fail: stopped by the sandbox rule</strong></div></div><div class="card full" id="c3"><small>Tirion, attempt 2 <i>15:02:17 UTC, $0.0078 for both attempts</i></small><div class="diff mono"><div class="del">- "playwright": "^1.60.0",</div><div class="add">+ "playwright": "^1.66.1",</div></div></div>')
 + beat("b4c", '<h2>Omega runs the fix on both images</h2><div class="two jobs"><div class="card" id="j1"><b class="mono">ubuntu-24.04</b><p>Node.js 24 <strong class="ok">✓ success</strong></p><p>Node.js 26 <strong class="ok">✓ success</strong></p></div><div class="card" id="j2"><b class="mono">ubuntu-26.04</b><p>Node.js 24 <strong class="ok">✓ success</strong></p><p>Node.js 26 <strong class="ok">✓ success</strong></p></div></div><p class="sub">Base commit <span class="mono">2779532</span>, fix commit <span class="mono">1ea6944</span></p>'))
up("#b4a h2", t(4, 0)); fade("#b4a .sub", t(4, .5))
for i in range(5): up(f"#r{i}", t(4, 2.4 + i * .85), 24, .4)
js(f'tl.fromTo("#b4a .ck",{{color:"#a9a49e"}},{{color:"#75d78d",duration:.2,stagger:.14}},{t(4,6.2)});'); out("#b4a", t(4, 8.0))
fade("#b4b", t(4, 8.25)); up("#c1", t(4, 8.8)); fade("#a3", t(4, 10)); up("#c2", t(4, 11.8)); up("#pf", t(4, 15.0), 16, .35); up("#c3", t(4, 16.0)); out("#b4b", t(4, 18.3))
fade("#b4c", t(4, 18.55)); up("#j1", t(4, 18.55)); up("#j2", t(4, 18.75)); js(f'tl.fromTo("#b4c .ok",{{opacity:0}},{{opacity:1,duration:.15,stagger:.22}},{t(4,21.0)});')

# ---------- 5 two answers
scene(5, beat("b5a", '<div class="lr2"><div class="page"><div class="ph"><img src="assets/pr3h.png" alt=""></div><div class="pb"><img id="im1" src="assets/pr3.png" alt=""></div></div><div class="side"><h2>quote-selection</h2><div class="row" id="k1"><span>SonarQube gate</span><strong class="ok">✓ Passed</strong></div><div class="row" id="k2"><span>Merge Guard</span><strong class="ok">✓ 14 of 14</strong></div><div class="row" id="k3"><span>Merged by GitHub into</span><strong class="mono sm">ready/ubuntu-26.04</strong></div><div class="row" id="k4"><span>main</span><strong class="mono sm">still 2779532</strong></div></div></div>')
 + beat("b5b", '<div class="lr2"><div class="page"><div class="ph"><img src="assets/mr3h.png" alt=""></div><div class="pb"><img id="im2" src="assets/mr3.png" alt=""></div></div><div class="side"><h2>motion-render</h2><p class="sub">An older fix, judged this night</p><div class="row" id="m1"><span>SonarQube gate</span><strong class="ok">✓ Passed</strong></div><div class="row" id="m2"><span>Its jobs</span><strong class="bad sm">✕ CI / node-suite failed</strong></div><div class="row" id="m3"><span>Merge Guard</span><strong class="bad">✕ Blocked</strong></div></div></div>')
 + beat("b5c", '<h2>We attacked our own Guard</h2><div class="score" id="sc"><b class="bad">9 blocked</b><b>0 merged</b></div>'))
fade("#b5a", S[5]); up("#k1", t(5, .1)); up("#k2", t(5, 1.8)); up("#k3", t(5, 4.4)); up("#k4", t(5, 7.5)); js(f'tl.fromTo("#im1",{{y:-800}},{{y:-975,duration:1,ease:"power2.inOut"}},{t(5,4.1)});'); out("#b5a", t(5, 9.15))
fade("#b5b", t(5, 9.4)); up("#m1", t(5, 10.3)); up("#m2", t(5, 12.1)); up("#m3", t(5, 14.0)); js(f'tl.fromTo("#im2",{{y:0}},{{y:-262,duration:1.1,ease:"power2.inOut"}},{t(5,10.2)});'); out("#b5b", t(5, 15.4))
fade("#b5c", t(5, 15.6)); up("#sc", t(5, 21.0), 24, .4)

# ---------- 6 Tirion builds Brownout
gates = [("Step 1", "6667dff", "reliability C, 5.5% duplication", "28e0976"), ("Step 5", "62830cf", "4.5% duplication", "fefc16e"), ("Step 6b", "0d2c5b3", "reliability D, S2871", "abb4cd8"), ("Step 8b", "340c553", "reliability C, S6324", "003473d"), ("Step 11", "63274dd", "reliability D, S2871", "ac7ee17"), ("Step 14", "0cb8753", "reliability D, S2871", "4f289ee"), ("Step 30", "b397bd5", "security B", "ce9d290")]
gr = "".join(f'<div class="gr" id="g{i}"><b>{a}</b><span class="mono">{b}</span><strong class="bad">✕ {c}</strong><span class="fx">repaired in <i class="mono ok">{d}</i></span></div>' for i, (a, b, c, d) in enumerate(gates))
spec = "# Step 31c: help for one command, and portable paths in the drill record\n\n1. **`brownout night --help` starts a night instead of printing help**\n   (`main` in `src/cli.ts`). Any command followed by `--help` or `-h`\n   must print its help and return, before a client, a ledger or a folder\n   is created. […]\n\n2. **On Windows the drill record holds absolute local paths**\n   (`src/replay/drill.ts`): `migrationFile`, `verificationFile` and\n   `guardFile`, in the attack records and in the baseline. […]"
scene(6, beat("b6a", f'<h2>Tirion built Brownout, too</h2><div class="card full spec" id="sp"><small>The spec we wrote: prompts/31c-help-and-paths.md</small><pre class="mono">{e(spec)}</pre></div>')
 + beat("b6b", '<h2>Tirion at work on Brownout</h2><p class="tagline">Real session, 23 December: 1 min 35 s, shown 13 times faster</p>')
 + beat("b6c", f'<h2>SonarQube failed Tirion’s code seven times</h2><div class="grs">{gr}</div>')
 + beat("b6d", '<div class="lr2"><div class="page nine" id="pg9"><img src="assets/pr9.png" alt=""><i class="mk" id="mk1"></i><i class="mk g" id="mk2"></i></div><div class="side"><h2>Pull request 9</h2><div class="card" id="fd"><small>SonarQube finding, critical, 5 places</small><p class="mono">S2871, src/guard/decide.ts:82 and 4 more lines</p><p>“Provide a compare function”</p></div><div class="row" id="q1"><span class="mono">0d2c5b3, 19:20:47 UTC</span><strong class="bad">✕ Gate failed</strong></div><div class="row" id="q2"><span class="mono">abb4cd8, 19:26:34 UTC</span><strong class="ok">✓ Gate passed</strong></div></div></div>'))
up("#b6a h2", t(6, 0)); up("#sp", t(6, .3)); out("#b6a", t(6, 4.3)); fade("#b6b", t(6, 4.5)); out("#b6b", t(6, 11.0)); fade("#b6c", t(6, 11.2))
js(f'tl.fromTo(".gr",{{y:18,opacity:0}},{{y:0,opacity:1,duration:.3,stagger:.17,ease:"expo.out"}},{t(6,11.3)});'); js(f'tl.fromTo(".fx",{{opacity:0}},{{opacity:1,duration:.2,stagger:.06}},{t(6,13.2)});'); out("#b6c", t(6, 14.4))
fade("#b6d", t(6, 14.6)); up("#q1", t(6, 14.9)); fade("#mk1", t(6, 14.9)); fade("#mk2", t(6, 21.0)); up("#fd", t(6, 15.6)); up("#q2", t(6, 21.0))

# ---------- 7 pull the plug
stages = ["motion-render"] * 6 + ["quote-selection"] * 6 + ["apitap"] * 2 + ["crx-gcal-url-opener"] * 2 + ["playwright"] * 2 + ["EX-Installer"]
names = ["scout", "canary", "diagnose", "migrate", "verify", "guard"] * 2 + ["scout", "canary"] * 3 + ["scout"]
chips = "".join(f'<span class="chip">{r}' + "".join(f'<b>{n}</b>' for q, n in zip(stages, names) if q == r) + '</span>' for r in dict.fromkeys(stages))
scene(7, beat("b7a", f'<h2>Pull the plug</h2><p class="sub">Our overnight run, 22 December. Log lines 794 to 796, times in UTC.</p><div class="led plug"><div class="lr mono" id="k0"><small>794</small><span>15:11:13.179</span><b class="canary">canary</b><span>prepare_branches started</span><span class="dim">EX-Installer</span></div><div class="lr mono" id="kx"><small>795</small><span>15:11:14.307</span><b class="canary">canary</b><span>last line of session cf61b387</span></div><div class="cut" id="ct"><strong class="bad mono">kill -9</strong><i></i><span id="gap">3.2 seconds</span></div><div class="lr mono" id="ky"><small>796</small><span>15:11:17.530</span><b class="ok">night.resumed</b><span>new session a1596d3c</span></div></div><div id="sk"><h3><b class="ok">19</b> finished stages skipped</h3><div class="chips">{chips}</div></div>')
 + beat("b7b", '<h2>Try it yourself, no keys needed</h2>'))
up("#b7a h2", t(7, 0)); fade("#b7a .sub", t(7, .5)); up("#k0", t(7, .7), 20, .35); up("#kx", t(7, 1.6), 20, .35); up("#ct", t(7, 2.95), 0, .08); js(f'tl.fromTo("#ct i",{{scaleX:0}},{{scaleX:1,duration:1.3,ease:"none"}},{t(7,3.4)});'); fade("#gap", t(7, 4.5)); up("#ky", t(7, 5.7), 20, .35)
up("#sk", t(7, 8.7)); js(f'tl.fromTo(".chip",{{opacity:0}},{{opacity:1,duration:.12,stagger:.18}},{t(7,8.9)});'); out("#b7a", t(7, 10.9)); fade("#b7b", t(7, 11.1))

# ---------- 8 morning
scene(8, '<div id="rp"><img id="rep" src="assets/report.png" alt="The morning report"></div><div id="endc"><img src="assets/logo-on-ink.svg" alt="Brownout CI"><p>It works the night. You make the decisions.</p><div class="mono url">github.com/KaustubhUp025/brownout</div><div class="mono cmd">npm run judge:kill-test</div><small>Built with Tirion and SonarQube Cloud. Runs on Omega. Not affiliated with or endorsed by SonarSource or Future AGI.</small></div>')
js(f'tl.fromTo("#rep",{{scale:1,x:0,y:0}},{{scale:1.35,x:-336,y:-290,duration:1.2,ease:"power2.inOut"}},{t(8,2.5)});')
fade("#endc", t(8, 7.1), .35); up("#endc img", t(8, 7.25)); up("#endc p", t(8, 8.7)); up("#endc .url", t(8, 10.0)); up("#endc .cmd", t(8, 11.0)); fade("#endc small", t(8, 11.4))

# ---------- footage in its own boxes (a timed video may not sit inside a timed section)
def vid(i, box, src, start, dur, w, h, x, y, bw=0):
    body.append(f'<div id="{box}" class="vbox" style="left:{x}px;top:{y}px;width:{bw or w}px;height:{h}px"><video id="{i}" src="assets/{src}" data-start="{start}" data-duration="{dur}" data-track-index="2" muted playsinline style="width:{w}px;height:{h}px"></video></div>')
    js(f'tl.set("#{box}",{{opacity:0}},0);tl.set("#{box}",{{opacity:1}},{start});tl.set("#{box}",{{opacity:0}},{round(start+dur,2)});')
vid("v5", "vb5", "terminal.mp4", t(5, 15.7), round(S[6] - t(5, 15.7), 2), 1440, 681, 110, 240, 1700)
js(f'tl.fromTo("#v5",{{scale:1}},{{scale:1.2,duration:1,ease:"power2.inOut"}},{t(5,18.6)});')
vid("v6", "vb6", "tirion.mp4", t(6, 4.5), 6.7, 1550, 722, 110, 232, 1700)
js(f'tl.fromTo("#v6",{{scale:1}},{{scale:1.6,duration:1.2,ease:"power2.inOut"}},{t(6,5.4)});')
vid("v7", "vb7", "kill.mp4", t(7, 11.2), round(S[8] - t(7, 11.2), 2), 1520, 698, 110, 240, 1700)
js(f'tl.fromTo("#v7",{{scale:1}},{{scale:1.5,duration:.9,ease:"power2.inOut"}},{t(7,15.9)});')
body.append(f'<div id="hl" class="hl"></div>')
js(f'tl.set("#hl",{{opacity:0}},0);tl.fromTo("#hl",{{opacity:0}},{{opacity:1,duration:.25}},{t(7,17.6)});tl.set("#hl",{{opacity:0}},{S[8]});')

# ---------- labels
def tag(i, cls, txt, a, b): body.append(f'<div id="{i}" class="clip tagc" data-start="{a}" data-duration="{round(b-a,2)}" data-track-index="3"><div class="tag {cls}">{txt}</div></div>')
tag("tg5", "drill", "DRILL, our own fork, 23 December", t(5, 15.6), S[6]); tag("tg7", "drill", "REPLAY, recorded data on local servers", t(7, 11.1), S[8])

# ---------- captions
caps = {1: [(0, 1.85, "Your code did not change."), (1.9, 3.85, "The machine under it did."), (3.9, 9.6, "This autumn, GitHub moved ubuntu-latest from 24.04 to 26.04."), (9.65, 12.1, "Here is one commit, on both images."), (12.2, 13.7, "Green on the old one."), (13.8, 15.3, "Red on the new one."), (15.4, 19.4, "This Playwright version does not support Ubuntu 26.04.")],
 2: [(0, 4.2, "GitHub runs 124 million Actions jobs a day,"), (4.25, 7.2, "and it made this switch in 31 days."), (7.3, 9.3, "We tested eight public forks."), (9.4, 13.1, "In five of them, jobs broke only on the new image.")],
 3: [(0, 2.7, "Brownout CI is the night crew for that."), (2.75, 4.15, "Omega runs the crew."), (4.2, 5.8, "Tirion writes the fix."), (5.9, 8.45, "And nothing gets in without two keys:"), (8.5, 11.8, "SonarQube Cloud, and our own Merge Guard.")],
 4: [(0, 2.35, "This is the log of our overnight run."), (2.45, 5.7, "Omega hands each repo from one workflow to the next,"), (5.75, 8.2, "and saves a checkpoint after every step."), (8.3, 11.9, "Here, it hands the diagnosis to Tirion, in a sandbox."), (12, 16, "The first attempt asked for a command it may not run, and was stopped."), (16.05, 18.4, "The second updated one dependency."), (18.45, 22.9, "Then Omega ran the fix on both images, and every job passed.")],
 5: [(0, 1.65, "SonarQube passed it."), (1.75, 4.15, "All fourteen Guard checks passed it."), (4.2, 7.5, "So GitHub merged it into a separate ready branch."), (7.55, 9.3, "Main was never touched."), (9.4, 13.98, "This other fix passed SonarQube too, but its jobs still failed."), (14.02, 15.6, "The Guard blocked it."), (15.65, 18.05, "Then we attacked the Guard ourselves:"), (18.1, 20.95, "nine bad changes, as real pull requests."), (21, 22.15, "Nine blocked."), (22.2, 23.7, "None merged.")],
 6: [(0, 2.75, "Tirion also built Brownout itself."), (2.85, 5.6, "We write a spec, and Tirion writes the code."), (5.7, 9.95, "This is a real session, from today, repairing two small bugs."), (10.05, 14.15, "SonarQube judges that code too, and failed it seven times."), (14.2, 18.5, "In pull request nine, it found an unreliable sort inside the Guard."), (18.52, 20.6, "We gave the finding back to Tirion."), (20.65, 23.3, "Six minutes later, the gate was green.")],
 7: [(0, 1.6, "Now, pull the plug."), (1.65, 4.4, "Mid-run, we hit it with kill -9."), (4.5, 8.72, "Three seconds later, a new process continued from Omega’s last checkpoint,"), (8.75, 11.1, "and skipped nineteen finished stages."), (11.15, 12.45, "You can try it yourself."), (12.5, 16.25, "This replay kills Brownout right after it opens a pull request."), (16.3, 20.5, "After the restart: one pull request, and one paid call.")],
 8: [(0, .9, "Good morning."), (.95, 2.55, "One fix is merged."), (2.6, 7.0, "Four repositories need you, and for each one, the report says what broke.")]}
k = 0
for n, ls in caps.items():
    for a, b, txt in ls:
        k += 1
        body.append(f'<div id="cp{k}" class="clip capc" data-start="{t(n,a)}" data-duration="{round(b-a,2)}" data-track-index="5"><div class="cap">{e(txt)}</div></div>')
for n in range(1, 9): body.append(f'<audio id="nar{n}" src="assets/n{n}.mp3" data-start="{A[n]}" data-duration="{D[n]}" data-track-index="{10+n}" data-volume="1"></audio>')

css = '''
*{box-sizing:border-box}body{margin:0;background:#0f0d0b;color:#eae7e2;font-family:"Onest",sans-serif}
#root{position:relative;width:100%;height:100%;overflow:hidden;background:#0f0d0b}
.clip{position:absolute;inset:0}.beat{position:absolute;inset:0;padding:84px 110px 150px}.pad{position:absolute;inset:0;padding:96px 110px 150px}
.center{display:flex;align-items:center;justify-content:center}.col{flex-direction:column;gap:40px}.colc{display:flex;flex-direction:column;align-items:center;gap:56px}
h1,h2,h3{font-family:"Syne",sans-serif;font-weight:700;letter-spacing:-.025em;margin:0;line-height:1.08}
h1{font-size:116px;white-space:nowrap}h1 span{display:block}h2{font-size:62px}h3{font-size:40px}p{margin:0}small{font-size:28px;color:#a9a49e}
.mono{font-family:"JetBrains Mono",monospace;font-weight:500}.rust{color:#df784e}.ok{color:#75d78d}.bad{color:#ff7f6c}.dim{color:#a9a49e}
.sub,.src{font-size:32px;color:#c9c4bd;margin-top:16px}
.shot{overflow:hidden;background:#fff;border:1px solid #3a3632}.shot img{display:block;width:100%}#cl{width:1100px;background:#000}
.move{font-size:76px;display:flex;gap:34px;align-items:center}.move i{font-style:normal}.move b{font-weight:500}
.two{display:grid;grid-template-columns:1fr 1fr;gap:44px;margin-top:36px}figure{margin:0}figcaption{display:flex;justify-content:space-between;font-size:38px;margin-bottom:14px}figcaption b,figcaption strong{font-weight:500}figcaption strong{display:block}
.log{margin-top:34px;border:1px solid #ff7f6c;background:#1d1210;padding:22px 28px;font-size:36px}.log small{display:block;font-family:"Onest";margin-bottom:6px}.log em{font-style:normal;color:#ff7f6c;background:linear-gradient(#ff7f6c,#ff7f6c) left bottom/100% 5px no-repeat;padding-bottom:6px}
.nums{display:grid;grid-template-columns:1fr 1fr;gap:60px}.nums div{display:flex;flex-direction:column;gap:8px}.nums b{font-family:"Syne";font-weight:700;font-size:150px;line-height:1}.nums span{font-size:38px}
#fk{margin-top:52px}.forks{display:grid;grid-template-columns:repeat(4,1fr);gap:18px;margin:26px 0 18px}.fork{border:2px solid #3a3632;background:#181512;padding:20px 22px;height:120px}.fork b{display:block;font-weight:500;font-size:32px}.fork span{font-size:28px;color:#c9c4bd}.f1 span{color:#ff7f6c}.f2{border-color:#4f8f5f}.f2 span{color:#75d78d}
#lk{width:560px;height:111px}.flow{display:flex;align-items:center;gap:30px}.tile{width:300px;height:400px;border:1px solid #3a3632;background:#181512;padding:34px 24px;display:flex;flex-direction:column;align-items:center;text-align:center}.tile>img,.lite{width:120px;height:120px}.lite{background:#f5f1eb;padding:16px;margin-bottom:0}.lite img{width:88px;height:88px}.tile b{font-weight:500;font-size:36px;margin-top:26px}.tile span{font-size:28px;color:#a9a49e}.tile p{font-size:32px;color:#c9c4bd;margin-top:auto}
.keys{display:grid;grid-template-columns:auto auto;gap:18px 20px;border:2px solid #df784e;padding:24px 26px 26px}.keys h3{grid-column:1/-1}.keys .tile{height:350px}.ar{font-size:72px;color:#a9a49e}
.led{margin-top:44px;display:flex;flex-direction:column;gap:16px}.lr{display:flex;gap:34px;align-items:center;font-size:35px;border:1px solid #3a3632;background:#181512;padding:20px 26px;height:92px;white-space:nowrap}.lr small{width:64px}.lr b{font-weight:500;width:440px}.ck{margin-left:auto}
.scout{color:#5b9ddf}.canary{color:#c3972a}.diag{color:#b576c3}.mig{color:#df784e}.ver{color:#35afc9}
.hand{display:flex;gap:28px;align-items:center;margin-top:36px}.card{border:1px solid #3a3632;background:#181512;padding:26px 30px;display:flex;flex-direction:column;gap:12px}.card b{font-weight:500;font-size:46px}.card p{font-size:34px;line-height:1.35}.card strong{font-weight:500;font-size:36px;display:block}.card small i{font-style:normal;margin-left:18px}.hand .card{height:290px;width:560px}.hand .wide{flex:1}.full{margin-top:28px}
.diff{font-size:42px;line-height:1.5}.del{color:#ff7f6c}.add{color:#75d78d}
.jobs .card{gap:34px;padding:52px 48px}.jobs p{display:flex;justify-content:space-between;font-size:48px}.card.x,.jobs strong{font-size:48px}
.lr2{display:grid;grid-template-columns:1100px 1fr;gap:60px;height:100%}.page{width:1100px;height:810px;overflow:hidden;background:#fff}.page img{display:block;width:1100px}.nine{position:relative}.nine img{width:1100px}.mk{position:absolute;left:968px;top:110px;width:126px;height:42px;border:4px solid #d93f2b}.mk.g{top:156px;border-color:#1a7f37}.ph{height:126px;overflow:hidden;border-bottom:8px solid #0f0d0b}.pb{height:684px;overflow:hidden}
.side{display:flex;flex-direction:column;gap:28px;padding-top:6px}.side h2{font-size:54px}.side .sub{margin:-14px 0 0;font-size:30px}.row{border-top:1px solid #3a3632;padding-top:20px;display:flex;flex-direction:column;gap:6px}.row span{font-size:28px;color:#a9a49e}.row strong{font-weight:500;font-size:46px}.row .sm{font-size:36px}
.vbox{position:absolute;overflow:hidden;border:1px solid #3a3632;background:#0c0c0c}video{display:block}#v5,#v7{transform-origin:0 100%}#v6{transform-origin:0 0}
.score{position:absolute;right:110px;top:84px;display:flex;gap:44px}.score b{font-family:"Syne";font-weight:700;font-size:62px;line-height:1.08}
.tagline{font-size:32px;color:#c9c4bd;margin-top:10px}.spec pre{margin:0;font-size:32px;line-height:1.42;color:#eae7e2}
.grs{margin-top:36px;display:flex;flex-direction:column;gap:12px}.gr{display:grid;grid-template-columns:170px 220px 1fr 460px;align-items:center;font-size:36px;border:1px solid #3a3632;background:#181512;padding:0 28px;height:86px}.gr b,.gr strong{font-weight:500}.gr i{font-style:normal}
.plug{margin-top:26px;gap:12px}.plug .lr{height:80px}.plug .lr b{width:320px}.cut{display:flex;align-items:center;gap:28px;height:80px;font-size:44px}.cut i{flex:1;height:4px;background:#ff7f6c;transform-origin:left}.cut strong{font-weight:500}
#sk{margin-top:22px}.chips{display:flex;flex-wrap:wrap;gap:10px;margin-top:14px}.chip{font-size:28px;color:#a9a49e;border:1px solid #3a3632;padding:7px 14px}.chip b{font-weight:500;color:#75d78d;margin-left:9px}
#rp{position:absolute;inset:0;background:#f5f1eb;overflow:hidden}#rep{display:block;width:1920px;height:1200px;transform-origin:0 0}
#endc{position:absolute;inset:0;background:#0f0d0b;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:40px}#endc img{width:900px;height:178px}#endc p{font-size:50px}.url{font-size:50px;color:#df784e}.cmd{font-size:36px;color:#c9c4bd}
.tag{position:absolute;right:110px;top:176px;font-size:28px;border:2px solid #a9a49e;padding:6px 18px;background:repeating-linear-gradient(135deg,#0f0d0b 0 9px,#2b2825 9px 12px)}
.capc{display:flex;align-items:flex-end;justify-content:center;padding-bottom:40px}.cap{font-size:36px;background:#0f0d0b;color:#f5f1eb;padding:10px 26px;border:1px solid #3a3632}
.hl{position:absolute;left:100px;top:514px;width:1720px;height:134px;border:4px solid #df784e}
'''
doc = f'''<!doctype html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=1920, height=1080"><title>Brownout CI demo</title>
<link href="https://fonts.googleapis.com/css2?family=Syne:wght@700&family=Onest:wght@400;500&family=JetBrains+Mono:wght@500&display=swap" rel="stylesheet">
<script src="assets/gsap.min.js"></script><style>{css}</style></head><body>
<div id="root" data-composition-id="main" data-start="0" data-width="1920" data-height="1080" data-duration="{END}">
{chr(10).join(body)}
</div><script>
const tl=gsap.timeline({{paused:true}});
{chr(10).join(tl)}
window.__timelines["main"]=tl;
</script></body></html>'''
io.open("film/index.html", "w", encoding="utf8", newline="\n").write(doc)
print(len(doc))
