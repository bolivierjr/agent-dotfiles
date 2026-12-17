#!/usr/bin/env node
// Find the previous pr-panel run for the same PR, for a follow-up review.
//
//   node previous.mjs <run_dir>
//
// Looks through the sibling run directories (same <owner>/<repo> cache folder) for earlier runs of
// the same PR that passed validation. When a pr-panel review is posted on the PR, it takes the run
// that posted it (its posted.json names the review), or else the one run at that review's commit,
// and refuses when several match. Each finding links to its posted inline comment by marker, to the
// comment its own earlier finding linked when it was still open, or to the review. With no posted
// review, it takes the latest earlier run. Writes <run_dir>/previous.json with that run's confirmed
// must-fix and should-fix findings, removes a stale one when there is no earlier run, and prints one
// line.

import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { ghList, latestPanelReview, markerOf } from './github.mjs';

const runDir = process.argv[2] && resolve(process.argv[2]);
if (!runDir) {
  console.error('usage: previous.mjs <run_dir>');
  process.exit(2);
}
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const outPath = join(runDir, 'previous.json');
const none = (why) => {
  rmSync(outPath, { force: true });
  console.log(why);
  process.exit(0);
};
const target = readJson(join(runDir, 'target.json'));
if (!target.pr) none('no previous run: the target is not a PR');

const parent = dirname(runDir);
const runs = readdirSync(parent)
  .map((name) => join(parent, name))
  .filter((dir) => dir !== runDir && existsSync(join(dir, 'target.json')) && existsSync(join(dir, 'findings.checked.json')))
  .map((dir) => ({
    dir,
    target: readJson(join(dir, 'target.json')),
    checked: readJson(join(dir, 'findings.checked.json')),
    posted: existsSync(join(dir, 'posted.json')) ? readJson(join(dir, 'posted.json')) : null,
    at: statSync(join(dir, 'findings.checked.json')).mtimeMs,
  }))
  // Same PR, and only runs whose findings passed validation.
  .filter((r) => r.target.repo === target.repo && String(r.target.pr) === String(target.pr) && !(r.checked.flagged ?? []).length)
  .sort((a, b) => b.at - a.at);
if (!runs.length) none('no previous run for this PR');

const endpoint = `repos/${target.repo}/pulls/${target.pr}`;
const review = latestPanelReview(ghList(`${endpoint}/reviews?per_page=100`));

let chosen = runs[0];
const comments = new Map();
if (review) {
  const byPost = runs.filter((r) => String(r.posted?.review_id) === String(review.id));
  const byHead = runs.filter((r) => r.target.head === review.commit_id);
  const matches = byPost.length ? byPost : byHead;
  if (matches.length !== 1) {
    none(matches.length
      ? `several earlier runs are at the posted review's commit ${String(review.commit_id).slice(0, 10)} and none recorded posting it; treating this as a first review`
      : `no previous run matches the posted review (commit ${String(review.commit_id).slice(0, 10)}); treating this as a first review`);
  }
  chosen = matches[0];
  for (const c of ghList(`${endpoint}/comments?per_page=100`)) {
    if (c.pull_request_review_id === review.id && markerOf(c.body)) comments.set(markerOf(c.body), c.html_url);
  }
}

// A finding that was still open in the chosen run links to its earlier comment when the chosen run
// posted no new comment for it, so a chain of follow-ups keeps pointing at the original thread.
const earlier = existsSync(join(chosen.dir, 'previous.json')) ? readJson(join(chosen.dir, 'previous.json')) : null;
const carried = new Map((earlier?.findings ?? []).filter((x) => x.link === 'comment' && x.url).map((x) => [x.id, x.url]));

const findings = chosen.checked.counted
  .filter((f) => f.confidence === 'confirmed' && ['must-fix', 'should-fix'].includes(f.severity))
  .map((f) => {
    const comment = comments.get(f.id) ?? (f.previous_id ? carried.get(f.previous_id) : undefined);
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
writeFileSync(outPath, JSON.stringify(previous, null, 2));
console.log(`previous run ${chosen.dir} at ${chosen.target.head.slice(0, 10)}: ${findings.length} must-fix or should-fix finding(s)${review ? `, review ${review.id}` : ', not posted'}`);
