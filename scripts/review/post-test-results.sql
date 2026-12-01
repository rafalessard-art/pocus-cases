-- Review copy only: fictional residents sit the real post-test, and the separate DEMO exam is removed.
--
-- Approved by the owner on Dec 1, 2026: publishing the post-test IN THE REVIEW COPY ONLY is acceptable without
-- faculty sign-off, so the Faculty and Admin results views show the real examination with fictional results.
-- The departmental post-test itself remains a draft pending faculty sign-off; the published review copy says so
-- in its instructions.
--
-- Runs as one transaction (a single DO block). It refuses any database whose deployment_settings.environment is
-- not 'review'. It runs after scripts/review/provision.sh (fictional fixtures) and scripts/review/import.sh (the
-- post-test). Running it again changes nothing.
--
-- What it does:
--   1. removes the DEMO exam (its fictional attempts, assignments, items, versions and questions). The two simulator
--      loops stay in the media library. The guards that keep attempts and published versions permanent are suspended
--      for these deletes only, inside this transaction;
--   2. publishes the post-test review copy, as the fictional content author. Question flags stay visible in the
--      question bank; a "flagged for faculty review" flag is the one publishing check this review copy accepts;
--   3. assigns it to the three fictional blocks;
--   4. lets three fictional residents sit it through the real attempt functions, graded with the real key:
--        Avery Lin, Block 2 (past)     46/50, results released
--        Blake Moreau, Block 2 (past)  33/50, below the Draft pass mark, results released
--        Casey Nguyen, Block 5 (now)   40/50, submitted, awaiting release by faculty
--      Answers are chosen by item position. No content is written here or read out.
do $$
declare
  c_title  constant text := 'POCUS End-of-Block Examination';
  c_demo   constant text := 'DEMO — POCUS block examination (fictional walkthrough)';
  c_note   constant text := 'REVIEW COPY: published in this demonstration only, so that fictional residents have results to show. '
                            || 'The departmental post-test remains a draft pending faculty sign-off. Settings shown are Draft placeholders, not program policy.';
  admin    constant uuid := 'fe000000-0000-4000-a000-000000000001';
  f1       constant uuid := 'fe000000-0000-4000-a000-000000000011';
  r_avery  constant uuid := 'fe000000-0000-4000-a000-000000000021';
  r_blake  constant uuid := 'fe000000-0000-4000-a000-000000000022';
  r_casey  constant uuid := 'fe000000-0000-4000-a000-000000000023';
  b_past   constant uuid := 'fe000000-0000-4000-a000-000000000031';
  b_now    constant uuid := 'fe000000-0000-4000-a000-000000000032';
  b_next   constant uuid := 'fe000000-0000-4000-a000-000000000033';
  v_exam uuid; v_ver uuid; v_status public.exam_status; n int;
  d_exam uuid; d_vers uuid[]; d_qvs uuid[]; d_qs uuid[];
  asg_past uuid; asg_now uuid; asg_next uuid;
  a_avery uuid; a_blake uuid; a_casey uuid;
  blk record;

  -- the sitting: who, which assignment, which item positions (0-based) they get wrong
  sit record;
  att uuid; detail jsonb; items jsonb;
begin
  -- ---- where we are --------------------------------------------------------------------------------------------
  if coalesce((select environment from public.deployment_settings), '') <> 'review' then
    raise exception 'post-test-results: this database is not a review database; nothing done';
  end if;
  if (select count(*) from public.profiles where id in (admin, f1, r_avery, r_blake, r_casey) and is_fixture) <> 5
     or (select count(*) from public.cohorts where id in (b_past, b_now, b_next) and is_fixture) <> 3 then
    raise exception 'post-test-results: the fictional fixtures are missing; run scripts/review/provision.sh first';
  end if;
  select e.id, v.id, v.status into v_exam, v_ver, v_status
    from public.exams e join public.exam_versions v on v.exam_id = e.id
   where e.title = c_title and e.reviewer_visible and e.archived_at is null;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'post-test-results: expected exactly one reviewer-visible "%" version, found %', c_title, n; end if;
  if exists (select 1 from public.attempts where exam_version_id = v_ver) then
    raise notice 'post-test-results: fictional results already present; nothing to do';
    return;
  end if;

  -- ---- 1. remove the DEMO exam -----------------------------------------------------------------------------------
  select id into d_exam from public.exams where title = c_demo;
  if d_exam is not null then
    select array_agg(id) into d_vers from public.exam_versions where exam_id = d_exam;
    select array_agg(distinct question_version_id) into d_qvs from public.exam_items where exam_version_id = any (d_vers);
    select array_agg(distinct question_id) into d_qs from public.question_versions where id = any (coalesce(d_qvs, '{}'));
    if exists (select 1 from public.exam_items where question_version_id = any (coalesce(d_qvs, '{}')) and not (exam_version_id = any (d_vers))) then
      raise exception 'post-test-results: DEMO questions are used by another exam; nothing done';
    end if;
    alter table public.responses disable trigger responses_no_delete;
    alter table public.attempts disable trigger attempts_no_delete;
    alter table public.exam_items disable trigger exam_items_guard;
    alter table public.exam_versions disable trigger exam_versions_guard;
    alter table public.question_versions disable trigger question_versions_guard;
    alter table public.question_keys disable trigger question_keys_guard;
    alter table public.question_version_media disable trigger question_media_guard;

    delete from public.responses where attempt_id in (select id from public.attempts where exam_version_id = any (d_vers));
    delete from public.attempts where exam_version_id = any (d_vers);
    delete from public.assignments where exam_version_id = any (d_vers);
    delete from public.exam_items where exam_version_id = any (d_vers);
    delete from public.accommodations where exam_id = d_exam;
    delete from public.exam_versions where id = any (d_vers);
    delete from public.exams where id = d_exam;
    delete from public.question_version_media where question_version_id = any (coalesce(d_qvs, '{}'));
    delete from public.question_keys where question_version_id = any (coalesce(d_qvs, '{}'));
    update public.questions set current_version_id = null where id = any (coalesce(d_qs, '{}'));
    delete from public.question_versions where question_id = any (coalesce(d_qs, '{}'));
    delete from public.questions where id = any (coalesce(d_qs, '{}'));

    alter table public.responses enable trigger responses_no_delete;
    alter table public.attempts enable trigger attempts_no_delete;
    alter table public.exam_items enable trigger exam_items_guard;
    alter table public.exam_versions enable trigger exam_versions_guard;
    alter table public.question_versions enable trigger question_versions_guard;
    alter table public.question_keys enable trigger question_keys_guard;
    alter table public.question_version_media enable trigger question_media_guard;
  end if;

  -- ---- 2. publish the review copy ----------------------------------------------------------------------------------
  if v_status = 'draft' then
    if exists (select 1 from public.exam_items ei join public.question_versions qv on qv.id = ei.question_version_id
                 left join public.question_keys k on k.question_version_id = qv.id
                where ei.exam_version_id = v_ver
                  and (qv.type <> 'single' or k.key is null or jsonb_array_length(coalesce(k.key -> 'correct', '[]')) <> 1
                       or btrim(qv.stem) = '' or jsonb_array_length(qv.options) < 2)) then
      raise exception 'post-test-results: an item is not a single-best-answer question with one keyed answer; nothing done';
    end if;
    if exists (select 1 from public.exam_items ei join public.question_version_media qvm on qvm.question_version_id = ei.question_version_id
                 join public.media_versions mv on mv.id = qvm.media_version_id join public.media_assets ma on ma.id = mv.asset_id
                where ei.exam_version_id = v_ver
                  and (mv.upload_status <> 'uploaded' or ma.authorization_status::text <> 'authorized' or not ma.deidentified
                       or ma.archived_at is not null or not ma.reviewer_visible)) then
      raise exception 'post-test-results: media not uploaded, authorized, de-identified and reviewer-visible; nothing done';
    end if;
    update public.exam_versions
       set instructions = case when coalesce(instructions, '') = '' then c_note else c_note || E'\n\n' || instructions end
     where id = v_ver and position('REVIEW COPY:' in coalesce(instructions, '')) = 0;
    update public.question_versions set locked = true
     where id in (select question_version_id from public.exam_items where exam_version_id = v_ver) and not locked;
    update public.exam_versions set status = 'published', published_at = now() - interval '100 days', published_by = admin where id = v_ver;
    insert into public.audit_log (actor, action, entity, entity_id, details)
    values (null, 'review_copy_published', 'exam_versions', v_ver::text,
            jsonb_build_object('note', 'Review copy only; owner-approved Dec 1, 2026; departmental post-test remains a draft'));
  end if;

  -- ---- 3. assignments (recorded as made by the fictional content author) ------------------------------------------
  perform set_config('request.jwt.claims', jsonb_build_object('sub', admin, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  insert into public.assignments (exam_version_id, cohort_id, note, created_by) values (v_ver, b_past, 'Review copy', admin) returning id into asg_past;
  insert into public.assignments (exam_version_id, cohort_id, note, created_by) values (v_ver, b_now, 'Review copy', admin) returning id into asg_now;
  insert into public.assignments (exam_version_id, cohort_id, note, created_by) values (v_ver, b_next, 'Review copy', admin) returning id into asg_next;

  -- ---- 4. fictional residents sit it -------------------------------------------------------------------------------
  for sit in
    select * from (values
      (r_avery, asg_past, 13, 5),   -- wrong where position % 13 = 5  →  4 wrong, 46/50
      (r_blake, asg_past, 3, 1),    -- wrong where position % 3 = 1   → 17 wrong, 33/50
      (r_casey, asg_now, 5, 2)      -- wrong where position % 5 = 2   → 10 wrong, 40/50
    ) s(uid, asg, modulus, remainder)
  loop
    perform set_config('request.jwt.claims', jsonb_build_object('sub', sit.uid, 'role', 'authenticated', 'aal', 'aal1')::text, true);
    att := public.start_attempt(sit.asg);
    select coalesce(jsonb_agg(jsonb_build_object(
             'item_id', ei.id,
             'response', jsonb_build_object('selected', jsonb_build_array(
                 case when ei.position % sit.modulus = sit.remainder
                      then (select o ->> 'id' from jsonb_array_elements(qv.options) o
                             where not ((o ->> 'id') = any (array(select jsonb_array_elements_text(k.key -> 'correct')))) limit 1)
                      else k.key -> 'correct' ->> 0 end)),
             'flagged', false, 'seq', 1)), '[]')
      into items
      from public.exam_items ei join public.question_versions qv on qv.id = ei.question_version_id
      join public.question_keys k on k.question_version_id = qv.id
     where ei.exam_version_id = v_ver;
    perform public.save_responses(att, items);
    perform public.submit_attempt(att);
    if sit.uid = r_avery then a_avery := att; elsif sit.uid = r_blake then a_blake := att; else a_casey := att; end if;
  end loop;

  -- faculty releases the past block's results
  perform set_config('request.jwt.claims', jsonb_build_object('sub', f1, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  if public.release_results(array[a_avery, a_blake]) <> 2 then raise exception 'post-test-results: results were not released'; end if;
  perform set_config('request.jwt.claims', '', true);

  -- ---- dates: the past block sat it ~10 weeks ago; windows match the blocks -----------------------------------------
  for blk in select c.id, c.start_date, c.end_date from public.cohorts c where c.id in (b_past, b_now, b_next) loop
    update public.assignments
       set opens_at = case when blk.id = b_next then blk.end_date::timestamptz - interval '7 days' else blk.start_date::timestamptz end,
           due_at = blk.end_date::timestamptz + interval '1 day'
     where exam_version_id = v_ver and cohort_id = blk.id;
  end loop;
  update public.attempts set started_at = now() - interval '74 days', submitted_at = now() - interval '74 days' + interval '41 minutes',
                             released_at = now() - interval '72 days' where id = a_avery;
  update public.attempts set started_at = now() - interval '73 days', submitted_at = now() - interval '73 days' + interval '48 minutes',
                             released_at = now() - interval '72 days' where id = a_blake;
  update public.attempts set started_at = now() - interval '2 days', submitted_at = now() - interval '2 days' + interval '45 minutes'
   where id = a_casey;

  -- ---- check -------------------------------------------------------------------------------------------------------
  if (select count(*) from public.attempts where exam_version_id = v_ver and status = 'submitted' and grading_status = 'complete') <> 3
     or (select count(*) from public.attempts where exam_version_id = v_ver and released_at is not null) <> 2
     or (select count(*) from public.responses r join public.attempts a on a.id = r.attempt_id where a.exam_version_id = v_ver) <> 150 then
    raise exception 'post-test-results: unexpected result counts; nothing done';
  end if;
  raise notice 'post-test-results: done (scores %)',
    (select string_agg(score_points::int || '/' || max_points::int, ', ' order by started_at) from public.attempts where exam_version_id = v_ver);
end $$;
