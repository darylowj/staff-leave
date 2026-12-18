#!/bin/sh
# Rebuild the local test database from supabase/setup.sql (local testing only).
set -e
cd "$(dirname "$0")/.."
sudo -u postgres psql -q -d leave -c "drop schema if exists app cascade;" >/dev/null 2>&1
for f in $(sudo -u postgres psql -At -d leave -c "select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'"); do
  sudo -u postgres psql -q -d leave -c "drop function if exists $f cascade;" >/dev/null
done
sudo -u postgres psql -v ON_ERROR_STOP=1 -q -d leave -f supabase/setup.sql >/dev/null 2>&1
sudo -u postgres psql -q -d leave -c "notify pgrst, 'reload schema';" >/dev/null
