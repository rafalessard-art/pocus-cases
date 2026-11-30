#!/bin/bash
# Provision the SEPARATE Canadian review database (WP4B). Run on the Mac, only after the owner has
# approved this step. It never touches the US development project.
#
#   bash scripts/review/provision.sh <review-project-ref>
#
# Steps (each shown before it runs; stops at the first problem):
#   1. checks: the reference is not the US project; the connection string is that project's
#      Canada (Central) session pooler; the database password works
#   2. migrations with `supabase db push` (records history; no seed, no copy of any other database)
#   3. settings row: environment 'review', demonstration access on, admin MFA not yet required
#   4. owner invitation (email typed here, not stored) so the owner's account can be created
#   5. fictional content: people, blocks, DEMO exam with simulator loops (MP4), synthetic evidence files
#   6. release check, setup stage (content-free)
# The Edge Function, Auth settings and the owner's account are separate steps in
# docs/exam-platform/REVIEW_ENVIRONMENT.md. Credentials are typed into hidden prompts and never written down.
set -euo pipefail
SELF_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SELF_DIR/../.."
if command -v brew >/dev/null && [ -d "$(brew --prefix node@22 2>/dev/null)/bin" ]; then
  export PATH="$(brew --prefix node@22)/bin:$PATH"
fi
REF=${1:-}
US=ngnggoekezucadlwiomp
case "$REF" in ''|*[!a-z0-9]*) echo "Usage: bash scripts/review/provision.sh <review-project-ref>"; exit 2;; esac
[ ${#REF} -eq 20 ] || { echo "Not a project reference: $REF"; exit 2; }
[ "$REF" != "$US" ] || { echo "ABORT: that is the US development project. The review environment is a separate project."; exit 1; }
git diff --quiet && git diff --cached --quiet || { echo "ABORT: uncommitted changes; provision from a committed, tested version."; exit 1; }
echo "Review project: $REF · repository version: $(git rev-parse --abbrev-ref HEAD)@$(git rev-parse --short HEAD)"

echo "1) In Supabase: the REVIEW project → Connect → Session pooler. Paste the connection string"
echo "   (it shows [YOUR-PASSWORD] where the password goes):"
read -r POOL
case "$POOL" in
  postgresql://postgres.$REF:\[YOUR-PASSWORD\]@aws-*-ca-central-1.pooler.supabase.com:5432/postgres*) ;;
  *) echo "ABORT: not the Canada (Central) session-pooler string for project $REF."; exit 1;;
esac
for try in 1 2 3; do
  read -rs -p "2) Review database password (hidden): " PW; echo
  [ -n "$PW" ] || continue
  ENC=$(PW="$PW" node -e 'process.stdout.write(encodeURIComponent(process.env.PW))')
  DBURL="${POOL/\[YOUR-PASSWORD\]/$ENC}"; unset PW ENC
  if DB_URL="$DBURL" node -e '
    const pg = require("pg");
    const c = new pg.Client({ connectionString: process.env.DB_URL, ssl: { rejectUnauthorized: false } });
    c.connect().then(() => c.query("select 1")).then(() => c.end()).then(() => process.exit(0), (e) => { console.error("   " + (/password/i.test(e.message) ? "password not accepted" : e.message)); process.exit(1); });
  '; then echo "   password accepted"; break; fi
  DBURL=""
done
[ -n "${DBURL:-}" ] || { echo "Stopped: password not accepted."; exit 1; }
export DBURL

existing=$(DB_URL="$DBURL" node -e '
  const pg = require("pg"); const c = new pg.Client({ connectionString: process.env.DB_URL, ssl: { rejectUnauthorized: false } });
  c.connect().then(() => c.query("select (select count(*) from information_schema.tables where table_schema = $$public$$)::int as t")).then((r) => { console.log(r.rows[0].t); return c.end(); });')
echo "   tables already in public: $existing"
read -r -p "Apply the portal migrations to the REVIEW project now? [y/N] " a; [ "$a" = y ] || [ "$a" = Y ] || { echo "Nothing done."; exit 0; }

echo "→ 2. migrations (supabase db push, recorded in the migration history)…"
supabase db push --db-url "$DBURL"

echo "→ 3. settings: review environment, demonstration access on, admin MFA not yet required…"
DB_URL="$DBURL" node -e '
  const pg = require("pg"); const c = new pg.Client({ connectionString: process.env.DB_URL, ssl: { rejectUnauthorized: false } });
  (async () => {
    await c.connect();
    await c.query(`insert into public.deployment_settings (environment, demo_access_enabled, admin_mfa_required) values ($$review$$, true, false) on conflict (id) do nothing`);
    const s = (await c.query(`select environment from public.deployment_settings`)).rows[0];
    await c.end();
    if (s.environment !== "review") { console.error(`ABORT: this database is set up as ${s.environment}`); process.exit(1); }
    console.log("   environment: review");
  })().catch((e) => { console.error(e.message); process.exit(1); });'

echo "→ 4. owner invitation (lets you create your own account in the dashboard; not stored here)"
read -r -p "   Your email for the review portal (ideally the one you sign in to Supabase with): " OWNER_EMAIL
read -r -p "   Your name as shown in the portal: " OWNER_NAME
OWNER_EMAIL="$OWNER_EMAIL" OWNER_NAME="$OWNER_NAME" DB_URL="$DBURL" node -e '
  const pg = require("pg"); const c = new pg.Client({ connectionString: process.env.DB_URL, ssl: { rejectUnauthorized: false } });
  (async () => {
    await c.connect();
    await c.query(`insert into public.invitations (email, full_name, role) values (lower($1), $2, $$admin$$) on conflict (email) do nothing`, [process.env.OWNER_EMAIL.trim(), process.env.OWNER_NAME.trim()]);
    await c.end(); console.log("   owner invitation recorded");
  })().catch((e) => { console.error(e.message); process.exit(1); });'
unset OWNER_EMAIL OWNER_NAME

echo "→ 5. fictional content and synthetic files"
read -rs -p "   Review project secret key (Project Settings → API Keys; hidden): " SK; echo
[ -n "$SK" ] || { echo "The secret key is needed to upload the synthetic files."; exit 1; }
REVIEW_PROJECT_REF="$REF" DATABASE_URL="$DBURL" STORAGE_URL="https://$REF.supabase.co" SERVICE_ROLE_KEY="$SK" node scripts/demo-fixtures.mjs
unset SK

echo "→ 6. release check (setup stage)"
mkdir -p .wp4
REVIEW_PROJECT_REF="$REF" DATABASE_URL="$DBURL" node scripts/review/release-check.mjs --stage=setup | tee ".wp4/review-release-check-setup-$(date +%Y-%m-%d-%H%M).txt"
unset DBURL
echo
echo "Next: docs/exam-platform/REVIEW_ENVIRONMENT.md, section 'After provisioning' (Auth settings, Edge Function, your account and authenticators)."
