-- Rollback of 20261201000100_exam_rehearsal.sql (read-only functions; no data to restore).
drop function if exists public.rehearse_exam(uuid, jsonb);
drop function if exists public.rehearsal_exams();
