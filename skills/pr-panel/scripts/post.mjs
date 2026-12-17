#!/usr/bin/env node
// Build, and with --send post, one COMMENT review. Confirmed must-fix and should-fix findings go
// inline where GitHub can anchor them; the body holds the verdict, summary, any of those it couldn't
// anchor, and one collapsed section with everything else.
//
//   node post.mjs <run_dir> [--send]
//
// Reads <run_dir>/target.json, <run_dir>/findings.checked.json and <run_dir>/report.md, and takes
// the diff from the repository at target.root. Writes <run_dir>/review-payload.json. Without --send it posts nothing and prints
// what it would post. A finding on a line outside the diff's hunks stays in the body only, since
// GitHub refuses the whole review (422) when one comment's line is not in the diff.

import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

const runDir = process.argv[2];
const send = process.argv.includes('--send');
if (!runDir) {
  console.error('usage: post.mjs <run_dir> [--send]');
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
const LABEL = { 'must-fix': 'issue (blocking)', 'should-fix': 'issue (non-blocking)' };
const comments = [];
const bodyOnly = [];
for (const f of checked.counted) {
  if (f.confidence !== 'confirmed' || !LABEL[f.severity]) continue;
  if (!f.file || !Number.isInteger(f.line) || !anchorable.get(f.file)?.has(f.line)) {
    bodyOnly.push(f);
    continue;
  }
  const parts = [`<!-- pr-panel: ${f.id} -->`, `**${LABEL[f.severity]}:** ${f.title}`, ''];
  if (f.failure_scenario) parts.push(f.failure_scenario, '');
  if (f.fix) parts.push(`**Fix:** ${f.fix}`);
  comments.push({ path: f.file, line: f.line, side: 'RIGHT', body: parts.join('\n').trim() });
}

const { post } = checked;
const unattached = bodyOnly.length
  ? `## Must-fix and should-fix not on a changed line (${bodyOnly.length})\n\n${bodyOnly
      .map((f) => `${post.rendered[f.id]}`)
      .join('\n')}\n`
  : '';
const restBody = `<details><summary><b>Other findings and run details</b></summary>\n\n${post.rest}\n</details>\n`;
let body = [post.header, unattached, restBody].filter(Boolean).join('\n');
const LIMIT = 60000;
if (body.length > LIMIT) body = `${body.slice(0, LIMIT)}\n\n_Review cut at ${LIMIT} characters; the full report is local._`;
const payload = { commit_id: target.head, event: 'COMMENT', body, comments };

// A posted review is read on GitHub, where nobody can open the run directory. Refuse any payload that
// cites a run file or the run directory itself; the verifier rewords the evidence instead.
const RUN_FILE = /\b(?:lane-[\w-]+\.md|mutants[\w.-]*\.(?:json|log|txt)|findings(?:\.checked|\.partial)?\.json|target\.json|lanes\.json|review-payload\.json|pr-body\.md|changed-files\.txt|e2e-recovery\.md|code-review\.(?:start|end)|verifier-repro\/)|\.cache\/pr-panel\//g;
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
if (!send) {
  console.log(`dry run: nothing posted. payload: ${payloadPath}`);
  process.exit(0);
}
const endpoint = `repos/${target.repo}/pulls/${target.pr}`;
const live = JSON.parse(execFileSync('gh', ['api', endpoint], { encoding: 'utf8' }));
if (live.number !== Number(target.pr) || live.base?.repo?.full_name?.toLowerCase() !== target.repo.toLowerCase() ||
    live.head?.sha !== target.head || !sha.test(live.base?.sha)) {
  console.error('The live PR does not match the reviewed repository, number or head. Nothing posted.');
  process.exit(1);
}
const base = execFileSync('git', ['-C', target.root, 'merge-base', live.base.sha, target.head], { encoding: 'utf8' }).trim();
if (base !== target.base) {
  console.error('The PR merge base changed. Review the updated diff before posting.');
  process.exit(1);
}
const res = execFileSync('gh', ['api', `${endpoint}/reviews`, '--method', 'POST', '--input', '-'], {
  input: serialized, encoding: 'utf8',
});
console.log(`posted: ${JSON.parse(res).html_url}`);
