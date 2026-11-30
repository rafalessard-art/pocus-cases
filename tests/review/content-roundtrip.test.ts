/**
 * Selective examination export/import round trip (reviewer environment), with SYNTHETIC content.
 *
 * Source: a database built from docs/exam-platform/supabase-setup.sql — the schema the US project
 * runs (no migration history, no WP2/WP3 columns). Target: a review-like database built from the
 * migrations, with the fictional fixtures and one owner. Run where both exist:
 *
 *   REVIEW_CONTENT_SOURCE_URL=postgresql://…/uslike DATABASE_URL=postgresql://…/portal \
 *   npx vitest run tests/review
 *
 * Skipped otherwise (it is not part of the Mac validation, which has no old-schema database).
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';

const SRC = process.env.REVIEW_CONTENT_SOURCE_URL;
const DST = process.env.DATABASE_URL;
const run = SRC && DST ? describe : describe.skip;
const FIX = path.join(__dirname, '..', 'e2e', 'fixtures');
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

let src: pg.Pool;
let dst: pg.Pool;
let work: string;
let examId: string;
const ids: Record<string, string> = {};

function script(name: string, args: string[], env: Record<string, string>) {
  const r = spawnSync('node', [path.join('scripts', 'review', name), ...args], { env: { ...process.env, ...env, REVIEW_CONTENT_TEST: '1' }, encoding: 'utf8' });
  return { code: r.status, out: `${r.stdout}\n${r.stderr}` };
}

run('selective examination export/import (synthetic content, US schema → review schema)', () => {
  beforeAll(async () => {
    src = new pg.Pool({ connectionString: SRC });
    dst = new pg.Pool({ connectionString: DST });
    work = mkdtempSync(path.join(tmpdir(), 'review-content-'));
    const store = path.join(work, 'backup', 'storage', 'exam-media');
    mkdirSync(store, { recursive: true });
    const [{ id: course }] = (await src.query(`select id from public.courses where slug = 'pocus'`)).rows;

    // media: ok (H.264), not authorized, identifier in description, VP9 WebM, excluded by the owner
    const media = [
      ['OK-H264', 'SIM-PLAX-DCM.mp4', 'video/mp4', 'authorized', true, ''],
      ['PENDING', 'SIM-A4C-RVSTRAIN.mp4', 'video/mp4', 'pending', true, ''],
      ['HAS-ID', 'SIM-PLAX-DCM.mp4', 'video/mp4', 'authorized', true, 'from clip 20261102345'],
      ['VP9', 'SIM-PLAX-DCM.webm', 'video/webm', 'authorized', true, ''],
      ['UNCERTAIN', 'SIM-PLAX-HCM-still.png', 'image/png', 'authorized', true, ''],
    ] as const;
    for (const [key, file, mime, auth, deid, desc] of media) {
      const a = randomUUID(), v = randomUUID(), p = `${a}/${key}${path.extname(file)}`;
      const body = readFileSync(path.join(FIX, file));
      mkdirSync(path.dirname(path.join(store, p)), { recursive: true });
      copyFileSync(path.join(FIX, file), path.join(store, p));
      await src.query(`insert into public.media_assets (id, course_id, media_key, title, description, kind, authorization_status, deidentified)
                       values ($1, $2, $3, $3, $4, $5, $6, $7)`, [a, course, key, desc, mime.startsWith('video') ? 'video' : 'image', auth, deid]);
      await src.query(`insert into public.media_versions (id, asset_id, version, storage_path, mime_type, size_bytes, width, height, sha256, upload_status)
                       values ($1, $2, 1, $3, $4, $5, 448, 448, $6, 'uploaded')`, [v, a, p, mime, body.length, sha(body)]);
      await src.query(`update public.media_assets set current_version_id = $2 where id = $1`, [a, v]);
      ids[key] = v;
    }
    // questions: one per medium, one with a date in its explanation, a short answer, a partial-credit multiple
    const qs: [string, string, any, any, string | null, string][] = [
      ['Q-OK', 'single', [{ id: 'a', text: 'A' }, { id: 'b', text: 'B' }], { correct: ['a'] }, 'OK-H264', 'Fine.'],
      ['Q-PENDING', 'single', [{ id: 'a', text: 'A' }, { id: 'b', text: 'B' }], { correct: ['b'] }, 'PENDING', 'Fine.'],
      ['Q-HASID', 'single', [{ id: 'a', text: 'A' }, { id: 'b', text: 'B' }], { correct: ['a'] }, 'HAS-ID', 'Fine.'],
      ['Q-VP9', 'single', [{ id: 'a', text: 'A' }, { id: 'b', text: 'B' }], { correct: ['a'] }, 'VP9', 'Fine.'],
      ['Q-UNCERTAIN', 'single', [{ id: 'a', text: 'A' }, { id: 'b', text: 'B' }], { correct: ['a'] }, 'UNCERTAIN', 'Fine.'],
      ['Q-DATE', 'single', [{ id: 'a', text: 'A' }, { id: 'b', text: 'B' }], { correct: ['a'] }, null, 'Scanned 2026-11-02.'],
      ['Q-SHORT', 'short_answer', [], { model_answer: 'Grade 2' }, null, 'Model.'],
      ['Q-MULTI', 'multiple', [{ id: 'a', text: 'A' }, { id: 'b', text: 'B' }, { id: 'c', text: 'C' }], { correct: ['a', 'b'] }, null, 'Partial.'],
    ];
    const [{ id: ex }] = (await src.query(`insert into public.exams (course_id, title) values ($1, 'Synthetic post-test') returning id`, [course])).rows;
    examId = ex;
    const [{ id: ver }] = (await src.query(`insert into public.exam_versions (exam_id, version, title, instructions, time_limit_minutes, pass_threshold_pct, feedback_policy)
                                             values ($1, 1, 'Synthetic post-test', 'Answer all.', 60, 75, 'score_domains') returning id`, [ex])).rows;
    let pos = 0;
    for (const [key, type, options, k, mediaKey, expl] of qs) {
      const qid = randomUUID(), qv = randomUUID();
      await src.query(`insert into public.questions (id, course_id, question_key) values ($1, $2, $3)`, [qid, course, key]);
      await src.query(`insert into public.question_versions (id, question_id, version, type, stem, options, scoring, explanation, domain_key, review_note)
                       values ($1, $2, 1, $3, $4, $5, $6, $7, 'cardiac', 'faculty note')`,
        [qv, qid, type, `Stem ${key}`, JSON.stringify(options), JSON.stringify(type === 'multiple' ? { mode: 'partial' } : {}), expl]);
      await src.query(`update public.questions set current_version_id = $2 where id = $1`, [qid, qv]);
      await src.query(`insert into public.question_keys (question_version_id, key) values ($1, $2)`, [qv, JSON.stringify(k)]);
      if (mediaKey) await src.query(`insert into public.question_version_media (question_version_id, position, media_version_id, caption) values ($1, 0, $2, 'Loop')`, [qv, ids[mediaKey]]);
      await src.query(`insert into public.exam_items (exam_version_id, position, question_version_id) values ($1, $2, $3)`, [ver, pos++, qv]);
    }
    writeFileSync(path.join(work, 'exclusions.json'), JSON.stringify({ media_keys: { UNCERTAIN: 'provenance unresolved' } }));
    // the same media with an owner-approved description correction: included, source unchanged
    writeFileSync(path.join(work, 'corrected.json'), JSON.stringify({
      media_keys: { UNCERTAIN: 'provenance unresolved' }, corrections: { 'HAS-ID': { description: 'Subcostal view, no on-screen identifiers.' } } }));

    // target: review settings and one owner
    await dst.query(`update public.deployment_settings set environment = 'review', demo_access_enabled = true`);
    const owner = randomUUID();
    await dst.query(`insert into public.invitations (email, full_name, role) values ('owner-rt@example.test', 'Owner', 'admin') on conflict do nothing`);
    await dst.query(`insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
                     values ($1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'owner-rt@example.test', '{}', '{}', now(), now())`, [owner]);
  });

  afterAll(async () => {
    await src?.end();
    await dst?.end();
  });

  it('refuses hosted sources and output outside the encrypted image', () => {
    expect(script('export-content.mjs', ['--list'], { SOURCE_DB_URL: 'postgresql://postgres.x:y@aws-0-us-east-1.pooler.supabase.com:5432/postgres' }).out).toMatch(/LOCAL database/);
    const r = script('export-content.mjs', ['--exam', examId], { SOURCE_DB_URL: SRC!, BACKUP_DIR: path.join(work, 'backup'), OUT_DIR: '/home/elsewhere' });
    expect(r.code).not.toBe(0);
    expect(r.out).toMatch(/encrypted backup image/);
  });

  it('exports only what may be shown, with reasons for everything left out', () => {
    const r = script('export-content.mjs', ['--exam', examId, '--convert'], {
      SOURCE_DB_URL: SRC!, BACKUP_DIR: path.join(work, 'backup'), OUT_DIR: path.join(work, 'bundle'), EXCLUDE_FILE: path.join(work, 'exclusions.json'),
    });
    expect(r.code, r.out).toBe(0);
    const d = readFileSync(path.join(work, 'bundle', 'DECISIONS.txt'), 'utf8');
    expect(d).toMatch(/questions in source 8 · included 4 · excluded 4/);
    expect(d).toMatch(/PENDING v1: authorization pending → questions: Q-PENDING/);
    expect(d).toMatch(/HAS-ID v1: description contains a number of 6\+ digits → questions: Q-HASID/);
    expect(d).toMatch(/UNCERTAIN v1: excluded by owner: provenance unresolved → questions: Q-UNCERTAIN/);
    expect(d).toMatch(/Q-DATE: explanation contains a date/);
    expect(d).toMatch(/VP9: VP9 · converted from VP9 to H\.264/);
    expect(d).toMatch(/Faculty review notes blanked: 4/);
    // nothing about people, and no content in the summary
    const c = JSON.parse(readFileSync(path.join(work, 'bundle', 'content.json'), 'utf8'));
    expect(JSON.stringify(c)).not.toMatch(/created_by|published_by|deidentified_by|faculty note/);
    expect(d).not.toMatch(/Stem Q-/);
    const m = JSON.parse(readFileSync(path.join(work, 'bundle', 'MANIFEST.json'), 'utf8'));
    expect(m.media.map((x: any) => x.storage_path).some((p: string) => p.endsWith('-h264.mp4'))).toBe(true);
    expect(readdirSync(path.join(work, 'bundle'))).toEqual(expect.arrayContaining(['content.json', 'MANIFEST.json', 'DECISIONS.txt', 'SHA256SUMS', 'files']));
  });

  it('applies an owner-approved description correction to the review copy only', async () => {
    const r = script('export-content.mjs', ['--exam', examId], {
      SOURCE_DB_URL: SRC!, BACKUP_DIR: path.join(work, 'backup'), OUT_DIR: path.join(work, 'bundle-corrected'), EXCLUDE_FILE: path.join(work, 'corrected.json'),
    });
    const d = readFileSync(path.join(work, 'bundle-corrected', 'DECISIONS.txt'), 'utf8');
    expect(d, r.out).toMatch(/Metadata corrected in the review copy only \(source unchanged\): HAS-ID: description/);
    expect(d).not.toMatch(/HAS-ID v1:/);
    const c = JSON.parse(readFileSync(path.join(work, 'bundle-corrected', 'content.json'), 'utf8'));
    expect(c.tables.media_assets.find((a: any) => a.media_key === 'HAS-ID').description).toBe('Subcostal view, no on-screen identifiers.');
    const [{ description }] = (await src.query(`select description from public.media_assets where media_key = 'HAS-ID'`)).rows;
    expect(description).toBe('from clip 20261102345');
  });

  it('imports into the review database with every relationship and file intact', async () => {
    const before = (await dst.query(`select count(*)::int as n from public.profiles`)).rows[0].n;
    const r = script('import-content.mjs', ['--fake-storage'], { BUNDLE_DIR: path.join(work, 'bundle'), DATABASE_URL: DST! });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/IMPORTED AND VERIFIED/);
    expect(r.out).toMatch(/items 4 of 4 · scored items without a key 0 · broken media references 0/);
    const [x] = (await dst.query(`select e.reviewer_visible, v.status, (select count(*) from public.exam_items where exam_version_id = v.id)::int as items,
        (select count(*) from public.media_assets ma where ma.reviewer_visible and ma.media_key in ('OK-H264', 'VP9'))::int as media,
        (select count(*) from public.media_assets where media_key in ('PENDING', 'HAS-ID', 'UNCERTAIN'))::int as excluded,
        (select count(*) from public.exam_items where exam_version_id = v.id and position between 0 and 3)::int as renumbered,
        (select bool_and(created_by = (select id from public.profiles where email = 'owner-rt@example.test')) from public.question_versions qv
          where qv.id in (select question_version_id from public.exam_items where exam_version_id = v.id)) as authored_by_owner
      from public.exams e join public.exam_versions v on v.exam_id = e.id where e.id = $1`, [examId])).rows;
    expect(x).toEqual({ reviewer_visible: true, status: 'draft', items: 4, media: 2, excluded: 0, renumbered: 4, authored_by_owner: true });
    expect((await dst.query(`select count(*)::int as n from public.profiles`)).rows[0].n).toBe(before);
    // a re-run changes nothing and still verifies
    const again = script('import-content.mjs', ['--fake-storage'], { BUNDLE_DIR: path.join(work, 'bundle'), DATABASE_URL: DST! });
    expect(again.out).toMatch(/rows added: media_assets 0 .* exam_items 0/);
    expect(again.out).toMatch(/IMPORTED AND VERIFIED/);
  });

  it('the release check accepts the intended examination and nothing else', async () => {
    const ok = script('release-check.mjs', ['--stage=setup', `--manifest=${path.join(work, 'bundle', 'MANIFEST.json')}`], { DATABASE_URL: DST! });
    expect(ok.out, ok.out).toMatch(/PASS {2}intended examination present/);
    expect(ok.out).toMatch(/PASS {2}no other examinations/);
    // an unexpected examination makes it fail
    const [{ id: course }] = (await dst.query(`select id from public.courses where slug = 'pocus'`)).rows;
    const [{ id: extra }] = (await dst.query(`insert into public.exams (course_id, title, reviewer_visible) values ($1, 'Unexpected', true) returning id`, [course])).rows;
    const bad = script('release-check.mjs', ['--stage=setup', `--manifest=${path.join(work, 'bundle', 'MANIFEST.json')}`], { DATABASE_URL: DST! });
    expect(bad.out).toMatch(/FAIL {2}no other examinations/);
    await dst.query(`delete from public.exams where id = $1`, [extra]);
    // a missing file makes it fail
    const [{ p }] = (await dst.query(`select storage_path as p from public.media_versions mv join public.media_assets ma on ma.id = mv.asset_id where ma.media_key = 'OK-H264'`)).rows;
    await dst.query(`update storage.objects set name = name || '.moved' where name = $1`, [p]);
    const broken = script('release-check.mjs', ['--stage=setup', `--manifest=${path.join(work, 'bundle', 'MANIFEST.json')}`], { DATABASE_URL: DST! });
    expect(broken.out).toMatch(/FAIL {2}intended examination present/);
    await dst.query(`update storage.objects set name = $1 where name = $1 || '.moved'`, [p]);
  });
});
