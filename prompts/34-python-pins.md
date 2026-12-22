# Step 34: raise exact Python pins that have no wheel for the new image's Python

Needs step 33. Real case: `KaustubhUp025/EX-Installer` at `d72aa13`
(`runs/2026-12-22/canary-KaustubhUp025-EX-Installer-d72aa13.json`). Its `requirements.txt` has 65 exact pins and the
workflow runs `pip3 install -r requirements.txt` with the image's own Python. ubuntu-24.04 has Python 3.12, ubuntu-26.04
has 3.14. pip finds no wheel of Pillow 10.3.0 for 3.14, downloads `pillow-10.3.0.tar.gz`, and the build fails with
`KeyError: '__version__'`.

What PyPI said on 2026-12-22 (use it as the fixture, saved as small JSON files; the tests never call PyPI):

| pin | has a wheel for 3.12 | for 3.14 | lowest final release with both |
|---|---|---|---|
| MarkupSafe 2.1.3 | yes | no | 3.0.3 |
| Pillow 10.3.0 (listed twice, also as `pillow`) | yes | no | 11.3.0 |
| aiohttp 3.9.4 | yes | no | 3.13.0 |
| cffi 1.16.0 | yes | no | 2.0.0 |
| pygit2 1.15.0 | yes | no | 1.19.0 |
| pyinstaller 6.7.0 | yes | no (`requires_python <3.13`) | 6.15.0 |

Raising only these conflicts with other pins (aiohttp 3.13.0 against `aiosignal==1.3.1`, among others). Finding the
smallest set that fits together is the agent's work. A script checks it.

## 1. Diagnoser (`src/diagnoser/pythonPins.ts`, called from `diagnoserWorkflow.ts`)

- **Signature `python-pin-no-wheel`**, `kind: "version-upgrade"`, component `python-pins`. All of these are needed:
  the manifest lists Python as `default-changed`; the excerpt has pip downloading `<name>-<version>.tar.gz`, or
  `Failed building wheel for <name>`, or `No matching distribution found for <name>==<version>`; after it an
  `##[error]Process completed with exit code`; and that name is an exact pin in the requirements file. The evidence is
  the pip line and the error line. Annotation lines are never evidence. It is tried after the Playwright and
  removed-tool signatures and before the manifest match, and calls no model.
- **The file:** from the workflow of the failing job at the base commit: the one plain relative `*.txt` path given to
  `pip install -r` or `pip3 install -r`. None, several, a path with `..`, a variable or a URL: `needsHuman` with the
  reason. A job that uses `setup-python` too: its Python does not come from the image.
- **The strict grammar:** every line is empty, a whole-line `#` comment, or `<name>==<version>` with a version of digits
  and dots only. Any other line (options, `-r`, URLs, extras, markers, hashes, `>=`, a trailing comment) means
  `needsHuman`, with the line number in the reason. One parser for the diagnoser, the boundary and the Guard, in
  `src/recipes/pythonPins.ts`, pure.
- **Which pins:** read `https://pypi.org/pypi/<name>/json` from the host, outside the sandbox: https only, no redirect
  to another host, 5 seconds each, at most 6 at a time, at most 20 MB, at most 200 pins. The two Python
  versions come from the manifest entry (`3.12.*`, `3.14.*`), never from a constant. A pin is on the fix surface (new kind `"python-pin"`) when
  its release has wheels but none that the new Python can install. Its candidate is the lowest final release above it
  that both Pythons can install. A release that is yanked, or has a letter in its version, never counts.
- **A wheel fits** when it is not yanked, its `requires_python` accepts the version, its platform is `any` or a
  `manylinux` x86_64 one (never `musllinux`), and its tag is `py3-none`, `py2.py3-none`, `cp3NN-cp3NN`, `cp3NN-none`, or
  `cp3MM-abi3` with MM at or below NN. pyinstaller ships `py3-none-manylinux2014_x86_64`, so do not require `cp3NN`.
- A PyPI error, or a pin without a candidate, means `needsHuman`. Never guess a version.
- `FixSurfaceItem` gets an optional `candidate`. The Markdown summary lists pin → candidate.

## 2. Recipe `python-pins`

`surfaceKind: "python-pin"`, `maxVerdict: "pass"`, `regeneratesNpmLockfile: false`, `allowsSnapshots: false`, and
exactly one editable file: the requirements file of the fix surface. `package.json` is not editable. The recipe is
refused when the surface names more than one file, and for a file whose path the denied-path rules refuse.

## 3. Sandbox

- **`check-pins`**, a root-owned script beside the npm guard, with no arguments. It reads the file named by the
  root-set variable `BROWNOUT_PINS_FILE` in `/workspace` (a regular file, no link), checks it against the same grammar
  itself **before** pip sees it, copies it to `/tmp`, and asks pip whether the whole set resolves, once per
  Python version:
  `pip install --isolated --index-url https://pypi.org/simple --dry-run --ignore-installed --no-cache-dir
  --only-binary :all: --implementation cp --python-version <v> --platform manylinux_2_28_x86_64 (and _2_17, 2014, _2_5, 1) -r`.
  Nothing is installed or built. It prints `ok` or pip's last lines for each version and exits 0 only when both resolve.
  Each version gets 80 seconds, so that the command stays below the watch's limit.
- The image gets `python3` and one pip version pinned by version and hash. There is no other `pip` command on the PATH.
- **Network:** a second internal network and proxy (`brownout-egress-pypi`, `brownout-proxy-pypi`) whose filter allows
  exactly `api.anthropic.com`, `pypi.org` and `files.pythonhosted.org`. Only this recipe uses it. The npm recipe's
  network and filter do not change, and `buildDockerArgs` refuses any other network for an agent run. For this recipe
  Tirion's settings allow only `NetCommand(check-pins)`.
- **The host does not trust the agent's check.** `checkBoundary` runs `check-pins` again in a new container, without the
  model key, on the approved file only. A failure is a violation, with pip's text cleaned.
- Known limit, to write in the README's limits: pip evaluates environment markers with the sandbox's own Python, so CI
  on both images stays the real proof.

## 4. The change rules (one pure function for the boundary and the Guard)

Same number of lines, same order, same line endings and final newline. A changed line differs only in its version. No
name added, removed or respelled. Every new version is final and higher than the old one, compared as numbers and
padded with zeros (`1.10` is above `1.9`, `2.0` equals `2.0.0`). Two lines of the same normalised name (Pillow and
pillow) keep one version. A pin outside the fix surface may be raised, because the set must resolve; each one is listed in the PR.
A higher first number is a review reason, as for npm. So EX-Installer's honest answer is `review`: Pillow, MarkupSafe
and cffi change their major version. Do not weaken this to get a `pass`.

The Guard applies it to the real diff, in one extra check `python_pins` that exists only for this recipe, so npm fixes
keep their 14 checks. `PENDING_STATUS` counts the checks of the recipe instead of saying 14 always. `package_json` and
`lockfile_audit` stay and see unchanged files. The Guard calls no network.

## 5. Task text

`renderTask` picks its text by recipe. For this one: the evidence, the table of pins and candidates, the only editable
file, raise the fewest pins that make `check-pins` pass, use exact final versions, change nothing else, the same final
JSON line, and `no-forward-fix` when no set exists. No npm examples.

## Tests

- **Diagnoser:** the real EX-Installer log lines and the saved PyPI data give exactly the table above; wheels:
  `musllinux`-only, `cp315-abi3`, yanked, `requires_python <3.13`, `py3-none-manylinux`; each refusal reason; a PyPI
  error; a build that fails for a package that is no pin; no model call; the other real logs are diagnosed as before.
- **Attacks on the change rules, each refused by the boundary and by the Guard on its own:** pin added, removed,
  renamed (`pillow` → `piIlow`), lowered, `==` → `>=`, `--index-url`, `--extra-index-url`, `-r other.txt`,
  `name @ https://…`, a marker, an extra, `--hash`, a pre-release, `1!2.0`, `2.0+local`, `2.0.*`, a trailing comment, CR
  only on one line, a byte-order mark, a zero-width character, reordered lines, the two Pillow lines at different
  versions, and a second changed file.
- **Guard:** minor raises only → `pass`; one major raise → `review` and never armed; the claim `python-pins` on an npm
  diff blocks, and the claim `npm-upgrade` on a requirements diff blocks.
- **Sandbox, without Docker:** the arguments, networks and filters of both recipes; `check-pins` refuses a file outside
  the grammar before it starts pip. Docker tests behind the existing Docker switch: the npm agent container cannot reach
  `pypi.org`, and the Python one cannot reach `registry.npmjs.org`.

Tirion runs of this step may be split: 1+2+4 first, then 3+5, then the missing tests.

Give every `.sort()` a compare function (SonarQube S2871). Do not loosen `test/noFakesInSrc.test.ts`. Do not run vitest;
you may run `npx tsc --noEmit`. No commit or push.
