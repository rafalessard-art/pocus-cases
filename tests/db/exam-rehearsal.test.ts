/**
 * Examination rehearsal (reviewer release with the real post-test).
 *
 * Reviewers and the owner may sit any reviewer-visible examination in the real exam player:
 * rehearsal_exams() lists what they can rehearse and rehearse_exam() grades answers held in the
 * browser with the real scoring rules, returning a get_my_result-shaped full review.
 * Nothing may be written, nobody else may call it, and hidden exams stay hidden.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { createUser, makePublishedExam, pool, redeem, rpc, sql, uniq, withAal2, type User } from './helpers';
// @ts-ignore — plain ESM loader shared with the local demo setup
import { FIXTURE, loadFixtures } from '../../scripts/demo-fixtures.mjs';

let owner: User;
let adminAal1: User;
let reviewer: User;
let learner: User;
let faculty: User;
let demoVersion: string;
let hidden: Awaited<ReturnType<typeof makePublishedExam>>;
const MARK = `HIDDEN-${uniq('r')}`;

async function counts() {
  const [r] = await sql(`select (select count(*) from public.attempts)::int as attempts, (select count(*) from public.responses)::int as responses,
                                (select count(*) from public.audit_log)::int as audit, (select count(*) from public.review_feedback)::int as feedback`);
  return r;
}

beforeAll(async () => {
  await sql(`delete from public.deployment_settings`);
  await sql(`insert into public.deployment_settings (environment, demo_access_enabled, admin_mfa_required) values ('development', true, false)`);
  await loadFixtures(pool);
  const admin = await createUser('admin');
  owner = withAal2(admin);
  adminAal1 = admin;
  learner = await createUser('learner');
  faculty = await createUser('faculty');
  await sql(`update public.demo_codes set revoked_at = now(), revoked_reason = 'test reset' where revoked_at is null`);
  await sql(`delete from public.demo_redeem_attempts`);
  const code = (await rpc(owner, 'rotate_demo_code', { p_valid_days: 30 })).code;
  reviewer = (await redeem(code, 'Rehearsal Reviewer (test)')).user!;
  [{ id: demoVersion }] = await sql(`select v.id from public.exam_versions v join public.exams e on e.id = v.exam_id where e.reviewer_visible order by e.created_at limit 1`);
  hidden = await makePublishedExam(owner);
  // mark the hidden exam's first question (its version is locked once published, so bypass the guard in this test only)
  await pool.query(`begin; set local session_replication_role = replica;
    update public.question_versions set stem = '${MARK}' where id = '${hidden.q[0].question_version_id}'; commit;`);
  void FIXTURE;
});

describe('rehearsal_exams', () => {
  it('lists reviewer-visible exams to reviewers and the owner, and nothing hidden', async () => {
    for (const u of [reviewer, owner]) {
      const list = await rpc<any[]>(u, 'rehearsal_exams');
      expect(list.map((x) => x.exam_version_id)).toContain(demoVersion);
      expect(list.map((x) => x.exam_id)).not.toContain(hidden.examId);
      expect(list.find((x) => x.exam_version_id === demoVersion).n_items).toBeGreaterThan(0);
    }
  });
  it('is refused to residents, faculty and anonymous callers', async () => {
    for (const u of [learner, faculty, null]) await expect(rpc(u, 'rehearsal_exams')).rejects.toThrow();
  });
});

describe('rehearse_exam', () => {
  it('grades with the real scoring rules and returns a full review, writing nothing', async () => {
    const before = await counts();
    const items = await sql(`select ei.id, qv.type, qk.key from public.exam_items ei join public.question_versions qv on qv.id = ei.question_version_id
                               left join public.question_keys qk on qk.question_version_id = qv.id where ei.exam_version_id = $1`, [demoVersion]);
    const all = Object.fromEntries(items.filter((i: any) => i.type !== 'short_answer')
      .map((i: any) => [i.id, { response: { selected: i.key.correct }, flagged: false }]));
    const r = await rpc(reviewer, 'rehearse_exam', { p_exam_version: demoVersion, p_responses: all });
    expect(r.rehearsal).toBe(true);
    expect(r.items).toHaveLength(items.length);
    expect(r.items.every((x: any) => x.type === 'short_answer' || x.is_correct === true)).toBe(true);
    expect(r.items.every((x: any) => 'key' in x && 'explanation' in x)).toBe(true);
    const short = items.filter((i: any) => i.type === 'short_answer').length;
    expect(r.pending_items).toBe(short);
    if (!short) expect(Number(r.score_pct)).toBe(100);
    expect(r.domains.length).toBeGreaterThan(0);
    expect(await counts()).toEqual(before);
  });

  it('matches score_item for partial credit and for an empty answer', async () => {
    const [multi] = await sql(`select ei.id, qv.scoring, qk.key, coalesce(ei.points, qv.points) as pts, qv.options
                                 from public.exam_items ei join public.question_versions qv on qv.id = ei.question_version_id
                                 join public.question_keys qk on qk.question_version_id = qv.id
                                where ei.exam_version_id = $1 and qv.type = 'multiple' limit 1`, [demoVersion]);
    const wrong = multi.options.map((o: any) => o.id).find((id: string) => !multi.key.correct.includes(id));
    const response = { selected: [multi.key.correct[0], wrong] };
    const r = await rpc(reviewer, 'rehearse_exam', { p_exam_version: demoVersion, p_responses: { [multi.id]: { response } } });
    const [expected] = await sql(`select points from public.score_item('multiple', $1, $2, $3, $4)`, [multi.key, response, multi.scoring, multi.pts]);
    expect(Number(r.items.find((x: any) => x.item_id === multi.id).points_awarded)).toBe(Number(expected.points));
    const blank = await rpc(reviewer, 'rehearse_exam', { p_exam_version: demoVersion, p_responses: {} });
    expect(Number(blank.score_points)).toBe(0);
  });

  it('refuses hidden exams, other callers and malformed input', async () => {
    await expect(rpc(reviewer, 'rehearse_exam', { p_exam_version: hidden.versionId, p_responses: {} })).rejects.toThrow(/not found/i);
    for (const u of [learner, faculty, null]) {
      await expect(rpc(u, 'rehearse_exam', { p_exam_version: demoVersion, p_responses: {} })).rejects.toThrow();
    }
    await expect(rpc(reviewer, 'rehearse_exam', { p_exam_version: demoVersion, p_responses: '"not an object"' })).rejects.toThrow(/object/);
  });

  it('becomes available once the owner marks an examination reviewer-visible (as for the real post-test)', async () => {
    await sql(`update public.exams set reviewer_visible = true where id = $1`, [hidden.examId]);
    try {
      const list = await rpc<any[]>(reviewer, 'rehearsal_exams');
      expect(list.map((x) => x.exam_id)).toContain(hidden.examId);
      const r = await rpc(reviewer, 'rehearse_exam', { p_exam_version: hidden.versionId, p_responses: {} });
      expect(JSON.stringify(r)).toContain(MARK);
      // media that is not reviewer-visible is never returned, even inside a visible exam
      expect(JSON.stringify(r)).not.toContain(hidden.media.path);
    } finally {
      await sql(`update public.exams set reviewer_visible = false where id = $1`, [hidden.examId]);
    }
  });
});

describe('security properties of the rehearsal functions', () => {
  it('are SECURITY DEFINER, STABLE (cannot write), with a fixed search path, executable only by signed-in roles', async () => {
    const fns = await sql(`select p.proname, p.prosecdef, p.provolatile, p.proconfig,
        has_function_privilege('anon', p.oid, 'execute') as anon, has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
        exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public_grant
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname in ('rehearse_exam', 'rehearsal_exams') order by 1`);
    expect(fns).toHaveLength(2);
    for (const f of fns) {
      expect(f.prosecdef, f.proname).toBe(true);
      expect(f.provolatile, f.proname).toBe('s');
      expect(f.proconfig, f.proname).toContain('search_path=public');
      expect(f.anon, f.proname).toBe(false);
      expect(f.public_grant, f.proname).toBe(false);
      expect(f.authenticated, f.proname).toBe(true);
    }
  });

  it('a STABLE function is refused by Postgres if it ever tries to write', async () => {
    // demonstrates the guarantee the rehearsal relies on (not a property of our code alone)
    await sql(`create or replace function pg_temp.try_write() returns void language plpgsql stable as $$
                 begin insert into public.review_feedback (comments) values ('x'); end $$`);
    await expect(sql(`select pg_temp.try_write()`)).rejects.toThrow(/not allowed in a non-volatile function/);
  });

  async function withGrant(change: string, fn: () => Promise<void>) {
    const [g] = await sql(`select id, expires_at, revoked_at from public.demo_grants where user_id = $1`, [reviewer.id]);
    await sql(`update public.demo_grants set ${change} where id = $1`, [g.id]);
    try { await fn(); } finally {
      await sql(`update public.demo_grants set expires_at = $2, revoked_at = $3 where id = $1`, [g.id, g.expires_at, g.revoked_at]);
    }
  }

  it('refuse expired and revoked reviewer access, ended sessions and switched-off demonstration access', async () => {
    await withGrant(`expires_at = now() - interval '1 second'`, async () => {
      await expect(rpc(reviewer, 'rehearsal_exams')).rejects.toThrow();
      await expect(rpc(reviewer, 'rehearse_exam', { p_exam_version: demoVersion, p_responses: {} })).rejects.toThrow();
    });
    await withGrant(`revoked_at = now()`, async () => {
      await expect(rpc(reviewer, 'rehearsal_exams')).rejects.toThrow();
      await expect(rpc(reviewer, 'rehearse_exam', { p_exam_version: demoVersion, p_responses: {} })).rejects.toThrow();
    });
    await sql(`update public.deployment_settings set demo_access_enabled = false`);
    try {
      await expect(rpc(reviewer, 'rehearse_exam', { p_exam_version: demoVersion, p_responses: {} })).rejects.toThrow();
    } finally {
      await sql(`update public.deployment_settings set demo_access_enabled = true`);
    }
    // and access works again once restored
    expect((await rpc<any[]>(reviewer, 'rehearsal_exams')).length).toBeGreaterThan(0);
  });

  it('require an authenticator-confirmed owner session when administrator MFA is required', async () => {
    await sql(`update public.deployment_settings set admin_mfa_required = true`);
    try {
      await expect(rpc(adminAal1, 'rehearse_exam', { p_exam_version: demoVersion, p_responses: {} })).rejects.toThrow();
      const r = await rpc(owner, 'rehearse_exam', { p_exam_version: demoVersion, p_responses: {} });
      expect(r.rehearsal).toBe(true);
    } finally {
      await sql(`update public.deployment_settings set admin_mfa_required = false`);
    }
  });
});
