#!/usr/bin/env node
// Build, and with --send post, one COMMENT review. Confirmed must-fix and should-fix findings go
// inline where GitHub can anchor them. The body holds a short verdict header, any of those it couldn't
// anchor, and one collapsed section, labelled with its contents, holding questions, nits,
// pre-existing findings and strengths.
//
//   node post.mjs <run_dir> [--send]
//   node post.mjs <run_dir> --edit <review-id> [--send]
//
// --edit replaces the body of an earlier pr-panel review on the same commit and edits its inline
// comments in place, matched by their <!-- pr-panel: <id> --> markers. It refuses when the inline
// findings differ from the posted ones, since GitHub can't add comments to a submitted review.
//
// Reads <run_dir>/target.json, <run_dir>/findings.checked.json and <run_dir>/report.md, and takes
// the diff from the repository at target.root. Writes <run_dir>/review-payload.json. Without --send it posts nothing and prints
// what it would post. A finding on a line outside the diff's hunks stays in the body only, since
// GitHub refuses the whole review (422) when one comment's line is not in the diff.

import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ghApi, isPanelReview, markerOf } from './github.mjs';
import { execFileSync } from 'node:child_process';

const runDir = process.argv[2];
const send = process.argv.includes('--send');
const editAt = process.argv.indexOf('--edit');
const editId = editAt >= 0 ? process.argv[editAt + 1] : null;
if (!runDir || (editAt >= 0 && !/^\d+$/.test(editId ?? ''))) {
  console.error('usage: post.mjs <run_dir> [--send] | post.mjs <run_dir> --edit <review-id> [--send]');
  process.exit(2);
}
const checked = JSON.parse(execFileSync(process.execPath, [join(import.meta.dirname, 'findings.mjs'), runDir, '--verify'], {
  encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'],
}));
const { target } = checked;
const sha = /^[a-f0-9]{40}$/;
if (!/^[\w.-]+\/[\w.-]+$/.test(target?.repo) || !/^[1-9]\d*$/.test(target.pr) ||
    !sha.test(target.base) || !sha.test(target.head) || !target.root) {
  console.error('target.json needs repo (owner/name), pr, base, head and root');
  process.exit(2);
}

// The diff comes from the repository itself, so posting works after the worktree is removed. The
// flags pin the format whatever the user's git config says.
const diff = execFileSync(
  'git',
  ['-C', target.root, '-c', 'core.quotePath=false', 'diff', '--no-color', '--no-ext-diff', '--no-textconv', '-M', '--src-prefix=a/', '--dst-prefix=b/', '-U3', target.base, target.head],
  { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 },
);

// Paths git still quotes (", \, control characters) come C-style escaped, with octal bytes.
function unquote(p) {
  if (!p.startsWith('"')) return p;
  const bytes = [];
  for (let i = 1; i < p.length - 1; i += 1) {
    const ch = p[i];
    if (ch !== '\\') {
      bytes.push(...Buffer.from(ch, 'utf8'));
      continue;
    }
    const next = p[i + 1];
    if (/[0-7]/.test(next)) {
      bytes.push(parseInt(p.slice(i + 1, i + 4), 8));
      i += 3;
    } else {
      bytes.push({ n: 10, t: 9, r: 13, '"': 34, '\\': 92 }[next] ?? next.charCodeAt(0));
      i += 1;
    }
  }
  return Buffer.from(bytes).toString('utf8');
}
const headerPath = (rest) => {
  const p = unquote(rest.replace(/\t$/, ''));
  return p === '/dev/null' ? null : p.replace(/^b\//, '');
};

// Lines on the new side that GitHub accepts a comment on: added and context lines inside hunks.
// Hunk bodies are consumed by count, so a content line starting with "+++" is never read as a header.
const anchorable = new Map();
const lines = diff.split('\n');
let file = null;
for (let i = 0; i < lines.length; i += 1) {
  const l = lines[i];
  if (l.startsWith('--- ') && lines[i + 1]?.startsWith('+++ ')) {
    file = headerPath(lines[i + 1].slice(4));
    if (file && !anchorable.has(file)) anchorable.set(file, new Set());
    i += 1;
    continue;
  }
  const hunk = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(l);
  if (!hunk) continue;
  let oldLeft = hunk[1] === undefined ? 1 : Number(hunk[1]);
  let newLeft = hunk[3] === undefined ? 1 : Number(hunk[3]);
  let line = Number(hunk[2]);
  while ((oldLeft > 0 || newLeft > 0) && i + 1 < lines.length) {
    i += 1;
    const body = lines[i];
    if (body.startsWith('\\')) continue; // "\ No newline at end of file"
    if (body.startsWith('+')) {
      if (file) anchorable.get(file).add(line);
      line += 1;
      newLeft -= 1;
    } else if (body.startsWith('-')) {
      oldLeft -= 1;
    } else {
      if (file) anchorable.get(file).add(line);
      line += 1;
      oldLeft -= 1;
      newLeft -= 1;
    }
  }
}

// Confirmed must-fix and should-fix findings go inline. One that can't be anchored to a line in the
// diff is shown in the body instead; everything else sits in one collapsed section.
// Labels follow Conventional Comments. Should-fix is a real problem the author is expected to fix,
// not an optional suggestion, so it is an issue that doesn't hold the merge.
const LABEL = { 'must-fix': '🔴 issue (blocking)', 'should-fix': '🟡 issue (non-blocking)' };
// One posted finding: title, why and fix in the open, and the proof in a collapsed Evidence fold.
function entry(f, label, withLocation) {
  const where = withLocation && f.file ? ` · \`${f.file}${Number.isInteger(f.line) ? `:${f.line}` : ''}\`` : '';
  const earlier = earlierLinkOf(f);
  const lines = [`**${label}:** ${f.title}${where}${earlier ? ` · ${earlier}` : ''}`, '', f.why];
  if (f.fix) lines.push('', `**Fix:** ${f.fix}`);
  const proof = [];
  if (f.failure_scenario) proof.push(f.failure_scenario, '');
  if (f.confidence !== 'confirmed' && f.tried) proof.push(`**Unsettled:** ${f.tried}`, '');
  for (const e of f.evidence ?? []) proof.push(`- ${e.detail}`);
  if (proof.length) lines.push('', `<details><summary>Evidence</summary>\n\n${proof.join('\n').trim()}\n</details>`);
  return `${lines.join('\n')}\n`;
}
const comments = [];
const bodyOnly = [];
// A follow-up links a still-open finding to its earlier comment instead of posting it again.
const followUp = checked.followUp;
const earlierUrl = new Map((followUp?.items ?? []).filter((x) => x.status === 'open' && x.url).map((x) => [x.current_id, x.url]));
const earlierText = (x) => `earlier ${x.link === 'review' ? 'review' : 'comment'}`;
const earlierOf = new Map((followUp?.items ?? []).filter((x) => x.current_id).map((x) => [x.current_id, x]));
function earlierLinkOf(f) {
  const x = earlierOf.get(f.id);
  // Findings in the "Still open" section show their link there; every other still-open one shows it here.
  return x?.url && !linked.some((l) => l.id === f.id) ? `[${earlierText(x)}](${x.url})` : '';
}
const linked = checked.counted.filter((f) => f.confidence === 'confirmed' && LABEL[f.severity] && earlierUrl.has(f.id));

// The receipt the next follow-up reads: the review this run posted, and a snapshot of the findings it
// tracks (confirmed must-fix and should-fix, plus any still-open earlier finding that has a thread,
// whatever it's rated now), so later changes to the run's files can't change what a follow-up links.
function writeReceipt(reviewId) {
  const findings = checked.counted
    .filter((f) => (f.confidence === 'confirmed' && LABEL[f.severity]) || (f.previous_id && earlierOf.get(f.id)?.url))
    .map((f) => {
      const x = earlierOf.get(f.id);
      return { id: f.id, severity: f.severity, confidence: f.confidence, title: f.title, file: f.file ?? null, line: f.line ?? null, why: f.why ?? '', carried_url: x?.link === 'comment' ? x.url : null };
    });
  try {
    writeFileSync(join(runDir, 'posted.json'), JSON.stringify({ review_id: reviewId, head: target.head, posted_at: new Date().toISOString(), findings }, null, 2));
  } catch (e) {
    console.error(`warning: the review is on GitHub, but posted.json couldn't be written (${e.message}). Don't post it again. The next follow-up will treat this PR as a first review.`);
  }
}
for (const f of checked.counted) {
  if (f.confidence !== 'confirmed' || !LABEL[f.severity] || earlierUrl.has(f.id)) continue;
  if (!f.file || !Number.isInteger(f.line) || !anchorable.get(f.file)?.has(f.line)) {
    bodyOnly.push(f);
    continue;
  }
  comments.push({ path: f.file, line: f.line, side: 'RIGHT', body: `<!-- pr-panel: ${f.id} -->\n${entry(f, LABEL[f.severity], false).trim()}` });
}

// The posted review is lean: the PR author already knows what the PR does, and the full report, with
// the verifier's working, rows and lanes, stays local. Findings use the inline comments' form.
const short = (sha) => sha.slice(0, 10);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const confirmedOf = (sev) => checked.counted.filter((f) => f.confidence === 'confirmed' && f.severity === sev);
const questions = checked.counted.filter((f) => f.confidence !== 'confirmed' && f.severity !== 'pre-existing');
const nits = confirmedOf('nit');
const preExisting = checked.counted.filter((f) => f.severity === 'pre-existing');

const counts = [];
for (const sev of ['must-fix', 'should-fix']) {
  const all = confirmedOf(sev);
  if (!all.length) continue;
  const below = bodyOnly.filter((f) => f.severity === sev).length;
  const earlier = linked.filter((f) => f.severity === sev).length;
  const inline = all.length - below - earlier;
  const where = [inline && `${inline} inline`, below && `${below} below`, earlier && `${earlier} from the last review`].filter(Boolean).join(', ');
  counts.push(`${all.length} ${sev} (${where})`);
}
const more = [questions.length && plural(questions.length, 'question'), nits.length && plural(nits.length, 'nit'),
  preExisting.length && `${preExisting.length} pre-existing`].filter(Boolean);
if (more.length) counts.push(`${more.join(', ')} in the collapsed section below`);

const header = [
  '<!-- pr-panel -->',
  `${{ 'needs work': '🔴', 'ship with fixes': '🟡', ship: '🟢' }[checked.verdict] ?? ''} **pr-panel review: ${checked.verdict}**${counts.length ? ` · ${counts.join(' · ')}` : ''}`,
  '',
  `Reviewed at \`${short(target.head)}\`.${checked.incomplete ? ' Incomplete: code-review did not run.' : ''}`,
  ...(followUp ? ['', (() => {
    const n = (st) => followUp.items.filter((x) => x.status === st).length;
    const fresh = checked.counted.filter((f) => f.confidence === 'confirmed' && LABEL[f.severity] && !f.previous_id).length;
    const parts = [n('fixed') && `✅ ${n('fixed')} fixed`, n('gone') && `${n('gone')} no longer applies`, n('open') && `${n('open')} still open`, `${fresh} new`];
    return `Since the last review (\`${short(followUp.head)}\`): ${parts.filter(Boolean).join(' · ')}`;
  })()] : []),
];
for (const l of checked.skippedLanes ?? []) header.push(`Not run: ${l.lane}${l.note ? ` (${l.note.replace(/\s+/g, ' ')})` : ''}.`);

const unattached = bodyOnly.length
  ? `### Not on a changed line\n\n${bodyOnly.map((f) => entry(f, LABEL[f.severity], true)).join('\n')}`
  : '';
// Each kind gets its own heading and symbol inside the collapsed section, so they read apart.
const group = (heading, list, label) => (list.length
  ? `#### ${heading} (${list.length})\n\n${list.map((f) => entry(f, label(f), true)).join('\n')}` : null);
const moreParts = [
  group('❓ Questions', questions, (f) => `❓ question (possible ${f.severity})`),
  group('🔵 Nitpicks', nits, () => '🔵 nitpick'),
  group('⚪ Pre-existing', preExisting, () => '⚪ note (pre-existing)'),
].filter(Boolean);
if ((checked.strengths ?? []).length) moreParts.push(`#### ✅ Strengths\n\n${checked.strengths.map((s) => `- ${s}`).join('\n')}\n`);
const moreLabel = [questions.length && `❓ ${plural(questions.length, 'question')}`, nits.length && `🔵 ${plural(nits.length, 'nitpick')}`,
  preExisting.length && `⚪ ${preExisting.length} pre-existing`, (checked.strengths ?? []).length && '✅ strengths'].filter(Boolean).join(' · ');
const moreBody = moreParts.length ? `<details><summary><b>${moreLabel}</b></summary>\n\n${moreParts.join('\n')}\n</details>\n` : '';
const done = (followUp?.items ?? []).filter((x) => x.status !== 'open');
const resolved = done.length
  ? `### ✅ Resolved since the last review\n\n${done.map((x) => `- ${x.title}${x.url ? ` ([${earlierText(x)}](${x.url}))` : ''}${x.status === 'gone' ? ': no longer applies' : ''}`).join('\n')}`
  : '';
const stillOpen = linked.length
  ? `### Still open from the last review\n\n${linked.map((f) => `**${LABEL[f.severity]}:** ${f.title} · [${earlierText(earlierOf.get(f.id))}](${earlierUrl.get(f.id)})\n\n${f.why}\n`).join('\n')}`
  : '';
let body = [header.join('\n'), resolved, stillOpen, unattached, moreBody].filter(Boolean).join('\n\n');
const LIMIT = 60000;
if (body.length > LIMIT) body = `${body.slice(0, LIMIT)}\n\n_Review cut at ${LIMIT} characters; the full report is local._`;
const payload = { commit_id: target.head, event: 'COMMENT', body, comments };

// A posted review is read on GitHub, where nobody can open the run directory. Refuse any payload that
// cites a run file or the run directory itself; the verifier rewords the evidence instead.
const RUN_FILE = /\b(?:lane-[\w-]+\.md|mutants[\w.-]*\.(?:json|log|txt)|findings(?:\.checked|\.partial)?\.json|target\.json|lanes\.json|review-payload\.json|previous\.json|posted\.json|pr-body\.md|changed-files\.txt|e2e-recovery\.md|code-review\.(?:start|end)|verifier-repro\/)|\.cache\/pr-panel\//g;
const runPath = resolve(runDir);
const cited = (text) => [...new Set([...(text.match(RUN_FILE) ?? []), ...(text.includes(runPath) ? [runPath] : [])])];
const leaks = [
  ...cited(body).map((name) => `review body: ${name}`),
  ...comments.flatMap((c) => cited(c.body).map((name) => `${c.path}:${c.line}: ${name}`)),
];
if (leaks.length) {
  console.error('The review cites local run files that PR readers cannot open. Nothing written or posted.');
  for (const leak of leaks) console.error(`  ${leak}`);
  console.error('Have the verifier reword those findings to cite repo path:line, commands and results; fix lane notes in lanes.json yourself; then rerun findings.mjs.');
  process.exit(1);
}

const payloadPath = join(runDir, 'review-payload.json');
const serialized = JSON.stringify(payload, null, 2);
writeFileSync(payloadPath, serialized);

console.log(`${comments.length} inline comment(s), ${bodyOnly.length} must-fix or should-fix finding(s) in the body only, on ${target.repo}#${target.pr}`);
for (const c of comments) console.log(`  ${c.path}:${c.line}  ${c.body.split('\n')[1]}`);
const endpoint = `repos/${target.repo}/pulls/${target.pr}`;
const gh = ghApi;

// For --edit: the earlier review and the inline comment each finding replaces.
let edits = null;
if (editId) {
  const review = JSON.parse(gh([`${endpoint}/reviews/${editId}`]));
  // The per-review comments endpoint returns line: null; the PR-level list carries the real line.
  const posted = JSON.parse(gh(['--paginate', '--slurp', `${endpoint}/comments?per_page=100`]))
    .flat().filter((c) => c.pull_request_review_id === Number(editId));
  const problems = [];
  if (!isPanelReview(review.body)) problems.push(`review ${editId} is not a pr-panel review`);
  if (review.state === 'PENDING' || !review.submitted_at) problems.push(`review ${editId} is not submitted`);
  if (review.commit_id !== target.head) problems.push(`review ${editId} was posted on ${String(review.commit_id).slice(0, 10)}, not the reviewed ${target.head.slice(0, 10)}`);
  // Every posted comment must carry one unique marker, or the matching below could miss or merge some.
  const postedIds = posted.map((c) => markerOf(c.body));
  postedIds.forEach((id, i) => {
    if (!id) problems.push(`posted comment ${posted[i].id} has no pr-panel marker`);
    else if (postedIds.indexOf(id) !== i) problems.push(`marker ${id} appears on more than one posted comment`);
  });
  const byId = new Map(posted.map((c) => [markerOf(c.body), c]));
  for (const c of comments) {
    const old = byId.get(markerOf(c.body));
    // Match where the comment was posted on the reviewed commit; later pushes can mark it outdated.
    if (!old) problems.push(`${c.path}:${c.line} has no posted comment to replace`);
    else if (old.original_commit_id !== target.head || old.path !== c.path || old.original_line !== c.line || (old.side ?? 'RIGHT') !== 'RIGHT') {
      problems.push(`${markerOf(c.body)} was posted at ${old.path}:${old.original_line} on ${String(old.original_commit_id).slice(0, 10)}, now at ${c.path}:${c.line}`);
    }
  }
  const kept = new Set(comments.map((c) => markerOf(c.body)));
  for (const [id, old] of byId) if (!kept.has(id)) problems.push(`posted comment at ${old.path}:${old.original_line} has no finding now`);
  if (problems.length) {
    console.error(`Can't edit review ${editId} in place. Nothing changed.`);
    for (const p of problems) console.error(`  ${p}`);
    process.exit(1);
  }
  edits = comments.map((c) => ({ id: byId.get(markerOf(c.body)).id, body: c.body }));
  console.log(`edit: replaces review ${editId}'s body and edits ${edits.length} inline comment(s) in place`);
}
if (!send) {
  console.log(`dry run: nothing ${editId ? 'edited' : 'posted'}. payload: ${payloadPath}`);
  process.exit(0);
}
const live = JSON.parse(gh([endpoint]));
if (live.number !== Number(target.pr) || live.base?.repo?.full_name?.toLowerCase() !== target.repo.toLowerCase() ||
    !sha.test(live.base?.sha)) {
  console.error(`The live PR does not match the reviewed repository or number. Nothing ${editId ? 'edited' : 'posted'}.`);
  process.exit(1);
}
// Editing rewrites a review of the reviewed commit, which stays accurate after later pushes, so only a
// new post needs the PR still at that commit.
if (editId) {
  const done = [];
  try {
    // GitHub can answer an update with a 500 after applying it (seen once the PR has newer commits),
    // so on an error, read the object back and accept the write if it now holds the new text.
    const write = (path, method, text) => {
      try {
        gh([path, '--method', method, '--input', '-'], JSON.stringify({ body: text }));
      } catch (err) {
        const now = JSON.parse(gh([path])).body ?? '';
        if (now.trim() !== text.trim()) throw err;
      }
    };
    write(`${endpoint}/reviews/${editId}`, 'PUT', body);
    done.push('review body');
    for (const e of edits) {
      write(`repos/${target.repo}/pulls/comments/${e.id}`, 'PATCH', e.body);
      done.push(`comment ${e.id}`);
    }
    console.log(`edited: https://github.com/${target.repo}/pull/${target.pr}#pullrequestreview-${editId} (${done.join(', ')})`);
    writeReceipt(Number(editId));
    process.exit(0);
  } catch (e) {
    console.error(`Edit stopped partway. Changed so far: ${done.join(', ') || 'nothing'}. Rerun the same command to finish.`);
    console.error(`GitHub said: ${String(e.stderr || e.message).trim()}`);
    process.exit(1);
  }
}
if (live.head?.sha !== target.head) {
  console.error(`The live PR does not match the reviewed repository, number or head. Nothing ${editId ? 'edited' : 'posted'}.`);
  process.exit(1);
}
const base = execFileSync('git', ['-C', target.root, 'merge-base', live.base.sha, target.head], { encoding: 'utf8' }).trim();
if (base !== target.base) {
  console.error('The PR merge base changed. Review the updated diff before posting.');
  process.exit(1);
}
const res = JSON.parse(gh([`${endpoint}/reviews`, '--method', 'POST', '--input', '-'], serialized));
console.log(`posted: ${res.html_url}`);
writeReceipt(res.id ?? null);
