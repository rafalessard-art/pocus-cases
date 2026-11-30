# Reviewer environment (WP4B): set-up and release runbook

A **separate** demonstration of the portal for program administrators: read-only, fictional data only, contextual feedback. It contains no keys, links, project references or access codes; those stay with the owner.

**Status:** prepared, not created. Each hosted step below needs the owner's approval of that specific action first.

## What it is

| | |
|---|---|
| Database | A new Supabase **Free** project in **Canada (Central)** (the account's second free project). Built from the migrations with `supabase db push`, so its history is recorded. **Nothing is copied from the US development project.** |
| Portal | The existing Vercel project, branch **`review`**: a Preview deployment behind Vercel Authentication. Its variables are scoped to that branch only. |
| Reviewer access | Name + shared demonstration code. Each person gets an independent, read-only identity (see [DEMO_ACCESS.md](DEMO_ACCESS.md)). No email, no administrator account. |
| Content | Only fictional people and blocks, the DEMO exam (6 synthetic questions, 2 simulator loops as H.264 MP4) and synthetic evidence files, all created by `scripts/demo-fixtures.mjs` from files in this repository. |
| Never in it | The departmental examination, its answer keys or notes, any clinical or uncertain-provenance media, real learners, invitations for real people, backups. |

## Fail-closed controls

1. **Build guard** (`scripts/build-site.mjs`). A build of the `review` branch (or any build declaring `VITE_EXPECTED_ENVIRONMENT=review`) stops unless:
   - its variables are the branch-scoped review values;
   - the database URL is a hosted Supabase project and **not** the US development project;
   - demonstration sign-in is on;
   - it is a Preview deployment, never Production.
2. **Runtime check** (`portal/src/lib/environment.ts`). After sign-in, the database reports its own environment. A review build connected to anything other than a `review` database signs the person out and shows nothing. An older or unrelated database can't report an environment, so it fails too.
3. **Database settings.** `deployment_settings.environment = 'review'`, and demonstration access is on. Administrator MFA is required once the owner has enrolled two authenticators. These are set only through SQL, never through the API, and demonstration access can never be enabled in a production database.
4. **Release check** (`scripts/review/release-check.mjs`), read-only and content-free. It checks:
   - the region and project;
   - the settings and the migration history;
   - that there are only fictional people, reviewer identities and one owner, and that the owner has two verified authenticators;
   - that there are only fictional blocks and reviewer-visible exams, and no questions or keys outside the DEMO exam;
   - that all media are reviewer-visible and every stored file is accounted for.

   It also counts feedback and access records so they can be compared before and after a release.

## Provisioning (owner, after approval)

1. **Create the project.** In Supabase, New project → organization (Free) → region **Canada (Central)**. Generate the database password and save it in your password manager. Screenshot the region.
2. **Database and content:** `bash scripts/review/provision.sh <review-project-ref>`.
   - It refuses the US project, and any connection string that is not that project's Canada (Central) session pooler.
   - It applies the migrations and writes the settings row.
   - It records your owner invitation. Your email is typed at the prompt and not stored.
   - It loads the fictional content and uploads the synthetic files.
   - It ends with the release check at setup stage.
3. **Auth settings** (dashboard):
   - **Sign In / Providers:** email only. "Allow new users to sign up" **off** (reviewer identities and your account are created through the admin API, which this does not affect). Anonymous sign-ins off. Phone and all OAuth providers off.
   - **Hooks:** Before User Created → Postgres function `public.hook_before_user_created` (invitation-only; on the Free plan).
   - **Passwords:** minimum 12 characters.
   - **Multi-Factor:** TOTP enrolment and verification on.
   - **URL Configuration:** Site URL and the only redirect URL are the `review` branch address.
   - Custom SMTP isn't needed: reviewers receive no email, and owner recovery doesn't depend on it (see below).
4. **Edge Function:**
   - `supabase functions deploy demo-redeem --project-ref <ref> --no-verify-jwt`
   - `supabase secrets set DEMO_ALLOWED_ORIGINS=<review branch address> --project-ref <ref>`
5. **Your account:**
   - In the dashboard: Authentication → Users → Add user, with your invited email and a password from your password manager. Tick auto-confirm.
   - Sign in to the review portal. Under Account → Security, add an authenticator, then a **second (backup)** authenticator.
   - In the SQL editor: `update public.deployment_settings set admin_mfa_required = true;`
   - Sign out and back in with an authenticator.
   - Run the release check with `--stage=release`. It must say PASS.
6. **Vercel:**
   - Create the branch `review` from the release-candidate commit.
   - Add Preview variables **scoped to the branch `review`**: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` (the review project's *publishable* key, under this name so it overrides the committed `.env.production`), `VITE_DEMO_ACCESS=true`, `VITE_EXPECTED_ENVIRONMENT=review`.
   - Confirm in the build log: "review build: environment checks passed". Deployment protection stays on.
7. **Acceptance (WP4C)** on that exact deployment.
8. **Access (WP5, owner only):** create the one Shareable Link for the `review` branch, and issue the demonstration code. Send them separately.

## Owner security and recovery (no email service needed)

- **Sign-in:** password + authenticator app. The database refuses every administrator privilege below `aal2`.
- **Lost phone:** sign in with the backup authenticator, remove the lost one and enrol a new one.
- **Forgotten password:** it is in your password manager. Changing it in the portal asks for an emailed code. Supabase's built-in sender delivers only to members of your Supabase organization, so use that email for your review account.
- **Locked out entirely (break-glass):** in the Supabase dashboard, which is protected by your Supabase account and its own MFA, open the SQL editor:
  1. Remove your authenticators: `delete from auth.mfa_factors where user_id = (select id from auth.users where email = '…');`
  2. Set `admin_mfa_required = false`.
  3. Sign in with your password and re-enrol two authenticators.
  4. Set `admin_mfa_required = true` again.

  Rehearsed once during acceptance.
- **This is why the platform accounts matter most.** Supabase, Vercel and GitHub (and the email account behind them) can bypass everything above. Each needs MFA on.

## Releases and resets

- **Update the review build:** move the `review` branch to a newer tested commit. Migrations go in with `supabase db push`, and are rehearsed locally first. The fixture loader is idempotent and never deletes anything.
- **Never reset the review database.** Feedback, access grants and codes must survive every release. Compare the release check's counts before and after.
- **Backups:** the content can be rebuilt from this repository. Only feedback and access records are unique, so back up with `bash scripts/ops/backup-hosted.sh <review-project-ref>`, and export the feedback inbox, before each release.
- **Stop reviewer access at once:**
  - in SQL, `update public.deployment_settings set demo_access_enabled = false;` ends every reviewer session at its next request;
  - revoke the Shareable Link;
  - pausing the project stops everything.
