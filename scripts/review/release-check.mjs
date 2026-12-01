#!/usr/bin/env node
/**
 * Release check for the reviewer (review) database — read-only, content-free.
 *
 *   DATABASE_URL=… REVIEW_PROJECT_REF=… node scripts/review/release-check.mjs [--stage=setup|release]
 *
 * Confirms the database holds only what reviewers may see and is configured fail-closed:
 *   region and project      Canada (Central) session pooler; never the US development project
 *   settings                environment 'review', demonstration access on, admin MFA required
 *   migration history       every repository migration recorded (built from migrations, not copied)
 *   people                  only fictional people, reviewer identities and ONE owner (with 2 authenticators)
 *   blocks, exams, keys     only fictional blocks and reviewer-visible exams; no other questions or keys
 *   media and files         only reviewer-visible media; every stored file accounted for
 *   records kept            feedback and access records are counted (compare before/after a release)
 * --stage=setup accepts what is expected before the owner has finished enrolling authenticators.
 * Prints counts and PASS/FAIL only: no names, emails, ids or content. Exit code 1 on any FAIL.
 */
import pg from 'pg';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const US_DEVELOPMENT_REF = 'ngnggoekezucadlwiomp';
const stage = (process.argv.find((a) => a.startsWith('--stage=')) ?? '--stage=release').split('=')[1];
// The bundle manifest of the imported examination (scripts/review/export-content.mjs), if any.
const manifestPath = process.argv.find((a) => a.startsWith('--manifest='))?.slice('--manifest='.length);
const manifest = manifestPath ? JSON.parse(readFileSync(manifestPath, 'utf8')) : null;
const FIXTURE_AUTHOR = 'fe000000-0000-4000-a000-000000000001';
const url = process.env.DATABASE_URL;
if (!url) throw new Error('Set DATABASE_URL');
const u = new URL(url);
const local = /^(localhost|127\.0\.0\.1|\[::1\]|::1)$/.test(u.hostname);
const ref = process.env.REVIEW_PROJECT_REF ?? '';

const results = [];
const check = (name, ok, detail, warnOnly = false) => results.push({ name, status: ok ? 'PASS' : warnOnly ? 'WAIT' : 'FAIL', detail });

// ---- where this database is -------------------------------------------------
if (local) {
  check('project and region', true, 'local rehearsal (no region to check)');
} else {
  const user = decodeURIComponent(u.username);
  const okRef = /^[a-z0-9]{20}$/.test(ref) && ref !== US_DEVELOPMENT_REF && user === `postgres.${ref}`;
  const okRegion = /(^|\.)aws-\d+-ca-central-1\.pooler\.supabase\.com$/.test(u.hostname);
  check('project and region', okRef && okRegion,
    `${okRef ? 'the named review project' : 'NOT the named review project (or the US development project)'} · ${okRegion ? 'Canada (Central)' : 'not the Canada (Central) session pooler'}`);
  if (!okRef || !okRegion) finish();
}

const db = new pg.Client({ connectionString: url, ...(local ? {} : { ssl: { rejectUnauthorized: false } }) });
try { await db.connect(); } catch (err) {
  const why = err?.code === '28P01' ? 'the database password was not accepted (re-copy it from your password manager and run again)'
    : `could not connect (${err?.code ?? err?.message ?? 'unknown error'})`;
  console.log(`Review database release check (stage: ${stage}): NOT RUN — ${why}`);
  process.exit(1);
}
await db.query('set default_transaction_read_only = on');
const one = async (q, p = []) => (await db.query(q, p)).rows[0];
try {
  // ---- settings ---------------------------------------------------------------
  const s = await one(`select environment, demo_access_enabled, admin_mfa_required from public.deployment_settings`).catch(() => null);
  check('environment is "review"', s?.environment === 'review', s ? `reports ${s.environment}` : 'no settings row');
  check('demonstration access on', s?.demo_access_enabled === true, String(s?.demo_access_enabled ?? 'unset'));
  check('administrator MFA required', s?.admin_mfa_required === true, String(s?.admin_mfa_required ?? 'unset'), stage === 'setup');

  // ---- built from the migrations ----------------------------------------------
  const repo = readdirSync(path.join(here, '..', '..', 'supabase', 'migrations')).filter((f) => f.endsWith('.sql')).map((f) => f.split('_')[0]);
  const hist = await db.query(`select version from supabase_migrations.schema_migrations`).then((r) => r.rows.map((x) => x.version), () => null);
  if (hist === null) check('migration history', local, local ? 'n/a locally (migrations applied directly)' : 'no migration history: not built with supabase db push');
  else {
    const missing = repo.filter((v) => !hist.includes(v));
    check('migration history', missing.length === 0 && hist.length === repo.length, `${hist.length} recorded · ${repo.length} in the repository · missing ${missing.length}`);
  }

  // ---- people -------------------------------------------------------------------
  const p = await one(`select
      count(*) filter (where is_fixture)::int as fictional,
      count(*) filter (where role = 'reviewer' and email ~ '^reviewer-[0-9a-f-]{36}@demo\\.invalid$')::int as reviewers,
      count(*) filter (where role = 'admin' and not is_fixture)::int as owners,
      count(*) filter (where role = 'admin' and not is_fixture and active)::int as active_owners,
      count(*) filter (where not is_fixture and role <> 'admin' and not (role = 'reviewer' and email ~ '^reviewer-[0-9a-f-]{36}@demo\\.invalid$'))::int as other
    from public.profiles`);
  check('only fictional people, reviewers and the owner', p.other === 0, `fictional ${p.fictional} · reviewer identities ${p.reviewers} · owner accounts ${p.owners} · anyone else ${p.other}`);
  check('exactly one owner account', p.owners === 1 && p.active_owners === 1, `${p.owners} (active ${p.active_owners})`, stage === 'setup' && p.owners === 0);
  const f = await one(`select coalesce(min(n), 0)::int as min_factors from (
      select (select count(*) from auth.mfa_factors m where m.user_id = pr.id and m.status = 'verified' and m.factor_type = 'totp') as n
        from public.profiles pr where pr.role = 'admin' and not pr.is_fixture) x`).catch(() => ({ min_factors: 0 }));
  check('owner has two verified authenticators', p.owners > 0 && f.min_factors >= 2, `fewest per owner account: ${f.min_factors}`, stage === 'setup');
  const inv = await one(`select count(*)::int as n, count(*) filter (where role = 'admin')::int as admin
                           from public.invitations where revoked_at is null and role <> 'reviewer' and email !~ '@fixture\\.invalid$'
                            and not exists (select 1 from public.profiles pr where pr.email = invitations.email)`);
  // During setup, before the owner's account exists, the owner's own invitation is the one expected open invitation.
  const ownerPending = stage === 'setup' && p.owners === 0 && inv.n === 1 && inv.admin === 1;
  check('no open invitations for new people', inv.n === 0,
    ownerPending ? '1 open: the owner invitation, until you create your account' : `${inv.n} open`, ownerPending);

  // ---- blocks, exams, questions, keys -----------------------------------------------
  const b = await one(`select count(*)::int as total, count(*) filter (where not is_fixture)::int as real from public.cohorts`);
  check('only fictional blocks', b.real === 0, `${b.total} blocks · not fictional ${b.real}`);
  const e = await one(`select count(*)::int as total, count(*) filter (where not reviewer_visible)::int as hidden from public.exams`);
  check('only reviewer-visible exams', e.hidden === 0 && e.total > 0, `${e.total} exams · not reviewer-visible ${e.hidden}`);
  const q = await one(`with visible_qv as (
        select ei.question_version_id from public.exam_items ei join public.exam_versions v on v.id = ei.exam_version_id
          join public.exams x on x.id = v.exam_id where x.reviewer_visible)
      select (select count(*) from public.question_versions)::int as versions,
             (select count(*) from public.question_versions qv where qv.id not in (select question_version_id from visible_qv))::int as outside,
             (select count(*) from public.question_keys k where k.question_version_id not in (select question_version_id from visible_qv))::int as keys_outside`);
  check('no questions or answer keys outside the reviewer-visible exams', q.outside === 0 && q.keys_outside === 0,
    `${q.versions} question versions · outside ${q.outside} · keys outside ${q.keys_outside}`);

  // ---- media and stored files ---------------------------------------------------------
  const m = await one(`select count(*)::int as total, count(*) filter (where not reviewer_visible)::int as hidden from public.media_assets`);
  check('only reviewer-visible media', m.hidden === 0, `${m.total} media · not reviewer-visible ${m.hidden}`);
  const o = await one(`select
      count(*)::int as total,
      count(*) filter (where bucket_id = 'exam-media' and not exists (
        select 1 from public.media_versions mv join public.media_assets a on a.id = mv.asset_id
         where mv.storage_path = o.name and a.reviewer_visible))::int as media_unaccounted,
      count(*) filter (where bucket_id = 'itar-evidence' and not exists (
        select 1 from public.evidence_submissions es join public.profiles pr on pr.id = es.learner_id
         where es.storage_path = o.name and pr.is_fixture))::int as evidence_unaccounted,
      count(*) filter (where bucket_id not in ('exam-media', 'itar-evidence'))::int as other_buckets
    from storage.objects o`);
  check('every stored file accounted for', o.media_unaccounted + o.evidence_unaccounted + o.other_buckets === 0,
    `${o.total} files · unaccounted exam media ${o.media_unaccounted} · unaccounted evidence ${o.evidence_unaccounted} · other buckets ${o.other_buckets}`);

  // ---- the intended examination (manifest from the export) ------------------------------------------------
  if (manifest) {
    const x = await one(`select
        (select reviewer_visible from public.exams where id = $1) as visible,
        (select count(*) from public.exam_items where exam_version_id = $2)::int as items,
        (select count(*) from public.exam_items ei join public.question_versions qv on qv.id = ei.question_version_id
          where ei.exam_version_id = $2 and qv.type <> 'short_answer'
            and not exists (select 1 from public.question_keys k where k.question_version_id = qv.id))::int as missing_keys,
        (select count(*) from public.question_version_media qvm join public.exam_items ei on ei.question_version_id = qvm.question_version_id
           join public.media_versions mv on mv.id = qvm.media_version_id join public.media_assets ma on ma.id = mv.asset_id
          where ei.exam_version_id = $2 and (not ma.reviewer_visible or ma.archived_at is not null or mv.upload_status <> 'uploaded'
            or not exists (select 1 from storage.objects o where o.bucket_id = 'exam-media' and o.name = mv.storage_path)))::int as broken_media,
        (select count(*) from jsonb_to_recordset($3::jsonb) as m(media_version_id uuid, storage_path text, sha256 text)
          where not exists (select 1 from public.media_versions mv join public.media_assets ma on ma.id = mv.asset_id
                             where mv.id = m.media_version_id and mv.storage_path = m.storage_path and mv.sha256 = m.sha256 and ma.reviewer_visible
                               and exists (select 1 from storage.objects o where o.bucket_id = 'exam-media' and o.name = mv.storage_path)))::int as media_missing`,
      [manifest.exam_id, manifest.exam_version_id, JSON.stringify(manifest.media)]);
    check('intended examination present', x.visible === true && x.items === manifest.items && x.missing_keys === 0 && x.broken_media === 0 && x.media_missing === 0,
      `reviewer-visible ${x.visible ?? 'missing'} · items ${x.items} of ${manifest.items} · scored items without a key ${x.missing_keys} · broken media references ${x.broken_media} · authorized media missing or changed ${x.media_missing} of ${manifest.media.length}`);
    const y = await one(`select
        (select count(*) from public.exams where id <> $1 and created_by is distinct from $2)::int as other_exams,
        (select count(*) from public.media_assets ma where created_by is distinct from $2
            and ma.id not in (select (m ->> 'asset_id')::uuid from jsonb_array_elements($3::jsonb) m))::int as other_media`,
      [manifest.exam_id, FIXTURE_AUTHOR, JSON.stringify(manifest.media)]);
    check('no other examinations', y.other_exams === 0, `beyond the intended examination and the fictional DEMO: ${y.other_exams}`);
    check('no other media', y.other_media === 0, `beyond the authorized examination media and the simulator loops: ${y.other_media}`);
  }
  const idn = await one(`with t as (
      select qv.stem || ' ' || qv.options::text || ' ' || qv.explanation || ' ' || coalesce(k.key::text, '') as x
        from public.question_versions qv left join public.question_keys k on k.question_version_id = qv.id
      union all select caption from public.question_version_media
      union all select title || ' ' || description || ' ' || source || ' ' || attribution from public.media_assets
      union all select title || ' ' || instructions from public.exam_versions)
    select count(*) filter (where x ~ '\\d{6,}' or x ~ '\\m\\d{1,4}[-/.]\\d{1,2}[-/.]\\d{1,4}\\M'
                              or x ~* '\\m(mrn|dob|d\\.o\\.b|date of birth|health card|ohip|patient name)\\M')::int as n from t`);
  check('no identifier-like text in examination content', idn.n === 0, `${idn.n} field(s) with a 6+ digit number, a date or an MRN/DOB word`);

  // ---- records that must survive releases --------------------------------------------------
  const r = await one(`select (select count(*) from public.review_feedback)::int as feedback, (select count(*) from public.demo_grants)::int as grants,
                              (select count(*) from public.demo_codes)::int as codes`);
  check('feedback and access records (counted for before/after comparison)', true, `feedback ${r.feedback} · access grants ${r.grants} · codes ${r.codes}`);
} finally {
  await db.end();
}
finish();

function finish() {
  const w = Math.max(...results.map((x) => x.name.length));
  console.log(`Review database release check (stage: ${stage}) at ${new Date().toISOString()}`);
  for (const x of results) console.log(`  ${x.status}  ${x.name.padEnd(w)}  ${x.detail}`);
  const fail = results.some((x) => x.status === 'FAIL');
  const wait = results.some((x) => x.status === 'WAIT');
  console.log(`RESULT: ${fail ? 'FAIL — do not release' : wait ? 'READY FOR OWNER SETUP (items marked WAIT complete it)' : 'PASS'}`);
  process.exit(fail ? 1 : 0);
}
