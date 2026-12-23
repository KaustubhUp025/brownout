# Brownout CI site

Static files, no build step. Open `index.html`.

- Every number comes from the run files of the night `20261222T142613Z-4597` (`runs/2026-12-22/`, from PR #49), git history, or GitHub check runs. Each one links to its source.
- Regenerate with `python brand/tools/site.py brand/concept/index.html <folder with the night's run files> site`.
- `shots/` holds crops of public GitHub pages, captured on 2026-12-23.
- Deploy: Google Cloud, after the user approves. See `DEPLOY.md` (to come).
