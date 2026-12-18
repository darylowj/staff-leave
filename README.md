# Staff Leave

Leave and sick-day app for Neueplas and Unip staff. Plain HTML/JS PWA served by GitHub Pages; data lives in a Supabase (free plan) database.

## Setup
1. In Supabase: SQL Editor → New query → paste `supabase/setup.sql` → Run. It is safe to run again after updates.
2. Put the Project URL and publishable key in `config.js`.
3. GitHub Pages: Settings → Pages → Deploy from branch `main`, folder `/ (root)`.
4. Open the site, choose "Management sign in", and create the first owner (MG-01).

Only the publishable (anon) key belongs in `config.js`. Never commit the secret / service_role key or the database password.

## Local testing
`dev/` has a static server with a `/rest/v1` proxy to a local PostgREST; `tests/api.test.mjs` (node:test) and `tests/ui.mjs` (Playwright) run against it.

## Backups
The free plan has no automatic backups. Owners download a backup from Account → Download backup; do this weekly.
