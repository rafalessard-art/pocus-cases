#!/usr/bin/env node
/**
 * Import an examination bundle (scripts/review/export-content.mjs) into the REVIEW database.
 * Runs on the Mac. Targets a local stack (rehearsal) or the one review project named in
 * REVIEW_PROJECT_REF, whose database must report environment 'review'. Never the US project.
 *
 *   BUNDLE_DIR=/Volumes/POCUS-Backups/review-content/<date> \
 *   DATABASE_URL=… [REVIEW_PROJECT_REF=…] STORAGE_URL=https://<ref>.supabase.co SERVICE_ROLE_KEY=… \
 *   node scripts/review/import-content.mjs
 *
 * 1. checks the bundle against its SHA256SUMS
 * 2. one transaction: missing domains, objectives and curriculum entries; then media, questions,
 *    keys, question media, the examination, its version and items — every id and relationship kept,
 *    course re-mapped by slug, every author set to the review owner (the one non-fictional admin)
 * 3. uploads each file and reads it back (sha256 must match the manifest)
 * 4. marks the examination and its media reviewer-visible (the database insists the media are
 *    authorized and de-identified)
 * 5. verifies relationships: items → question versions → keys; question media → media versions →
 *    stored files; counts equal to the manifest
 * Re-running is safe: rows that already exist are left alone and verified.
 * Output: IMPORT-REPORT.txt in the bundle and a content-free copy in ./.wp4/.
 */
import pg from 'pg';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { CONTENT_TABLES, sha256 } from './content-common.mjs';

const { BUNDLE_DIR, DATABASE_URL, STORAGE_URL, SERVICE_ROLE_KEY } = process.env;
const US_DEVELOPMENT_REF = 'ngnggoekezucadlwiomp';
const fakeStorage = process.argv.includes('--fake-storage'); // tests without a Storage API only
if (!BUNDLE_DIR || !existsSync(path.join(BUNDLE_DIR, 'MANIFEST.json'))) throw new Error('Set BUNDLE_DIR to an exported bundle');
if (!DATABASE_URL) throw new Error('Set DATABASE_URL');
const u = new URL(DATABASE_URL);
const local = /^(127\.0\.0\.1|localhost)$/.test(u.hostname);
const ref = process.env.REVIEW_PROJECT_REF ?? '';
if (!local) {
  const user = decodeURIComponent(u.username);
  if (!/^[a-z0-9]{20}$/.test(ref) || ref === US_DEVELOPMENT_REF || user !== `postgres.${ref}` || !/ca-central-1\.pooler\.supabase\.com$/.test(u.hostname)) {
    throw new Error('DATABASE_URL must be the named review project in Canada (Central), never the US development project.');
  }
  if (STORAGE_URL !== `https://${ref}.supabase.co`) throw new Error('STORAGE_URL must be the review project');
}
if (!fakeStorage && !(STORAGE_URL && SERVICE_ROLE_KEY)) throw new Error('Set STORAGE_URL and SERVICE_ROLE_KEY to upload the files');
if (fakeStorage && !local) throw new Error('--fake-storage is for local tests only');

// ---- 1. bundle integrity ----------------------------------------------------------------------------
for (const line of readFileSync(path.join(BUNDLE_DIR, 'SHA256SUMS'), 'utf8').trim().split('\n')) {
  const [sum, rel] = [line.slice(0, 64), line.slice(66)];
  if (sha256(readFileSync(path.join(BUNDLE_DIR, rel))) !== sum) throw new Error(`bundle file changed: ${rel}`);
}
const manifest = JSON.parse(readFileSync(path.join(BUNDLE_DIR, 'MANIFEST.json'), 'utf8'));
const content = JSON.parse(readFileSync(path.join(BUNDLE_DIR, 'content.json'), 'utf8'));
const report = [`Review content import · ${new Date().toISOString()} · bundle exported ${manifest.at}`];

const db = new pg.Client({ connectionString: DATABASE_URL, ...(local ? {} : { ssl: { rejectUnauthorized: false } }) });
await db.connect();
const q = async (text, params = []) => (await db.query(text, params)).rows;
try {
  const [s] = await q(`select environment from public.deployment_settings`);
  if (!local && s?.environment !== 'review') throw new Error(`this database reports environment ${s?.environment ?? '(none)'}; import refused`);
  const owners = await q(`select id from public.profiles where role = 'admin' and not is_fixture and active`);
  if (owners.length !== 1) throw new Error(`expected exactly one owner account in the review database, found ${owners.length}. Create your account first.`);
  const owner = owners[0].id;
  const [course] = await q(`select id from public.courses where slug = $1`, [content.course_slug]);
  if (!course) throw new Error(`course ${content.course_slug} missing in the review database`);

  // ---- 2. rows, one transaction ---------------------------------------------------------------------
  await q('begin');
  const cols = async (t) => (await q(`select column_name from information_schema.columns where table_schema = 'public' and table_name = $1`, [t])).map((r) => r.column_name);
  const insert = async (table, rows, conflict) => {
    if (!rows.length) return 0;
    const target = new Set(await cols(table));
    const use = Object.keys(rows[0]).filter((c) => target.has(c));
    const list = use.map((c) => `"${c}"`).join(', ');
    const r = await db.query(`insert into public.${table} (${list}) select ${list} from json_populate_recordset(null::public.${table}, $1) ${conflict} returning 1`, [JSON.stringify(rows)]);
    return r.rowCount;
  };
  const ref_ = content.reference;
  const added = {
    domains: await insert('domains', ref_.domains.map((d) => ({ ...d, course_id: course.id })), 'on conflict (course_id, key) do nothing'),
    learning_objectives: await insert('learning_objectives', ref_.learning_objectives.map((d) => ({ ...d, course_id: course.id })), 'on conflict (course_id, code) do nothing'),
    curriculum_items: 0,
  };
  const haveCi = new Set((await q(`select section || '|' || title as k from public.curriculum_items where course_id = $1`, [course.id])).map((r) => r.k));
  added.curriculum_items = await insert('curriculum_items', ref_.curriculum_items.filter((c) => !haveCi.has(`${c.section}|${c.title}`)).map((c) => ({ ...c, course_id: course.id })), '');
  report.push(`reference data added (missing in the review database): domains ${added.domains} · objectives ${added.learning_objectives} · curriculum entries ${added.curriculum_items}`);

  const T = content.tables;
  const withCourse = (rows) => rows.map((r) => ('course_id' in r ? { ...r, course_id: r.course_id ? course.id : r.course_id } : r));
  const authored = (rows, extra = {}) => rows.map((r) => ({ ...r, created_by: owner, ...extra }));
  const n = {};
  n.media_assets = await insert('media_assets', authored(withCourse(T.media_assets.map((a) => ({ ...a, current_version_id: null })))), 'on conflict (id) do nothing');
  n.media_versions = await insert('media_versions', authored(T.media_versions), 'on conflict (id) do nothing');
  for (const a of T.media_assets) await q(`update public.media_assets set current_version_id = $2 where id = $1 and current_version_id is null`, [a.id, a.current_version_id]);
  n.questions = await insert('questions', authored(withCourse(T.questions.map((x) => ({ ...x, current_version_id: null })))), 'on conflict (id) do nothing');
  n.question_versions = await insert('question_versions', authored(T.question_versions), 'on conflict (id) do nothing');
  for (const x of T.questions) await q(`update public.questions set current_version_id = $2 where id = $1 and current_version_id is null`, [x.id, x.current_version_id]);
  n.question_keys = await insert('question_keys', T.question_keys, 'on conflict (question_version_id) do nothing');
  n.question_version_media = await insert('question_version_media', T.question_version_media, 'on conflict (question_version_id, position) do nothing');
  n.exams = await insert('exams', authored(withCourse(T.exams)), 'on conflict (id) do nothing');
  // Imported as a draft: the reviewer copy is for the walkthrough and the Admin views; publishing the
  // real examination (even to fictional residents) is a separate decision.
  const srcStatus = T.exam_versions[0].status;
  n.exam_versions = await insert('exam_versions', authored(T.exam_versions.map((x) => ({ ...x, status: 'draft', published_at: null, retired_at: null }))), 'on conflict (id) do nothing');
  if (srcStatus !== 'draft') report.push(`examination version imported as a draft (it is ${srcStatus} in the source)`);
  n.exam_items = await insert('exam_items', T.exam_items, 'on conflict (id) do nothing');
  report.push(`rows added: ${CONTENT_TABLES.map((t) => `${t} ${n[t]}`).join(' · ')}`);

  // ---- 3. files ---------------------------------------------------------------------------------------
  let uploaded = 0, verified = 0;
  for (const m of manifest.media) {
    const body = readFileSync(path.join(BUNDLE_DIR, 'files', 'exam-media', m.storage_path));
    if (sha256(body) !== m.sha256) throw new Error(`bundle file does not match its manifest: ${m.storage_path}`);
    const mime = T.media_versions.find((v) => v.id === m.media_version_id).mime_type;
    if (fakeStorage) {
      await q(`insert into storage.objects (bucket_id, name, metadata) values ('exam-media', $1, jsonb_build_object('size', $2::bigint, 'mimetype', $3::text))
               on conflict do nothing`, [m.storage_path, body.length, mime]);
      uploaded += 1; verified += 1;
      continue;
    }
    const headers = { apikey: SERVICE_ROLE_KEY, ...(SERVICE_ROLE_KEY.startsWith('eyJ') ? { Authorization: `Bearer ${SERVICE_ROLE_KEY}` } : {}) };
    const enc = m.storage_path.split('/').map(encodeURIComponent).join('/');
    const put = await fetch(`${STORAGE_URL}/storage/v1/object/exam-media/${enc}`, { method: 'POST', headers: { ...headers, 'content-type': mime, 'x-upsert': 'true' }, body });
    if (!put.ok) throw new Error(`upload failed (HTTP ${put.status}) for a media file`);
    uploaded += 1;
    const get = await fetch(`${STORAGE_URL}/storage/v1/object/exam-media/${enc}`, { headers });
    if (get.ok && sha256(Buffer.from(await get.arrayBuffer())) === m.sha256) verified += 1;
  }
  report.push(`files uploaded ${uploaded} of ${manifest.media.length} · read back with matching sha256 ${verified}`);
  if (verified !== manifest.media.length) throw new Error('not every file was stored intact');

  // ---- 4. reviewer visibility (SQL only; the database checks authorization and de-identification) ------------
  await q(`update public.media_assets set reviewer_visible = true where id in (select asset_id from public.media_versions where id = any($1))`, [manifest.media.map((m) => m.media_version_id)]);
  await q(`update public.exams set reviewer_visible = true where id = $1`, [manifest.exam_id]);

  // ---- 5. verification ----------------------------------------------------------------------------------
  const [v] = await q(`select
      (select count(*) from public.exam_items where exam_version_id = $1)::int as items,
      (select count(*) from public.exam_items ei join public.question_versions qv on qv.id = ei.question_version_id
        where ei.exam_version_id = $1 and qv.type <> 'short_answer'
          and not exists (select 1 from public.question_keys k where k.question_version_id = qv.id))::int as missing_keys,
      (select count(*) from public.question_version_media qvm join public.exam_items ei on ei.question_version_id = qvm.question_version_id
         join public.media_versions mv on mv.id = qvm.media_version_id join public.media_assets ma on ma.id = mv.asset_id
        where ei.exam_version_id = $1 and (not ma.reviewer_visible or mv.upload_status <> 'uploaded'
          or not exists (select 1 from storage.objects o where o.bucket_id = 'exam-media' and o.name = mv.storage_path)))::int as broken_media,
      (select count(*) from public.questions qq where qq.id in (select question_id from public.question_versions where id = any($2))
          and qq.current_version_id is null)::int as questions_without_current,
      (select reviewer_visible from public.exams where id = $3) as visible`, [manifest.exam_version_id, manifest.question_version_ids, manifest.exam_id]);
  const ok = v.items === manifest.items && v.missing_keys === 0 && v.broken_media === 0 && v.questions_without_current === 0 && v.visible;
  report.push(`verification: items ${v.items} of ${manifest.items} · scored items without a key ${v.missing_keys} · broken media references ${v.broken_media} · questions without a current version ${v.questions_without_current} · reviewer-visible ${v.visible}`);
  if (!ok) throw new Error('verification failed: nothing was kept');
  await q('commit');
  report.push('RESULT: IMPORTED AND VERIFIED');
} catch (e) {
  await q('rollback').catch(() => {});
  report.push(`RESULT: FAILED — ${String(e.message).replace(/'[^']*'/g, "'…'").slice(0, 200)}`);
  process.exitCode = 1;
} finally {
  await db.end();
  const text = report.join('\n') + '\n';
  writeFileSync(path.join(BUNDLE_DIR, 'IMPORT-REPORT.txt'), text, { mode: 0o600 });
  mkdirSync('.wp4', { recursive: true });
  writeFileSync(path.join('.wp4', `review-content-import-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.txt`), text, { mode: 0o600 });
  console.log(text);
}
