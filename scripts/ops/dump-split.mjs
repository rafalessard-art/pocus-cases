/**
 * Splits a pg_dump data file (as written by `supabase db dump --data-only`) into statements,
 * labelled by table. Used by the restore test; never prints row contents.
 *
 *   node scripts/ops/dump-split.mjs without <file> auth,storage   # the dump minus those schemas' rows
 */
import { readFileSync } from 'node:fs';

/** Ordered statements: [{ table: 'schema.name' | '(other)', sql }]. */
export function statements(text) {
  const out = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] === '\n' || text[i] === ' ' || text[i] === '\t' || text[i] === '\r') { i += 1; continue; }
    if (text.startsWith('--', i)) { const e = text.indexOf('\n', i); i = e < 0 ? text.length : e + 1; continue; }
    const head = text.slice(i, i + 300);
    const copy = head.match(/^COPY\s+"?(\w+)"?\."?(\w+)"?\s[^\n]*FROM stdin;\n/i);
    if (copy) {
      const end = text.indexOf('\n\\.\n', i);
      const stop = end < 0 ? text.length : end + 4;
      out.push({ table: `${copy[1]}.${copy[2]}`, sql: text.slice(i, stop) });
      i = stop;
      continue;
    }
    let j = i, q = false;
    for (; j < text.length; j += 1) {
      const c = text[j];
      if (c === "'") q = !q; // a doubled '' inside a string toggles twice
      else if (c === ';' && !q) break;
    }
    const sql = text.slice(i, j + 1);
    const ins = sql.match(/^INSERT\s+INTO\s+"?(\w+)"?\."?(\w+)"?/i);
    out.push({ table: ins ? `${ins[1]}.${ins[2]}` : '(other)', sql });
    i = j + 1;
  }
  return out;
}

/** Per-table chunks (statements of one table joined, in order). */
export function chunks(text) {
  const m = new Map();
  for (const s of statements(text)) m.set(s.table, (m.get(s.table) ?? '') + s.sql + '\n');
  return m;
}

if (process.argv[2] === 'without') {
  const drop = new Set(process.argv[4].split(','));
  for (const s of statements(readFileSync(process.argv[3], 'utf8'))) {
    if (s.table !== '(other)' && drop.has(s.table.split('.')[0])) continue;
    process.stdout.write(s.sql + '\n');
  }
}
