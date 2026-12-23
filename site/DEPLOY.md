# Deploying the page

The page is a static folder, hosted in a public Google Cloud Storage bucket:
https://storage.googleapis.com/brownout-ci-site/index.html

To publish a new version after `python brand/tools/site.py ...` has rebuilt `site/`:

```bash
cd site
gcloud storage cp index.html base.css tokens.css favicon.svg social-preview.png gs://brownout-ci-site/ --cache-control="public, max-age=300"
gcloud storage cp -r shots sponsors gs://brownout-ci-site/ --cache-control="public, max-age=300"
```

The bucket was created once with uniform access and read access for `allUsers` (`roles/storage.objectViewer`). Nothing on the page needs a server.
