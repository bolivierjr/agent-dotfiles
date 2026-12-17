#!/usr/bin/env node
// Find the previous pr-panel run for the same PR, for a follow-up review.
//
//   node previous.mjs <run_dir>
//
// Looks through the sibling run directories (same <owner>/<repo> cache folder) for earlier runs of
// the same PR. When a pr-panel review is posted on the PR, it picks the run whose head is that
// review's commit, and links each finding to its posted inline comment by marker. With no posted
// review, it picks the latest earlier run. Writes <run_dir>/previous.json with that run's confirmed
// must-fix and should-fix findings, or nothing when there is no earlier run, and prints one line.

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

const runDir = process.argv[2] && resolve(process.argv[2]);
if (!runDir) {
  console.error('usage: previous.mjs <run_dir>');
  process.exit(2);
}
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const target = readJson(join(runDir, 'target.json'));
if (!target.pr) {
  console.log('no previous run: the target is not a PR');
  process.exit(0);
}

const parent = dirname(runDir);
const runs = readdirSync(parent)
  .map((name) => join(parent, name))
  .filter((dir) => dir !== runDir && existsSync(join(dir, 'target.json')) && existsSync(join(dir, 'findings.checked.json')))
  .map((dir) => ({ dir, target: readJson(join(dir, 'target.json')), at: statSync(join(dir, 'findings.checked.json')).mtimeMs }))
  .filter((r) => r.target.repo === target.repo && String(r.target.pr) === String(target.pr))
  .sort((a, b) => b.at - a.at);
if (!runs.length) {
  console.log('no previous run for this PR');
  process.exit(0);
}

const gh = (path) => JSON.parse(execFileSync('gh', ['api', '--paginate', '--slurp', path], { encoding: 'utf8' })).flat();
const endpoint = `repos/${target.repo}/pulls/${target.pr}`;
const review = gh(`${endpoint}/reviews?per_page=100`)
  .filter((r) => /^(<!-- pr-panel|# pr-panel review)/.test(r.body ?? ''))
  .sort((a, b) => String(b.submitted_at).localeCompare(String(a.submitted_at)))[0];

let chosen = runs[0];
let comments = new Map();
if (review) {
  chosen = runs.find((r) => r.target.head === review.commit_id);
  if (!chosen) {
    console.log(`no previous run matches the posted review (commit ${String(review.commit_id).slice(0, 10)}); treating this as a first review`);
    process.exit(0);
  }
  const markerOf = (text) => /<!-- pr-panel: (\S+) -->/.exec(text ?? '')?.[1];
  for (const c of gh(`${endpoint}/comments?per_page=100`)) {
    if (c.pull_request_review_id === review.id && markerOf(c.body)) comments.set(markerOf(c.body), c.html_url);
  }
}

const checked = readJson(join(chosen.dir, 'findings.checked.json'));
const findings = checked.counted
  .filter((f) => f.confidence === 'confirmed' && ['must-fix', 'should-fix'].includes(f.severity))
  // An inline finding links to its comment; one that was in the review body links to the review.
  .map((f) => {
    const comment = comments.get(f.id);
    const link = comment ? 'comment' : review ? 'review' : null;
    return { id: f.id, severity: f.severity, title: f.title, file: f.file ?? null, line: f.line ?? null, why: f.why ?? '', url: comment ?? review?.html_url ?? null, link };
  });
const previous = {
  run_dir: chosen.dir,
  head: chosen.target.head,
  review_id: review?.id ?? null,
  review_url: review?.html_url ?? null,
  findings,
};
writeFileSync(join(runDir, 'previous.json'), JSON.stringify(previous, null, 2));
console.log(`previous run ${chosen.dir} at ${chosen.target.head.slice(0, 10)}: ${findings.length} must-fix or should-fix finding(s)${review ? `, review ${review.id}` : ', not posted'}`);
