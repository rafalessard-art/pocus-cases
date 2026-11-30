/**
 * Shared rules for the selective examination export/import (reviewer environment).
 * Nothing here reads or prints content; it only defines what is screened and how.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

/** The same patterns as public.assert_no_identifiers: 6+ digit numbers, dates, MRN/DOB/health-card words. */
export function identifierHits(text) {
  if (typeof text !== 'string' || !text.trim()) return [];
  const hits = [];
  if (/\d{6,}/.test(text)) hits.push('a number of 6+ digits');
  if (/(^|[^0-9A-Za-z])\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}(?![0-9A-Za-z])/.test(text)) hits.push('a date');
  if (/(^|[^A-Za-z])(mrn|dob|d\.o\.b|date of birth|health card|ohip|patient name)(?![A-Za-z])/i.test(text)) hits.push('an MRN/DOB/health-card word');
  return hits;
}

/** Every text field of a JSON value (options, keys), flattened. */
export function texts(value) {
  if (value == null) return [];
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(texts);
  if (typeof value === 'object') return Object.values(value).flatMap(texts);
  return [];
}

export const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
export const sha256File = (p) => sha256(readFileSync(p));

/**
 * Video codec of an MP4/MOV/WebM file, from its container boxes (no external tools).
 * Returns { container, codec, profile, appleOk }.
 *   appleOk: plays in Safari on Mac, iPhone and iPad and in Chrome/Firefox (H.264 up to High profile, 8-bit 4:2:0).
 */
export function videoCodec(buf) {
  const head = buf.subarray(0, Math.min(buf.length, 64));
  if (head.includes(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) {
    const s = buf.subarray(0, Math.min(buf.length, 4096)).toString('latin1');
    const codec = s.includes('V_VP9') ? 'VP9' : s.includes('V_VP8') ? 'VP8' : s.includes('V_AV1') ? 'AV1' : 'unknown';
    return { container: 'webm', codec, profile: null, appleOk: false };
  }
  const find = (tag) => buf.indexOf(Buffer.from(tag, 'latin1'));
  for (const [tag, codec] of [['avc1', 'H.264'], ['avc3', 'H.264'], ['hvc1', 'HEVC'], ['hev1', 'HEVC'], ['av01', 'AV1'], ['vp09', 'VP9'], ['mp4v', 'MPEG-4 Part 2']]) {
    const at = find(tag);
    if (at < 0) continue;
    if (codec !== 'H.264') return { container: 'mp4', codec, profile: null, appleOk: false };
    const c = buf.indexOf(Buffer.from('avcC', 'latin1'), at);
    const profileIdc = c > 0 ? buf[c + 5] : null;
    const names = { 66: 'Baseline', 77: 'Main', 88: 'Extended', 100: 'High', 110: 'High 10', 122: 'High 4:2:2', 244: 'High 4:4:4' };
    const profile = profileIdc == null ? null : names[profileIdc] ?? `profile ${profileIdc}`;
    return { container: 'mp4', codec, profile, appleOk: profileIdc == null || [66, 77, 88, 100].includes(profileIdc) };
  }
  return { container: 'unknown', codec: 'unknown', profile: null, appleOk: false };
}

/** Insert order for the content tables (foreign keys first). */
export const CONTENT_TABLES = [
  'media_assets', 'media_versions', 'questions', 'question_versions', 'question_keys', 'question_version_media',
  'exams', 'exam_versions', 'exam_items',
];
