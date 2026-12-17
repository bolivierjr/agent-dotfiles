#!/usr/bin/env node
// Check the verifier's findings mechanically, compute the verdict and render the report.
//
//   node findings.mjs <run_dir>
//
// Reads <run_dir>/target.json (written at setup), <run_dir>/findings.json (the verifier's output)
// and <run_dir>/lanes.json; writes <run_dir>/findings.checked.json and <run_dir>/report.md, and
// prints the verdict line. Exits 1 when a finding failed the format checks: send the reasons back
// to the verifier. The schema and the rows are in references/verifier.md; this script enforces them.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const runDir = process.argv[2];
if (!runDir) {
  console.error('usage: findings.mjs <run_dir>');
  process.exit(2);
}
const read = (name) => JSON.parse(readFileSync(join(runDir, name), 'utf8'));
const target = read('target.json');
const input = read('findings.json');
const lanes = read('lanes.json');
// A follow-up review: previous.json lists the earlier run's must-fix and should-fix findings.
const previous = existsSync(join(runDir, 'previous.json')) ? read('previous.json') : null;
if (!input || !Array.isArray(input.findings) || (input.rejected !== undefined && !Array.isArray(input.rejected))) {
  console.error('findings.json must be an object with a "findings" array (and "rejected", if present, an array)');
  process.exit(1);
}

const ROWS = {
  R1: { severity: 'must-fix', categories: ['correctness', 'security'] },
  R2: { severity: 'must-fix', categories: ['convention'] },
  R3: { severity: 'must-fix', categories: ['spec', 'decision'] },
  R4: { severity: 'must-fix', categories: ['test', 'security'] },
  R5: { severity: 'should-fix', categories: ['test', 'spec'] },
  R6: { severity: 'should-fix', categories: ['convention', 'docs', 'correctness'] },
  R7: { severity: 'nit', categories: ['cleanup', 'reuse', 'simplification', 'efficiency', 'docs'] },
  R8: { severity: 'pre-existing', categories: null },
};
const nonEmpty = (s) => typeof s === 'string' && s.trim().length > 0;
const norm = (s, fn) => (typeof s === 'string' ? fn(s.trim()) : s);
const isMustFixRow = (row) => ROWS[row]?.severity === 'must-fix';

// The first reason a finding can't be counted, or null.
function formatProblem(f) {
  const row = ROWS[f.row];
  if (typeof f.row !== 'string' || !Object.hasOwn(ROWS, f.row)) return `row "${f.row}" is not R1-R8`;
  if (row.categories && !row.categories.includes(f.category)) {
    return `category "${f.category}" does not fit ${f.row} (${row.categories.join(', ')})`;
  }
  if (!['confirmed', 'plausible'].includes(f.confidence)) return `confidence "${f.confidence}" is not confirmed or plausible`;
  if (!nonEmpty(f.title)) return 'no title';
  // A posted review shows why and fix in the open, so both stay short; the proof goes in a fold.
  if (!nonEmpty(f.why)) return 'no "why": one or two sentences for the PR author';
  if (f.why.length > 280) return `"why" is ${f.why.length} characters; keep it to 280`;
  if (f.fix !== undefined && (typeof f.fix !== 'string' || f.fix.length > 280)) return '"fix" must be text of at most 280 characters';
  if (f.evidence !== undefined && (!Array.isArray(f.evidence) || f.evidence.some((e) => !['trace', 'command', 'mutant', 'doc'].includes(e?.kind) || !nonEmpty(e.detail)))) {
    return 'evidence needs kind (trace, command, mutant or doc) and detail for each entry';
  }
  return null;
}

const counted = [];
const flagged = [];
const EVIDENCE_KINDS = ['trace', 'command', 'mutant', 'doc'];
const badEvidence = (list) => !Array.isArray(list) || list.some((e) => !EVIDENCE_KINDS.includes(e?.kind) || !nonEmpty(e.detail));
// Finding ids become comment markers and link keys, so they must be unique and marker-safe.
const ids = input.findings.map((raw, i) => (raw && typeof raw === 'object' ? raw.id ?? `F${i + 1}` : null));
for (const [i, raw] of input.findings.entries()) {
  if (!raw || typeof raw !== 'object') {
    flagged.push({ title: `finding ${i + 1}`, reason: 'expected a finding object' });
    continue;
  }
  const f = {
    ...raw,
    id: raw.id ?? `F${i + 1}`,
    category: norm(raw.category, (s) => s.toLowerCase()),
    confidence: norm(raw.confidence, (s) => s.toLowerCase()),
    row: norm(raw.row, (s) => s.toUpperCase()),
    checks: [],
  };
  const problem = typeof f.id !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(f.id) ? `id "${f.id}" must be 1-40 letters, digits, - or _`
    : ids.indexOf(f.id) !== i ? `id "${f.id}" is used by more than one finding`
    : formatProblem(f);
  if (problem) {
    flagged.push({ ...f, reason: problem });
    continue;
  }
  f.severity = ROWS[f.row].severity;
  if (f.confidence === 'confirmed') {
    const evidence = f.evidence ?? [];
    const reasons = [];
    if (evidence.length === 0) reasons.push('no evidence attached');
    if (isMustFixRow(f.row) && !nonEmpty(f.harm)) reasons.push('no harm named');
    if (isMustFixRow(f.row) && !nonEmpty(f.intent)) reasons.push('no intent check recorded');
    if (f.row === 'R4' && !evidence.some((e) => e.kind === 'mutant')) reasons.push('R4 needs a mutant result');
    if (reasons.length) {
      f.confidence = 'plausible';
      f.checks.push(`moved to plausible: ${reasons.join('; ')}`);
    }
  }
  if (f.confidence === 'plausible' && isMustFixRow(f.row) && !nonEmpty(f.tried)) {
    flagged.push({ ...f, reason: 'a plausible must-fix needs "tried": what was checked and what would settle it' });
    continue;
  }
  counted.push(f);
}
// Every earlier finding gets a status. A still-open one is the same issue as exactly one current
// finding, which carries its id in previous_id; fixed and gone ones need evidence.
const STATUS = ['fixed', 'open', 'gone'];
const since = [];
if (previous) {
  const given = Array.isArray(input.previous) ? input.previous : [];
  if (!Array.isArray(input.previous)) flagged.push({ title: 'previous', reason: 'a follow-up review needs a "previous" array with a status for each earlier finding' });
  for (const old of previous.findings) {
    const entries = given.filter((e) => e?.id === old.id);
    const entry = entries[0];
    const linked = counted.filter((f) => f.previous_id === old.id);
    let reason = null;
    if (entries.length !== 1) reason = `earlier finding ${old.id} needs exactly one status entry, has ${entries.length}`;
    else if (!STATUS.includes(entry.status)) reason = `earlier finding ${old.id}: status must be fixed, open or gone`;
    else if (entry.status === 'open' && linked.length !== 1) reason = `earlier finding ${old.id} is open, so exactly one current finding needs previous_id "${old.id}"`;
    else if (entry.status !== 'open' && linked.length) reason = `earlier finding ${old.id} is ${entry.status}, but a current finding names it in previous_id`;
    else if (entry.status !== 'open' && (badEvidence(entry.evidence) || !entry.evidence.length)) reason = `earlier finding ${old.id} is ${entry.status} and needs evidence: kind (trace, command, mutant or doc) and detail`;
    if (reason) flagged.push({ title: old.title, reason });
    else since.push({ ...old, status: entry.status, evidence: entry.evidence ?? [], current_id: linked[0]?.id ?? null });
  }
  for (const e of given) if (!previous.findings.some((old) => old.id === e?.id)) flagged.push({ title: String(e?.id), reason: 'a status for an earlier finding that does not exist' });
}
for (const f of counted) {
  if (f.previous_id !== undefined && !since.some((x) => x.id === f.previous_id && x.status === 'open')) {
    flagged.push({ title: f.title, reason: `previous_id "${f.previous_id}" does not name an open earlier finding` });
  }
}
const rejected = input.rejected ?? [];
for (const r of rejected) {
  if (!nonEmpty(r?.title) || !nonEmpty(r?.reason)) {
    flagged.push({ title: r?.title ?? '(untitled rejection)', reason: 'a rejection needs a title and a reason that cites code or a doc' });
  }
}

const confirmed = (sev) => counted.filter((f) => f.severity === sev && f.confidence === 'confirmed');
const mustFix = confirmed('must-fix');
const shouldFix = confirmed('should-fix');
const nits = confirmed('nit');
const questions = counted.filter((f) => f.confidence === 'plausible' && f.severity !== 'pre-existing');
const preExisting = counted.filter((f) => f.severity === 'pre-existing');
const skipped = lanes.filter((l) => l.status === 'Skipped').map((l) => l.lane);
const incomplete = skipped.includes('code-review') || !lanes.some((l) => l.lane === 'code-review');

// A finding that failed the checks but claims a must-fix row still keeps the verdict off "ship".
let verdict = 'ship';
if (mustFix.length) verdict = 'needs work';
else if (shouldFix.length || flagged.some((f) => isMustFixRow(f.row)) || questions.some((f) => f.severity === 'must-fix')) {
  verdict = 'ship with fixes';
}
const verdictText = `${verdict}${incomplete ? ' (incomplete: code-review did not run)' : ''}`;
const skippedNote = skipped.length ? ` · skipped: ${skipped.join(', ')}` : '';
const counts = `${mustFix.length} must-fix, ${shouldFix.length} should-fix, ${nits.length} nit, ${questions.length} question, ${preExisting.length} pre-existing`;

const details = (title, body) => `<details><summary><b>${title}</b></summary>\n\n${body}\n</details>\n`;
const cell = (s) => String(s ?? '').replace(/\r?\n/g, ' ').replace(/\|/g, '\\|');
const lanesOf = (l) => (Array.isArray(l) && l.length ? l.join(', ') : 'unknown lane');
function renderFinding(f, n, withSeverity) {
  const loc = f.file ? ` · \`${f.file}${f.line ? `:${f.line}` : ''}\`` : '';
  const lines = [`### ${n}. ${withSeverity ? `${f.severity}: ` : ''}${f.title}${loc}`, ''];
  lines.push(`${f.row} · ${f.category} · ${f.confidence} · found by ${lanesOf(f.lanes)}`, '');
  for (const [label, value] of [['Why', f.why], ['Failure scenario', f.failure_scenario], ['Harm', f.harm], ['Intent check', f.intent], ['Tried', f.tried]]) {
    if (nonEmpty(value)) lines.push(`**${label}:** ${value}`, '');
  }
  for (const e of f.evidence ?? []) lines.push(`- Evidence (${e.kind ?? 'note'}): ${e.detail}`);
  if ((f.evidence ?? []).length) lines.push('');
  if (nonEmpty(f.fix)) lines.push(`**Fix:** ${f.fix}`, '');
  for (const c of f.checks) lines.push(`_${c}_`, '');
  return lines.join('\n');
}
const section = (title, list, { collapsed = false, withSeverity = false } = {}) => {
  if (!list.length) return null;
  const body = list.map((f, i) => renderFinding(f, i + 1, withSeverity)).join('\n');
  return collapsed ? details(`${title} (${list.length})`, body) : `## ${title} (${list.length})\n\n${body}\n`;
};
const bullets = (list, fn) => list.map((x) => `- ${fn(x)}`).join('\n');

const header = [`# pr-panel review${target.pr ? ` of PR #${target.pr}` : ''}${target.title ? `: ${target.title}` : ''}`, ''];
header.push(`**Verdict: ${verdictText}** · ${counts} · ${rejected.length} rejected${skippedNote}`, '');
if (target.base && target.head) {
  header.push(`Reviewed \`${target.base.slice(0, 10)}...${target.head.slice(0, 10)}\`${target.repo ? ` in ${target.repo}` : ''}.`, '');
}
if (nonEmpty(input.summary)) header.push(input.summary, '');
if (previous) {
  const n = (st) => since.filter((x) => x.status === st).length;
  header.push(`## Since the last review (\`${previous.head.slice(0, 10)}\`)`, '', `${n('fixed')} fixed, ${n('open')} still open, ${n('gone')} no longer applies.`, '');
  for (const x of since) header.push(`- ${x.status}: ${x.title}${x.current_id ? ` (now ${x.current_id})` : ''}${x.evidence.length ? `: ${x.evidence.map((e) => e.detail).join(' ')}` : ''}`);
  if (since.length) header.push('');
}
// Everything below must-fix and should-fix. The posted review puts this in one collapsed section.
const rest = [
  section('Questions (not verified)', questions, { withSeverity: true }),
  section('Nits', nits, { collapsed: true }),
  section('Pre-existing, not blocking', preExisting, { collapsed: true }),
];
if (flagged.length) rest.push(details(`Not counted: failed the format checks (${flagged.length})`, bullets(flagged, (f) => `${f.title ?? f.id}: ${f.reason}`)));
if (rejected.length) rest.push(details(`Rejected by the verifier (${rejected.length})`, bullets(rejected, (r) => `${r.title} (${lanesOf(r.lanes)}): ${r.reason}`)));
if ((input.strengths ?? []).length) rest.push(details('Strengths', bullets(input.strengths, (s) => s)));
rest.push(details('Lanes', `| Lane | Status | Note |\n|---|---|---|\n${lanes.map((l) => `| ${cell(l.lane)} | ${cell(l.status)} | ${cell(l.note)} |`).join('\n')}`));
const out = [...header, section('Must fix', mustFix), section('Should fix', shouldFix), ...rest];

const report = out.filter((part) => part !== null).join('\n');
// The follow-up data is part of what --verify compares, so previous.json can't change after validation.
const followUp = previous ? { head: previous.head, review_url: previous.review_url, items: since } : null;
const checked = { target, verdict, incomplete, skipped, counted, flagged, rejected, followUp };
const json = JSON.stringify(checked, null, 2);
if (process.argv[3] === '--verify') {
  // Re-render from the current inputs so stale files cannot authorize a different review.
  if (flagged.length || json !== readFileSync(join(runDir, 'findings.checked.json'), 'utf8') ||
      report !== readFileSync(join(runDir, 'report.md'), 'utf8')) {
    console.error('Validation failed or the saved review changed. Recheck the findings before posting.');
    process.exit(1);
  }
  // post.mjs renders the posted review from this data; the full report stays local.
  const skippedLanes = lanes.filter((l) => l.status === 'Skipped').map((l) => ({ lane: l.lane, note: l.note ?? '' }));
  process.stdout.write(JSON.stringify({ target, verdict, incomplete, counted, report, strengths: input.strengths ?? [], skippedLanes, followUp }));
} else {
  writeFileSync(join(runDir, 'report.md'), report);
  writeFileSync(join(runDir, 'findings.checked.json'), json);
  console.log(`Verdict: ${verdictText} · ${counts}, ${flagged.length} not counted, ${rejected.length} rejected${skippedNote}`);
  console.log(`report: ${join(runDir, 'report.md')}`);
}
if (flagged.length) {
  console.error(`${flagged.length} finding(s) failed the format checks:`);
  for (const f of flagged) console.error(`  ${f.title ?? f.id}: ${f.reason}`);
  process.exit(1);
}
