/**
 * scripts/review/post-test-results.sql — review copy only: fictional residents sit the post-test; the DEMO exam goes.
 *
 * Runs against a clean local database built from the migrations (reset, nothing else loaded):
 *   POST_TEST_RESULTS_DB=postgresql://postgres:postgres@127.0.0.1:5432/portal npx vitest run tests/review/post-test-results.test.ts
 * It loads the fictional fixtures and a SYNTHETIC 50-question "post-test" first. Skipped without POST_TEST_RESULTS_DB.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM script
import { FIXTURE, loadFixtures } from '../../scripts/demo-fixtures.mjs';

const URL_ = process.env.POST_TEST_RESULTS_DB;
const run = URL_ && /@(127\.0\.0\.1|localhost)[:/]/.test(URL_) ? describe : describe.skip;
const SQL = readFileSync(path.join(__dirname, '..', '..', 'scripts', 'review', 'post-test-results.sql'), 'utf8');
const TITLE = 'POCUS End-of-Block Examination';

let pool: pg.Pool;
const q = async (text: string, params: unknown[] = []) => (await pool.query(text, params)).rows;
let versionId: string;
let demoMediaVersion: string;

/** As the fictional content author (re-activated for the setup only). */
async function asAdmin<T>(text: string, params: unknown[] = []): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: FIXTURE.admin, role: 'authenticated', aal: 'aal2' })]);
    const r = await c.query(text, params);
    await c.query('commit');
    return r.rows[0]?.r as T;
  } finally {
    c.release();
  }
}

run('post-test results in the review copy (synthetic post-test, fictional residents)', () => {
  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: URL_, max: 2 });
    const [{ n }] = await q(`select count(*)::int as n from public.exams`);
    if (n > 0) throw new Error('needs a freshly reset database');
    await q(`delete from public.deployment_settings`);
    await q(`insert into public.deployment_settings (environment, demo_access_enabled, admin_mfa_required) values ('review', true, true)`);
    await loadFixtures(pool, {});
    [{ id: demoMediaVersion }] = await q(`select mv.id from public.media_versions mv join public.media_assets a on a.id = mv.asset_id order by a.media_key limit 1`);

    await q(`update public.profiles set active = true where id = $1`, [FIXTURE.admin]);
    const [{ course }] = await q(`select id as course from public.courses where slug = 'pocus'`);
    const ex = await asAdmin<{ exam_id: string; exam_version_id: string }>(`select public.create_exam($1, $2, 'Synthetic stand-in') as r`, [course, TITLE]);
    versionId = ex.exam_version_id;
    const items: { question_version_id: string }[] = [];
    for (let i = 0; i < 50; i++) {
      const p = { course_id: course, points: 1, type: 'single', domain_key: i % 2 ? 'cardiac' : 'lung', stem: `Synthetic question ${i + 1}`,
        options: ['a', 'b', 'c', 'd'].map((id) => ({ id, text: `Option ${id}` })), key: { correct: [['a', 'b', 'c', 'd'][i % 4]] }, explanation: 'Synthetic.',
        ...(i === 0 ? { media: [{ media_version_id: demoMediaVersion, caption: 'Synthetic' }] } : {}) };
      items.push(await asAdmin(`select public.save_question(null, $1) as r`, [JSON.stringify(p)]));
    }
    await asAdmin(`select public.set_exam_items($1, $2) as r`, [versionId, JSON.stringify(items.map((x) => ({ question_version_id: x.question_version_id })))]);
    await q(`update public.profiles set active = false where id = $1`, [FIXTURE.admin]);
    await q(`update public.exams set reviewer_visible = true where id = $1`, [ex.exam_id]);
    await q(`update public.exam_versions set pass_threshold_pct = 75, feedback_policy = 'score_domains' where id = $1`, [versionId]);
    // one question still flagged for faculty review, as in the real post-test
    await q(`update public.question_versions set needs_review = true where id = $1`, [items[16].question_version_id]);
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
  });

  it('refuses a database that is not a review database', async () => {
    await q(`update public.deployment_settings set environment = 'development'`);
    await expect(q(SQL)).rejects.toThrow(/not a review database/);
    await q(`update public.deployment_settings set environment = 'review'`);
    expect((await q(`select count(*)::int as n from public.attempts where exam_version_id = $1`, [versionId]))[0].n).toBe(0);
  });

  it('removes the DEMO exam, publishes the review copy and gives three fictional residents results', async () => {
    const [{ demo_attempts }] = await q(`select count(*)::int as demo_attempts from public.attempts`);
    expect(demo_attempts).toBe(3);
    await q(SQL);

    const exams = await q(`select title from public.exams`);
    expect(exams.map((e) => e.title)).toEqual([TITLE]);
    expect((await q(`select count(*)::int as n from public.questions`))[0].n).toBe(50);
    expect((await q(`select count(*)::int as n from public.question_versions`))[0].n).toBe(50);
    expect((await q(`select count(*)::int as n from public.media_assets`))[0].n).toBe(2); // simulator loops stay

    const [v] = await q(`select status, published_by, instructions from public.exam_versions where id = $1`, [versionId]);
    expect(v.status).toBe('published');
    expect(v.published_by).toBe(FIXTURE.admin);
    expect(v.instructions).toMatch(/^REVIEW COPY: published in this demonstration only/);
    const [flag] = await q(`select count(*)::int as n from public.question_versions where needs_review`);
    expect(flag.n).toBe(1); // still shown to faculty in the question bank

    const atts = await q(`select user_id, score_points::int as pts, max_points::int as max, passed, grading_status, released_at is not null as released
                            from public.attempts where exam_version_id = $1 order by started_at`, [versionId]);
    expect(atts).toEqual([
      { user_id: FIXTURE.residents[0], pts: 46, max: 50, passed: true, grading_status: 'complete', released: true },
      { user_id: FIXTURE.residents[1], pts: 33, max: 50, passed: false, grading_status: 'complete', released: true },
      { user_id: FIXTURE.residents[2], pts: 40, max: 50, passed: true, grading_status: 'complete', released: false },
    ]);
    expect((await q(`select count(*)::int as n from public.attempts`))[0].n).toBe(3);
    expect((await q(`select count(*)::int as n from public.assignments`))[0].n).toBe(3);
    const [audit] = await q(`select count(*)::int as n from public.audit_log where action = 'review_copy_published' and entity_id = $1`, [versionId]);
    expect(audit.n).toBe(1);
  });

  it('leaves every permanence guard switched back on', async () => {
    const off = await q(`select tgname from pg_trigger where not tgisinternal and tgenabled <> 'O'
                          and tgname in ('responses_no_delete','attempts_no_delete','exam_items_guard','exam_versions_guard',
                                         'question_versions_guard','question_keys_guard','question_media_guard')`);
    expect(off).toEqual([]);
    await expect(q(`delete from public.attempts`)).rejects.toThrow(/permanent records/);
    await expect(q(`update public.exam_versions set instructions = 'x' where id = $1`, [versionId])).rejects.toThrow(/create a new draft/);
  });

  it('fictional faculty see the results; a second run changes nothing', async () => {
    const c = await pool.connect();
    try {
      await c.query('begin');
      await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: FIXTURE.faculty[0], role: 'authenticated', aal: 'aal1' })]);
      const [{ r }] = (await c.query(`select public.exam_report($1, $2) as r`, [versionId, FIXTURE.blocks.past])).rows;
      await c.query('rollback');
      expect(JSON.stringify(r)).toContain(FIXTURE.residents[0]);
      expect(JSON.stringify(r)).toContain(FIXTURE.residents[1]);
    } finally {
      c.release();
    }
    const before = (await q(`select count(*)::int as n from public.audit_log`))[0].n;
    await q(SQL);
    expect((await q(`select count(*)::int as n from public.attempts`))[0].n).toBe(3);
    expect((await q(`select count(*)::int as n from public.audit_log`))[0].n).toBe(before);
  });
});
