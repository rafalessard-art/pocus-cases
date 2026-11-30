-- =============================================================================
-- Examination rehearsal for demonstration reviewers (and the owner)
--
-- Lets a reviewer sit a reviewer-visible examination in the real exam player and
-- see the real result page, WITHOUT any write: no attempt, no response, no score
-- is stored. Answers stay in the browser; this function only grades them with the
-- same scoring rules as a real attempt (public.score_item) and returns a result
-- shaped like get_my_result (full review), so the portal can reuse its result view.
--
--   rehearsal_exams()                      reviewer-visible exam versions to rehearse
--   rehearse_exam(version, responses)      grade answers held in the browser; writes nothing
--
-- Both are STABLE (read-only) and refuse everyone but reviewers and administrators.
-- =============================================================================

create or replace function public.rehearsal_exams()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not (public.is_reviewer() or public.is_admin()) then
    raise exception 'Not permitted' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'exam_version_id', v.id, 'exam_id', e.id, 'title', v.title, 'version', v.version, 'status', v.status,
             'time_limit_minutes', v.time_limit_minutes, 'pass_threshold_pct', v.pass_threshold_pct,
             'feedback_policy', v.feedback_policy, 'n_items', (select count(*) from public.exam_items ei where ei.exam_version_id = v.id))
           order by e.created_at, v.version desc)
      from public.exam_versions v join public.exams e on e.id = v.exam_id
     where e.reviewer_visible and e.archived_at is null and v.retired_at is null
       -- the newest version of each exam
       and v.version = (select max(v2.version) from public.exam_versions v2 where v2.exam_id = e.id and v2.retired_at is null)), '[]');
end $$;

create or replace function public.rehearse_exam(p_exam_version uuid, p_responses jsonb)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v public.exam_versions; v_course uuid; out jsonb; earned numeric; possible numeric; pending int;
begin
  if not (public.is_reviewer() or public.is_admin()) then
    raise exception 'The rehearsal is for demonstration reviewers and the owner' using errcode = '42501';
  end if;
  select * into v from public.exam_versions where id = p_exam_version;
  if not found or not public._exam_reviewer_visible(v.exam_id) then
    raise exception 'Examination not found' using errcode = 'P0002';
  end if;
  if p_responses is not null and jsonb_typeof(p_responses) <> 'object' then
    raise exception 'Responses must be an object keyed by item' using errcode = '22023';
  end if;
  select course_id into v_course from public.exams where id = v.exam_id;


  with x as (
    select ei.position + 1 as n, ei.id as item_id, qv.id as qv_id, qv.type, qv.domain_key, qv.objective_codes,
           coalesce(ei.points, qv.points) as possible, p_responses -> (ei.id::text) -> 'response' as response, s.is_correct, s.points as earned
      from public.exam_items ei
      join public.question_versions qv on qv.id = ei.question_version_id
      left join public.question_keys qk on qk.question_version_id = qv.id
      cross join lateral public.score_item(qv.type, qk.key, p_responses -> (ei.id::text) -> 'response', qv.scoring, coalesce(ei.points, qv.points)) s
     where ei.exam_version_id = v.id
  )
  select coalesce(sum(x.earned), 0), coalesce(sum(x.possible), 0), count(*) filter (where x.earned is null)::int,
         jsonb_build_object(
           'domains', coalesce((
             select jsonb_agg(jsonb_build_object('key', d.key, 'label', d.label, 'n_items', d.n, 'earned', d.earned,
                                                 'possible', d.possible, 'pending', d.pending,
                                                 'pct', case when d.possible > 0 and d.pending = 0 then round(100 * d.earned / d.possible, 1) end)
                    order by d.sort, d.label)
               from (select coalesce(y.domain_key, 'unassigned') as key,
                            coalesce(dm.label, case when y.domain_key is null then 'Unassigned' else y.domain_key end) as label,
                            coalesce(min(dm.sort), 999) as sort, count(*) as n, coalesce(sum(y.earned), 0) as earned,
                            sum(y.possible) as possible, count(*) filter (where y.earned is null) as pending
                       from x y left join public.domains dm on dm.key = y.domain_key and dm.course_id = v_course
                      group by 1, 2) d), '[]'),
           'objectives', coalesce((
             select jsonb_agg(jsonb_build_object('code', o.code, 'title', o.title, 'n_items', o.n, 'earned', o.earned, 'possible', o.possible,
                                                 'pct', case when o.possible > 0 and o.pending = 0 then round(100 * o.earned / o.possible, 1) end)
                    order by o.code)
               from (select c as code, lo.title, count(*) as n, coalesce(sum(y.earned), 0) as earned, sum(y.possible) as possible,
                            count(*) filter (where y.earned is null) as pending
                       from x y cross join lateral unnest(y.objective_codes) c
                       left join public.learning_objectives lo on lo.code = c and lo.course_id = v_course
                      group by c, lo.title) o), '[]'),
           'items', coalesce((
             select jsonb_agg(jsonb_build_object(
                      'number', y.n, 'item_id', y.item_id, 'type', y.type, 'stem', qv.stem, 'options', qv.options, 'explanation', qv.explanation,
                      'key', qk.key, 'response', y.response, 'is_correct', y.is_correct, 'points_awarded', y.earned, 'points', y.possible,
                      'media', coalesce((select jsonb_agg(jsonb_build_object('path', mv.storage_path, 'kind', ma.kind, 'mime', mv.mime_type,
                                             'width', mv.width, 'height', mv.height, 'caption', qvm.caption) order by qvm.position)
                                           from public.question_version_media qvm
                                           join public.media_versions mv on mv.id = qvm.media_version_id
                                           join public.media_assets ma on ma.id = mv.asset_id
                                          where qvm.question_version_id = qv.id and ma.reviewer_visible and ma.archived_at is null), '[]'))
                    order by y.n)
               from x y join public.question_versions qv on qv.id = y.qv_id
               left join public.question_keys qk on qk.question_version_id = qv.id), '[]'))
    into earned, possible, pending, out
    from x;

  return out || jsonb_build_object(
    'rehearsal', true, 'title', v.title, 'status', 'submitted', 'released', true, 'attempt_no', 0,
    'resident_feedback_policy', v.feedback_policy, 'feedback_policy', 'full_review',
    'score_points', round(earned, 2), 'max_points', possible, 'pending_items', pending,
    'score_pct', case when possible > 0 then round(100 * earned / possible, 2) end,
    'passed', case when pending = 0 and v.pass_threshold_pct is not null and possible > 0
                   then 100 * earned / possible >= v.pass_threshold_pct end,
    'pass_threshold_pct', v.pass_threshold_pct);
end $$;

revoke all on function public.rehearsal_exams() from public, anon;
revoke all on function public.rehearse_exam(uuid, jsonb) from public, anon;
grant execute on function public.rehearsal_exams() to authenticated, service_role;
grant execute on function public.rehearse_exam(uuid, jsonb) to authenticated, service_role;
