// Shared GitHub helpers for post.mjs and previous.mjs.

import { execFileSync } from 'node:child_process';

// A pr-panel review's body starts with exactly this line; nothing else counts as one.
export const REVIEW_MARKER = '<!-- pr-panel -->';
export const isPanelReview = (body) => String(body ?? '').split('\n')[0].trim() === REVIEW_MARKER;

// An inline comment's marker is its whole first line: <!-- pr-panel: <finding id> -->.
export const markerOf = (body) => /^<!-- pr-panel: ([A-Za-z0-9_-]+) -->$/.exec(String(body ?? '').split('\n')[0].trim())?.[1] ?? null;

// `gh api`, with room for large responses: a PR with many long comments exceeds Node's 1 MB default.
export const ghApi = (args, input) => execFileSync('gh', ['api', ...args], {
  encoding: 'utf8',
  maxBuffer: 256 * 1024 * 1024,
  ...(input === undefined ? {} : { input }),
});

// Every page of a list endpoint, flattened.
export const ghList = (path) => JSON.parse(ghApi(['--paginate', '--slurp', path])).flat();

// The latest submitted pr-panel review on a PR: pending reviews are skipped, ties go to the higher id.
export const latestPanelReview = (reviews) => reviews
  .filter((r) => isPanelReview(r.body) && r.submitted_at && r.state !== 'PENDING')
  .sort((a, b) => String(b.submitted_at).localeCompare(String(a.submitted_at)) || b.id - a.id)[0] ?? null;
