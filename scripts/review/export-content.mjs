#!/usr/bin/env node
/**
 * Selective export of ONE examination (and the media it uses) for the reviewer environment.
 * Runs on the Mac only. Reads the examination from a LOCAL database that was restored from the
 * encrypted hosted backup (scripts/ops/restore-test.sh --keep), and the files from that backup.
 * Nothing is read from or written to the US project.
 *
 *   SOURCE_DB_URL=postgresql://postgres:postgres@127.0.0.1:55322/postgres \
 *   BACKUP_DIR=/Volumes/POCUS-Backups/hosted/<backup> \
 *   OUT_DIR=/Volumes/POCUS-Backups/review-content/<date> \
 *   [EXCLUDE_FILE=/Volumes/POCUS-Backups/review-content/exclusions.json] \
 *   node scripts/review/export-content.mjs --list | --exam <exam-id> [--version <n>] [--convert]
 *
 * Included: the chosen examination version, its questions (current wording), answer keys, explanations,
 * media versions and files, and the course's domains, objectives and curriculum entries.
 * Never included: people, attempts, responses, evaluations, evidence, invitations, audit entries,
 * sign-in accounts, faculty review notes on questions (blanked), anyone's ids (authors are re-assigned
 * to the review owner on import).
 * Excluded with a reason (and listed for the owner's decision), together with the questions using them:
 *   media that is not authorized, not de-identified, archived, not uploaded, missing or changed in the
 *   backup, listed in EXCLUDE_FILE (e.g. unresolved provenance), or whose text looks like an identifier;
 *   questions whose own text looks like an identifier, or listed in EXCLUDE_FILE.
 * Videos that are not Apple-compatible H.264 are reported; with --convert they are re-encoded with
 * ffmpeg at visually lossless quality (CRF 16, same size and frame rate, no audio).
 *
 * Output (inside the encrypted image): content.json, files/, MANIFEST.json, DECISIONS.txt, SHA256SUMS.
 * A content-free summary (keys, reasons and counts only) goes to ./.wp4/.
 */
import pg from 'pg';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { identifierHits, sha256, texts, videoCodec } from './content-common.mjs';

const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const { SOURCE_DB_URL, BACKUP_DIR, OUT_DIR, EXCLUDE_FILE } = process.env;
if (!SOURCE_DB_URL) throw new Error('Set SOURCE_DB_URL (the local database restored from the backup)');
const src = new URL(SOURCE_DB_URL);
if (!/^(127\.0\.0\.1|localhost)$/.test(src.hostname)) throw new Error('The export reads only a LOCAL database restored from the encrypted backup, never a hosted project.');

const db = new pg.Client({ connectionString: SOURCE_DB_URL });
await db.connect();
await db.query('begin transaction read only');
const q = async (text, params = []) => (await db.query(text, params)).rows;

try {
  if (process.argv.includes('--list')) {
    const rows = await q(`select e.id, e.title, e.archived_at is not null as archived,
        (select jsonb_agg(jsonb_build_object('version', v.version, 'status', v.status, 'items', (select count(*) from public.exam_items i where i.exam_version_id = v.id)) order by v.version)
           from public.exam_versions v where v.exam_id = e.id) as versions
      from public.exams e order by e.created_at`);
    for (const r of rows) console.log(`${r.id}  ${r.title}${r.archived ? ' (archived)' : ''}  versions: ${(r.versions ?? []).map((v) => `v${v.version} ${v.status} ${v.items} items`).join('; ')}`);
    process.exit(0);
  }
  let examId = arg('--exam');
  const byTitle = arg('--exam-title');
  if (!examId && byTitle) {
    const found = await q(`select id from public.exams where title = $1 and archived_at is null`, [byTitle]);
    if (found.length !== 1) throw new Error(`expected one examination titled "${byTitle}", found ${found.length}`);
    examId = found[0].id;
  }
  if (!examId) throw new Error('Choose the examination: --list, then --exam <id> (or --exam-title "<title>")');
  if (!BACKUP_DIR || !existsSync(path.join(BACKUP_DIR, 'storage'))) throw new Error('Set BACKUP_DIR to the hosted backup that the source database was restored from (it holds storage/).');
  const okOut = OUT_DIR && (OUT_DIR.startsWith('/Volumes/POCUS-Backups/') || (process.env.REVIEW_CONTENT_TEST === '1' && OUT_DIR.startsWith(tmpdir())));
  if (!okOut) throw new Error('OUT_DIR must be inside the encrypted backup image (/Volumes/POCUS-Backups/…).');
  if (existsSync(OUT_DIR) && readdirSync(OUT_DIR).length) throw new Error('OUT_DIR is not empty; use a new folder.');
  const excl = EXCLUDE_FILE && existsSync(EXCLUDE_FILE) ? JSON.parse(readFileSync(EXCLUDE_FILE, 'utf8')) : {};
  const exclMedia = excl.media_keys ?? {};
  const exclQuestions = excl.question_keys ?? {};
  // Owner-approved metadata corrections for the REVIEW COPY only (the source is never changed),
  // e.g. { "corrections": { "PT-44-loop": { "description": "…" } } }. Text fields of media only.
  const corrections = excl.corrections ?? {};
  const CORRECTABLE = ['title', 'description', 'source', 'attribution', 'license'];

  // ---- the examination version ------------------------------------------------------------------
  const [exam] = await q(`select * from public.exams where id = $1`, [examId]);
  if (!exam) throw new Error('Examination not found');
  const wanted = arg('--version');
  const [ver] = wanted
    ? await q(`select * from public.exam_versions where exam_id = $1 and version = $2`, [examId, Number(wanted)])
    : await q(`select * from public.exam_versions where exam_id = $1 order by (status = 'draft') desc, version desc limit 1`, [examId]);
  if (!ver) throw new Error('Examination version not found');
  const [course] = await q(`select slug from public.courses where id = $1`, [exam.course_id]);
  const items = await q(`select * from public.exam_items where exam_version_id = $1 order by position`, [ver.id]);
  const qvIds = items.map((i) => i.question_version_id);
  const qvs = await q(`select * from public.question_versions where id = any($1)`, [qvIds]);
  const qById = Object.fromEntries((await q(`select * from public.questions where id = any($1)`, [qvs.map((v) => v.question_id)])).map((x) => [x.id, x]));
  const keys = Object.fromEntries((await q(`select * from public.question_keys where question_version_id = any($1)`, [qvIds])).map((k) => [k.question_version_id, k]));
  const qvm = await q(`select * from public.question_version_media where question_version_id = any($1) order by question_version_id, position`, [qvIds]);
  const mvs = Object.fromEntries((await q(`select * from public.media_versions where id = any($1)`, [qvm.map((x) => x.media_version_id)])).map((x) => [x.id, x]));
  const mas = Object.fromEntries((await q(`select * from public.media_assets where id = any($1)`, [Object.values(mvs).map((x) => x.asset_id)])).map((x) => [x.id, x]));
  const corrected = [];
  for (const a of Object.values(mas)) {
    const c = corrections[a.media_key];
    if (!c) continue;
    for (const [field, value] of Object.entries(c)) {
      if (!CORRECTABLE.includes(field) || typeof value !== 'string') throw new Error(`correction for ${a.media_key}: ${field} cannot be corrected`);
      a[field] = value;
      corrected.push(`${a.media_key}: ${field}`);
    }
  }
  const manifest = existsSync(path.join(BACKUP_DIR, 'MANIFEST.json')) ? JSON.parse(readFileSync(path.join(BACKUP_DIR, 'MANIFEST.json'), 'utf8')) : { files: [] };
  const backupSha = Object.fromEntries((manifest.files ?? []).map((f) => [f.key, f.sha256]));

  // ---- media decisions ------------------------------------------------------------------------------
  const mediaDecision = {};   // media_version_id -> { include, reasons[], codec, convert }
  for (const mv of Object.values(mvs)) {
    const a = mas[mv.asset_id];
    const reasons = [];
    if (a.authorization_status !== 'authorized') reasons.push(`authorization ${a.authorization_status}`);
    if (!a.deidentified) reasons.push('not marked de-identified');
    if (a.archived_at) reasons.push('archived');
    if (mv.upload_status !== 'uploaded') reasons.push(`file ${mv.upload_status}`);
    if (exclMedia[a.media_key]) reasons.push(`excluded by owner: ${exclMedia[a.media_key]}`);
    for (const [field, value] of [['title', a.title], ['description', a.description], ['source', a.source], ['attribution', a.attribution], ['license', a.license]]) {
      for (const h of identifierHits(value)) reasons.push(`${field} contains ${h}`);
    }
    const file = path.join(BACKUP_DIR, 'storage', 'exam-media', mv.storage_path);
    let codec = null;
    if (!existsSync(file)) reasons.push('file not in the backup');
    else {
      const buf = readFileSync(file);
      const sum = sha256(buf);
      if (mv.sha256 && sum !== mv.sha256) reasons.push('file differs from its recorded checksum');
      if (backupSha[`exam-media/${mv.storage_path}`] && backupSha[`exam-media/${mv.storage_path}`] !== sum) reasons.push('file differs from the backup manifest');
      if (a.kind === 'video') codec = videoCodec(buf);
    }
    mediaDecision[mv.id] = { include: reasons.length === 0, reasons, codec, key: a.media_key, version: mv.version };
  }
  for (const m of qvm) {
    for (const h of identifierHits(m.caption)) mediaDecision[m.media_version_id].reasons.push(`a question caption contains ${h}`), (mediaDecision[m.media_version_id].include = false);
  }

  // ---- question decisions ---------------------------------------------------------------------------
  const qvDecision = {};
  for (const v of qvs) {
    const question = qById[v.question_id];
    const reasons = [];
    const label = question.question_key ?? `item ${items.find((i) => i.question_version_id === v.id).position + 1}`;
    if (question.question_key && exclQuestions[question.question_key]) reasons.push(`excluded by owner: ${exclQuestions[question.question_key]}`);
    for (const [field, value] of [['stem', v.stem], ['options', texts(v.options).join(' ')], ['explanation', v.explanation], ['answer key', texts(keys[v.id]?.key).join(' ')]]) {
      for (const h of identifierHits(value)) reasons.push(`${field} contains ${h}`);
    }
    const media = qvm.filter((m) => m.question_version_id === v.id);
    const blocked = media.filter((m) => !mediaDecision[m.media_version_id].include);
    if (blocked.length) reasons.push(`uses excluded media: ${[...new Set(blocked.map((m) => mediaDecision[m.media_version_id].key))].join(', ')}`);
    if (v.type !== 'short_answer' && !keys[v.id]) reasons.push('no answer key');
    if (v.type === 'hotspot') reasons.push('hotspot questions are not supported by the exam player');
    qvDecision[v.id] = { include: reasons.length === 0, reasons, label };
  }
  for (const t of [exam.title, exam.description, ver.title, ver.instructions]) {
    if (identifierHits(t).length) throw new Error('The examination title, description or instructions look like they contain an identifier; correct them first.');
  }

  // ---- conversions ----------------------------------------------------------------------------------
  const keptItems = items.filter((i) => qvDecision[i.question_version_id].include);
  const keptQv = new Set(keptItems.map((i) => i.question_version_id));
  const keptQvm = qvm.filter((m) => keptQv.has(m.question_version_id));
  const keptMv = new Set(keptQvm.map((m) => m.media_version_id));
  const convert = process.argv.includes('--convert');
  mkdirSync(path.join(OUT_DIR, 'files', 'exam-media'), { recursive: true, mode: 0o700 });
  const outMv = [];
  for (const id of keptMv) {
    const mv = { ...mvs[id] };
    const d = mediaDecision[id];
    const from = path.join(BACKUP_DIR, 'storage', 'exam-media', mv.storage_path);
    if (d.codec && !d.codec.appleOk) {
      if (!convert) { d.convert = 'needed'; }
      else {
        const ff = spawnSync('ffmpeg', ['-version']);
        if (ff.status !== 0) throw new Error('ffmpeg is needed for --convert (brew install ffmpeg)');
        const newPath = mv.storage_path.replace(/\.[A-Za-z0-9]+$/, '') + '-h264.mp4';
        const to = path.join(OUT_DIR, 'files', 'exam-media', newPath);
        mkdirSync(path.dirname(to), { recursive: true });
        const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-i', from, '-an', '-c:v', 'libx264', '-preset', 'slow', '-crf', '16',
          '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-movflags', '+faststart', to]);
        if (r.status !== 0) throw new Error(`conversion failed for ${d.key}`);
        const buf = readFileSync(to);
        Object.assign(mv, { storage_path: newPath, mime_type: 'video/mp4', size_bytes: buf.length, sha256: sha256(buf),
          original_filename: (mv.original_filename || d.key).replace(/\.[A-Za-z0-9]+$/, '') + '.mp4' });
        d.convert = `converted from ${d.codec.codec} to H.264 (CRF 16)`;
        outMv.push(mv);
        continue;
      }
    }
    const to = path.join(OUT_DIR, 'files', 'exam-media', mv.storage_path);
    mkdirSync(path.dirname(to), { recursive: true });
    copyFileSync(from, to);
    outMv.push(mv);
  }
  if (Object.values(mediaDecision).some((d) => d.convert === 'needed')) {
    console.error('Some included videos are not Apple-compatible H.264. Re-run with --convert (needs ffmpeg) or exclude them.');
  }

  // ---- bundle -----------------------------------------------------------------------------------------
  const strip = (row, drop) => Object.fromEntries(Object.entries(row).filter(([k]) => !drop.includes(k)));
  const people = ['created_by', 'published_by', 'deidentified_by', 'updated_by', 'confirmed_by'];
  const assetIds = new Set(outMv.map((m) => m.asset_id));
  const content = {
    format: 1, course_slug: course.slug,
    exported_from: { exam_title: exam.title, version: ver.version, status: ver.status, at: new Date().toISOString() },
    tables: {
      media_assets: [...assetIds].map((id) => strip({ ...mas[id], current_version_id: outMv.find((m) => m.asset_id === id && m.id === mas[id].current_version_id)?.id ?? outMv.find((m) => m.asset_id === id).id }, [...people, 'reviewer_visible'])),
      media_versions: outMv.map((m) => strip({ ...m, error: null }, people)),
      questions: [...new Set(keptItems.map((i) => qvs.find((v) => v.id === i.question_version_id).question_id))]
        .map((qid) => strip({ ...qById[qid], current_version_id: qvs.find((v) => v.question_id === qid && keptQv.has(v.id)).id }, people)),
      question_versions: qvs.filter((v) => keptQv.has(v.id)).map((v) => strip({ ...v, review_note: '' }, people)),
      question_keys: qvs.filter((v) => keptQv.has(v.id) && keys[v.id]).map((v) => keys[v.id]),
      question_version_media: keptQvm,
      exams: [strip(exam, [...people, 'reviewer_visible'])],
      exam_versions: [strip(ver, people)],
      exam_items: keptItems.map((it, n) => ({ ...it, position: n })),
    },
    reference: {
      domains: await q(`select key, label, sort from public.domains where course_id = $1`, [exam.course_id]),
      learning_objectives: await q(`select * from public.learning_objectives where course_id = $1`, [exam.course_id]).then((r) => r.map((x) => strip(x, ['id', 'course_id', 'created_at']))),
      curriculum_items: await q(`select * from public.curriculum_items where course_id = $1`, [exam.course_id]).then((r) => r.map((x) => strip(x, ['id', 'course_id', 'created_at']))),
    },
  };
  for (const t of ['media_versions', 'questions', 'question_versions', 'exams']) {
    for (const r of content.tables[t]) for (const k of Object.keys(r)) if (people.includes(k)) delete r[k];
  }
  writeFileSync(path.join(OUT_DIR, 'content.json'), JSON.stringify(content), { mode: 0o600 });
  const blankedNotes = qvs.filter((v) => keptQv.has(v.id) && v.review_note).length;
  const manifestOut = {
    format: 1, at: content.exported_from.at,
    exam_id: exam.id, exam_version_id: ver.id, exam_version: ver.version, exam_status: ver.status,
    items: keptItems.length, items_in_source: items.length,
    question_version_ids: [...keptQv],
    media: outMv.map((m) => ({ media_version_id: m.id, asset_id: m.asset_id, storage_path: m.storage_path, sha256: m.sha256, size: m.size_bytes })),
    scored_items_without_key: 0,
  };
  writeFileSync(path.join(OUT_DIR, 'MANIFEST.json'), JSON.stringify(manifestOut, null, 2), { mode: 0o600 });

  // ---- decisions (keys, positions and reasons only — no question or media content) ------------------------
  const L = [];
  L.push(`Review content export · ${content.exported_from.at}`);
  L.push(`Examination version ${ver.version} (${ver.status}) · questions in source ${items.length} · included ${keptItems.length} · excluded ${items.length - keptItems.length}`);
  L.push(`Media used by the examination ${Object.keys(mvs).length} · included ${outMv.length} · excluded ${Object.values(mediaDecision).filter((d) => !d.include).length}`);
  L.push(`Answer keys exported ${content.tables.question_keys.length} (scored questions without a key: ${keptItems.filter((i) => { const v = qvs.find((x) => x.id === i.question_version_id); return v.type !== 'short_answer' && !keys[v.id]; }).length})`);
  L.push(`Faculty review notes blanked: ${blankedNotes} · authors removed (re-assigned to the review owner on import)`);
  L.push(`Metadata corrected in the review copy only (source unchanged): ${corrected.length ? corrected.join('; ') : 'none'}`);
  L.push('');
  L.push('EXCLUDED MEDIA (and the questions that use them)');
  for (const [id, d] of Object.entries(mediaDecision).filter(([, d]) => !d.include)) {
    const users = qvm.filter((m) => m.media_version_id === id).map((m) => qvDecision[m.question_version_id].label);
    L.push(`  ${d.key} v${d.version}: ${d.reasons.join('; ')} → questions: ${[...new Set(users)].join(', ')}`);
  }
  L.push('');
  L.push('INCLUDED MEDIA (check that each has clear provenance; add any that does not to the exclusion file)');
  L.push(`  ${outMv.map((m) => mediaDecision[m.id].key).sort().join(', ') || '(none)'}`);
  L.push('');
  L.push('EXCLUDED QUESTIONS');
  for (const it of items.filter((i) => !qvDecision[i.question_version_id].include)) {
    const d = qvDecision[it.question_version_id];
    L.push(`  #${it.position + 1} ${d.label}: ${d.reasons.join('; ')}`);
  }
  L.push('');
  L.push('VIDEO FORMAT');
  for (const d of Object.values(mediaDecision).filter((x) => x.codec)) {
    L.push(`  ${d.key}: ${d.codec.codec}${d.codec.profile ? ` ${d.codec.profile}` : ''} · ${d.codec.appleOk ? 'plays on Apple devices' : d.convert ?? 'NOT Apple-compatible'}${d.include ? '' : ' (excluded)'}`);
  }
  const expectItems = arg('--expect-items'), expectMedia = arg('--expect-media');
  const expectOk = (!expectItems || Number(expectItems) === keptItems.length) && (!expectMedia || Number(expectMedia) === outMv.length);
  if (expectItems || expectMedia) {
    L.push('');
    L.push(`EXPECTED ${expectItems ?? '?'} questions and ${expectMedia ?? '?'} media: ${expectOk ? 'MET' : `NOT MET (got ${keptItems.length} and ${outMv.length})`}`);
  }
  const decisions = L.join('\n') + '\n';
  writeFileSync(path.join(OUT_DIR, 'DECISIONS.txt'), decisions, { mode: 0o600 });

  const files = [];
  const walk = (d) => { for (const n of readdirSync(d)) { const p = path.join(d, n); statSync(p).isDirectory() ? walk(p) : files.push(p); } };
  walk(OUT_DIR);
  writeFileSync(path.join(OUT_DIR, 'SHA256SUMS'), files.filter((f) => !f.endsWith('SHA256SUMS')).sort()
    .map((f) => `${sha256(readFileSync(f))}  ${path.relative(OUT_DIR, f)}`).join('\n') + '\n', { mode: 0o600 });
  mkdirSync('.wp4', { recursive: true });
  const stamp = content.exported_from.at.slice(0, 16).replace(/[:T]/g, '-');
  writeFileSync(path.join('.wp4', `review-content-decisions-${stamp}.txt`), decisions, { mode: 0o600 });
  console.log(decisions);
  console.log(`Bundle written to ${OUT_DIR}`);
  if (!expectOk) process.exitCode = 1;
} finally {
  await db.query('rollback').catch(() => {});
  await db.end();
}
