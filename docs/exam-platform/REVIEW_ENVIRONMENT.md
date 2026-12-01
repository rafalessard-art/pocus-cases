# Reviewer environment (WP4B): set-up and release runbook

A **separate**, representative demonstration of the portal for the two program administrators. It holds the real POCUS curriculum, learning cases and post-test, with fictional residents and their records. Access is read-only, and contextual feedback is the only thing a reviewer can save. This page contains no keys, links, project references or access codes; those stay with the owner.

**Status:** prepared, not created. Scope revised Nov 30, 2026: the real post-test is included. Each hosted step below needs the owner's approval of that specific action first.

## What it is

| | |
|---|---|
| Database | A new Supabase **Free** project in **Canada (Central)**, the account's second free project. It is built from the migrations with `supabase db push`, so its history is recorded. **The US database is never copied.** |
| Portal | The existing Vercel project, branch **`review`**: a Preview deployment behind Vercel Authentication, with variables scoped to that branch only. It includes the public learning cases and simulator. |
| Reviewer access | A name and the shared demonstration code. Each person gets an independent, read-only identity (see [DEMO_ACCESS.md](DEMO_ACCESS.md)). No email, no MFA, no administrator account. |
| Educational content | The POCUS curriculum and learning cases, and **the POCUS post-test**: its questions, answer keys and explanations, plus the de-identified, authorized ultrasound images and loops it uses. It is brought in by a selective export/import (below), as a **draft** marked reviewer-visible. The synthetic DEMO exam stays alongside it. |
| Fictional records | Residents, faculty, blocks, scans, evidence, EPA reviews, observations and ITERs (`scripts/demo-fixtures.mjs`). |
| Never in it | Real learners or their records, existing sign-in accounts, invitations for real people, private documents, backups, faculty review notes on questions, media whose authorization or provenance is unresolved, and the questions that use those media (listed for the owner's decision). |

## What the administrators can do

- **Resident perspective:** a fictional resident's requirements, scan logbook, evidence and examinations.
- **Sit the post-test (or the DEMO exam) in the real exam player:**
  - the timer, navigator, flags and review screen, then the real result view with every answer and explanation;
  - **nothing is recorded**: no attempt, response or score is stored (`rehearse_exam` is a read-only function);
  - the result notes what residents would see under the exam's feedback policy.
- **Faculty perspective:** block overviews, evidence review, scan attestation, EPA verification and ITER drafting for fictional blocks, plus exam results for the fictional residents' attempts on the DEMO exam.
- **Admin perspective:** examination set-up, the question bank and the media library for the post-test and the DEMO exam (read-only), people and rotation settings.
- **Feedback:** the only write.

## Fail-closed controls

1. **Build guard** (`scripts/build-site.mjs`). A `review` build stops unless:
   - its branch-scoped variables are set;
   - its URL and key are a hosted project's and **not** the US project's;
   - demonstration sign-in is on;
   - it is a Preview deployment.
2. **Runtime check** (`portal/src/lib/environment.ts`). After sign-in the database must report `review`. Otherwise the person is signed out and nothing is shown.
3. **Database settings.** `deployment_settings.environment = 'review'`, demonstration access on, and administrator MFA required once the owner has two authenticators. These are set by SQL only.
4. **Release check** (`scripts/review/release-check.mjs`, read-only, content-free). With `--manifest=<bundle>/MANIFEST.json` it confirms:
   - the post-test is present and reviewer-visible, with every item, every answer key, every authorized medium (checksums as exported) and every stored file;
   - there are no other exams or media beyond it and the fictional DEMO;
   - there are no questions or keys outside reviewer-visible exams;
   - there are no real people, every stored file is accounted for, there are no broken media references and no identifier-like text in the exam content.

## Bringing in the post-test (selective export/import)

Both steps run on the Mac. The bundle lives only in the encrypted image. The source is the **encrypted, restore-verified backup**, not the US project. Take a fresh backup first (`bash scripts/ops/backup-hosted.sh`, read-only) if the exam has changed since.

1. **Export:** `bash scripts/review/export.sh`.
   - It restores the newest backup into the disposable localhost-only stack and lists the exams.
   - It exports the one you choose into `/Volumes/POCUS-Backups/review-content/<date>/`, then removes the stack.
   - It **includes** the exam version (newest draft, otherwise newest), its questions, keys, explanations and media files, and the course's domains, objectives and curriculum entries.
   - It **excludes, with a reason**:
     - media that are not authorized, not de-identified, archived, not uploaded, missing or changed in the backup, or listed in `review-content/exclusions.json` (for example, unresolved provenance), together with the questions that use them;
     - questions whose text looks like an identifier (the `assert_no_identifiers` patterns), or that have no key.
   - It **removes** every author and blanks faculty review notes.
   - **Video:** videos that are not Apple-compatible H.264 are reported. With ffmpeg installed (`brew install ffmpeg`, free), they are re-encoded at visually lossless quality (CRF 16, same size and frame rate). H.264 files are copied untouched.
   - **Not grounds for exclusion on their own:** an empty licence field, another institution as the origin, or a photograph of a person. The export excludes only on the reasons above, plus anything you list yourself.
   - **Corrections:** the same file's `corrections` replaces a medium's text fields (title, description, source, attribution, licence) **in the review copy only**, for example to drop an archive clip number from a description. The US portal is not changed.
   - `DECISIONS.txt` (keys, positions and reasons only) lists what was left out and any corrections applied, so you can decide: correct the text, authorize the asset, replace it, or leave the question out. Edit the file and run again; every run is a new bundle.
2. **Import:** `bash scripts/review/import.sh <review-project-ref> <bundle>`, after your review account exists.
   - It keeps every id and relationship (question → version → key → media version → file).
   - It re-maps the course, makes you the author, and imports the exam **as a draft**. Publishing the real exam, even to fictional residents, is a separate decision.
   - It uploads each file and reads it back (checksum must match), then marks the exam and its media reviewer-visible. The database refuses to show media that are not authorized and de-identified.
   - It verifies everything and rolls back the rows on any failure. Re-running is safe.
   - It ends with the release check against the bundle's manifest.

## Provisioning (one approval per step)

| Step | What | Who does it |
|---|---|---|
| A1 | Create the Supabase project, **Canada (Central)**, Free. Then reset its database password in the dashboard and save it in your password manager. | Claude through the Supabase connector (the cost confirmation shows $0); you reset the password |
| A2 | `bash scripts/review/provision.sh <ref>`: migrations, settings, owner invitation, fictional content, release check (setup stage) | You, one command (database password typed by you) |
| A3 | Auth settings: email only; sign-ups **off**; Before User Created hook → `public.hook_before_user_created`; anonymous, phone and OAuth off; minimum password 12; TOTP on; Site URL and the only redirect URL = the `review` branch address. Then your account: Authentication → Users → Add user (your invited email, a password from your password manager, auto-confirm). | Claude in the browser for the settings; you for the password |
| A4 | Edge Function `demo-redeem` (JWT verification off, as designed), and the secret `DEMO_ALLOWED_ORIGINS` = the `review` branch address | Claude through the Supabase connector |
| A5 | Branch `review` at the release candidate. Preview variables **scoped to `review`**: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` (the review project's *publishable* key), `VITE_DEMO_ACCESS=true`, `VITE_EXPECTED_ENVIRONMENT=review`. Confirm the build log line "review build: environment checks passed". | Claude through git and the Vercel connector |
| A6 | Import the post-test: `bash scripts/review/import.sh <ref> <bundle>` | You, one command |
| A6b | Fictional results on the post-test (review copy only, owner-approved Dec 1, 2026): run `scripts/review/post-test-results.sql` against the review database (one transaction; it refuses anything but a `review` database). This publishes the review copy, removes the DEMO exam and gives three fictional residents attempts. | Claude through the Supabase connector |
| — | Your authenticators: sign in to the review portal and add an authenticator and a **backup** authenticator (Account → Security). Then `update public.deployment_settings set admin_mfa_required = true;` and run `bash scripts/review/release-check.sh <ref>` (release stage, against the newest bundle's manifest); it must PASS. | You (phone); Claude can run the SQL step through the connector |
| WP4C | Hosted acceptance on that exact deployment | Together |
| WP5 | The one Shareable Link for `review`, and the demonstration code; send them separately | You only |

Claude never types passwords, secret keys or codes. Those stay in Terminal prompts and your password manager.

## Owner security and recovery (no email service needed)

- **Sign-in:** password plus an authenticator app. With `admin_mfa_required` on, the database refuses every administrator privilege below `aal2`. Reviewers are unaffected: they have no administrator rights to protect.
- **Lost phone:** use the backup authenticator, remove the lost one and add a new one.
- **Forgotten password:** it is in your password manager. Changing it in the portal sends an emailed code. Supabase's built-in sender delivers only to members of your Supabase organization, so use that email for your review account.
- **Locked out (break-glass):** in the Supabase dashboard, open the SQL editor:
  1. `delete from auth.mfa_factors where user_id = (select id from auth.users where email = '…');`
  2. Set `admin_mfa_required = false`.
  3. Sign in with your password and re-enrol two authenticators.
  4. Set `admin_mfa_required = true` again.

  Rehearsed once during acceptance.
- **The platform accounts matter most.** Supabase, Vercel and GitHub (and the email behind them) bypass everything above, and each needs MFA.

## Access risk with the real post-test

Anyone holding **both** the Shareable Link and the demonstration code can read the post-test and its answer keys. Keep:
- the code's validity short (the length of the review);
- each reviewer's session visible in Admin → Demonstration access;
- the link and the code sent separately.

When the review ends, revoke the code and the link. To stop at once:
- in SQL, `update public.deployment_settings set demo_access_enabled = false;` ends every reviewer session at its next request;
- pausing the project stops everything.

## Releases and resets

- **Update the review build:** move the `review` branch to a newer tested commit. Migrations go in with `supabase db push`, rehearsed locally first. Fixtures and the import are idempotent and never delete anything.
- **Never reset the review database.** Feedback, access grants and codes must survive releases. Compare the release check's counts before and after.
- **Backups:** the content can be rebuilt from the repository and the encrypted bundle. Only feedback and access records are unique, so back up with `bash scripts/ops/backup-hosted.sh <review-project-ref>`, and export the feedback inbox, before each release.
