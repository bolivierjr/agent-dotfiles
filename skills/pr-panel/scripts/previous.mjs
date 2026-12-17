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

// Earlier runs of the same PR whose findings passed validation. An unreadable sibling is skipped with
// a warning, so one corrupt run can't stop a follow-up of another PR.
const parent = dirname(runDir);
const tryRead = (path) => {
  try {
    return readJson(path);
  } catch {
    return undefined;
  }
};
const runs = [];
for (const name of readdirSync(parent)) {
  const dir = join(parent, name);
  if (dir === runDir || !existsSync(join(dir, 'target.json')) || !existsSync(join(dir, 'findings.checked.json'))) continue;
  const runTarget = tryRead(join(dir, 'target.json'));
  if (!runTarget) {
    console.error(`warning: skipped ${dir}: unreadable target.json`);
    continue;
  }
  if (runTarget.repo !== target.repo || String(runTarget.pr) !== String(target.pr)) continue;
  const checked = tryRead(join(dir, 'findings.checked.json'));
  const posted = existsSync(join(dir, 'posted.json')) ? tryRead(join(dir, 'posted.json')) : null;
  if (!checked || posted === undefined) {
    console.error(`warning: skipped ${dir}: unreadable findings.checked.json or posted.json`);
    continue;
  }
  if ((checked.flagged ?? []).length) continue;
  runs.push({ dir, target: runTarget, checked, posted, at: statSync(join(dir, 'findings.checked.json')).mtimeMs });
}
runs.sort((a, b) => b.at - a.at);
if (!runs.length) none('no previous run for this PR');

const endpoint = `repos/${target.repo}/pulls/${target.pr}`;
const review = latestPanelReview(ghList(`${endpoint}/reviews?per_page=100`));

let chosen = runs[0];
const comments = new Map();
if (review) {
  // The run that recorded posting this review wins; with several (an edit from a second run), the
  // newest receipt. Matching by commit is only for PRs reviewed before receipts existed.
  const receipts = runs.filter((r) => r.posted);
  const byPost = receipts.filter((r) => String(r.posted.review_id) === String(review.id))
    .sort((a, b) => String(b.posted.posted_at ?? '').localeCompare(String(a.posted.posted_at ?? '')));
  if (byPost.length) chosen = byPost[0];
  else if (receipts.length) none(`the latest pr-panel review (${review.id}) wasn't recorded by any earlier run here; treating this as a first review`);
  else {
    const byHead = runs.filter((r) => r.target.head === review.commit_id);
    if (byHead.length !== 1) {
      none(byHead.length
        ? `several earlier runs are at the posted review's commit ${String(review.commit_id).slice(0, 10)} and none recorded posting it; treating this as a first review`
        : `no previous run matches the posted review (commit ${String(review.commit_id).slice(0, 10)}); treating this as a first review`);
    }
    chosen = byHead[0];
  }
  for (const c of ghList(`${endpoint}/comments?per_page=100`)) {
    if (c.pull_request_review_id === review.id && markerOf(c.body)) comments.set(markerOf(c.body), c.html_url);
  }
}

// What the earlier run posted: the snapshot in its receipt, which later changes to its files can't
// alter. A run from before receipts falls back to its validated findings and its own previous.json.
let tracked;
if (Array.isArray(chosen.posted?.findings)) {
  tracked = chosen.posted.findings;
} else {
  const earlier = existsSync(join(chosen.dir, 'previous.json')) ? tryRead(join(chosen.dir, 'previous.json')) : null;
  const carriedById = new Map((earlier?.findings ?? []).filter((x) => x.link === 'comment' && x.url).map((x) => [x.id, x.url]));
  tracked = chosen.checked.counted
    .filter((f) => f.confidence === 'confirmed' && ['must-fix', 'should-fix'].includes(f.severity))
    .map((f) => ({ ...f, carried_url: f.previous_id ? carriedById.get(f.previous_id) ?? null : null }));
}

// A finding links to its own posted comment, else to the thread it was still open in (so a chain of
// follow-ups keeps pointing at the original), else to the review.
const findings = tracked
  .map((f) => {
    const comment = comments.get(f.id) ?? f.carried_url ?? undefined;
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
