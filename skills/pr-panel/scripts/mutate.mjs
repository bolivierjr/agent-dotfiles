#!/usr/bin/env node
// Run mutants one at a time against a test command and restore every file by sha256.
//
//   node mutate.mjs <mutants.json> --root <dir> [--timeout <seconds>]
//   node mutate.mjs <mutants.json> --root <dir> --restore
//
// mutants.json is an array of:
//   { "name": "...", "file": "path/relative/to/root", "from": "exact text", "to": "replacement",
//     "test": "shell command run in root that exits 0 when the test passes",
//     "expect": "survives" (optional), "why": "..." (required with expect) }
//
// For each mutant: run the test on the unmutated source (cached per command), apply the mutant,
// run the test again, restore the file and check its sha256. A journal next to mutants.json holds
// the original bytes while a mutant is applied; a run refuses to start while one exists, and
// --restore puts the files back from it. Results go to <mutants.json>.results.json.
//
// Verdicts: KILLED, SURVIVED, DECLARED (expected survivor survived), UNEXPECTED (expected survivor
// killed), TIMEOUT (the mutated run hung: usually a kill, check it), INTERRUPTED (a signal killed the
// test command, so the run stopped), MISANCHORED (`from` matched 0 or
// 2+ times), ABORTED (the test failed on the unmutated source). A KILLED verdict only says the
// command exited non-zero: read its output tail, because a compile error kills every mutant. A
// SURVIVED verdict means nothing unless baselineTail shows the named test actually ran: a test
// filter that matches nothing exits 0.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, rmSync, lstatSync, writeFileSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { spawn } from 'node:child_process';

const args = process.argv.slice(2);
const mutantsPath = args[0] && !args[0].startsWith('--') ? args[0] : undefined;
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const root = opt('--root');
const timeoutSec = Number(opt('--timeout') ?? 600);
if (!mutantsPath || !root || !(timeoutSec > 0 && timeoutSec * 1000 <= 2147483647)) {
  console.error('usage: mutate.mjs <mutants.json> --root <dir> [--timeout <seconds>] [--restore]');
  process.exit(2);
}
const rootDir = realpathSync(resolve(root));
// A main checkout has a .git directory; a worktree has a .git file. Mutate only in a worktree.
if (!lstatSync(resolve(rootDir, '.git'), { throwIfNoEntry: false })?.isFile()) {
  console.error(`${rootDir} has no worktree .git file; mutate only in a review worktree`);
  process.exit(2);
}
const journalPath = `${resolve(mutantsPath)}.journal.json`;
const resultsPath = `${resolve(mutantsPath)}.results.json`;
const sha = (buf) => createHash('sha256').update(buf).digest('hex');

// Tests may have replaced the target or one of its parents after the initial realpath check.
function checkDestination(path) {
  const rel = relative(rootDir, path);
  if (!rel || rel === '..' || rel.startsWith('../') || isAbsolute(rel) || resolve(rootDir, rel) !== path) {
    throw new Error(`file outside mutation worktree: ${path}`);
  }
  let current = rootDir;
  for (const part of rel.split('/')) {
    current = resolve(current, part);
    if (lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error(`refusing to write through a symlink: ${current}`);
    }
  }
}

function restoreFromJournal() {
  const j = JSON.parse(readFileSync(journalPath, 'utf8'));
  const original = Buffer.from(j.original, 'base64');
  checkDestination(j.path);
  if (sha(original) !== j.originalSha) throw new Error(`damaged journal: ${journalPath}`);
  // A test may delete or recreate the file; a missing file is restored from the journal.
  const current = existsSync(j.path) ? readFileSync(j.path) : null;
  if (current && sha(current) !== j.mutatedSha && sha(current) !== j.originalSha) {
    throw new Error(`${j.path} changed after the mutant was applied; restore it by hand from ${journalPath}`);
  }
  writeFileSync(j.path, original);
  if (sha(readFileSync(j.path)) !== j.originalSha) {
    throw new Error(`restore of ${j.path} did not match its original sha256; journal kept at ${journalPath}`);
  }
  rmSync(journalPath);
  return j.path;
}

if (args.includes('--restore')) {
  if (!existsSync(journalPath)) {
    console.log('nothing to restore');
    process.exit(0);
  }
  console.log(`restored ${restoreFromJournal()}`);
  process.exit(0);
}
if (existsSync(journalPath)) {
  console.error(`a mutant is still applied (journal ${journalPath}); run with --restore first`);
  process.exit(1);
}

const mutants = JSON.parse(readFileSync(mutantsPath, 'utf8'));
if (!Array.isArray(mutants) || mutants.length === 0) {
  console.error('mutants.json must be a non-empty array');
  process.exit(2);
}

const tail = (s, n = 40) => s.split('\n').slice(-n).join('\n');
let interrupt;
let stopTest;
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    interrupt = sig;
    stopTest?.();
  });
}

async function runTest(command) {
  const started = Date.now();
  // A shell timeout alone leaves its test workers running against the next mutant.
  const child = spawn(command, { cwd: rootDir, shell: true, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  let timedOut = false;
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8').on('data', chunk => { output = (output + chunk).slice(-262144); });
  }
  let stopped = false;
  stopTest = () => {
    if (stopped || !child.pid) return;
    stopped = true;
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  };
  const timer = setTimeout(() => {
    timedOut = true;
    stopTest();
  }, timeoutSec * 1000);
  try {
    const [code, signal] = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (_, signal) => { if (signal) stopTest(); });
      child.once('close', (code, signal) => resolve([code, signal]));
    });
    return { code, timedOut, signal: interrupt ?? (timedOut ? null : signal), seconds: Math.round((Date.now() - started) / 1000), output };
  } finally {
    clearTimeout(timer);
    stopTest = undefined;
  }
}

const interruptedBy = (out, signal) => ({ ...out, verdict: 'INTERRUPTED', note: `test command killed by ${signal}; run stopped` });
const baselines = new Map();
const results = [];
for (const m of mutants) {
  const out = { name: m.name, file: m.file, test: m.test };
  // `to` may be empty: deleting a guard or a call is a mutant.
  const missing = ['name', 'file', 'from', 'test'].filter((k) => typeof m[k] !== 'string' || m[k] === '');
  if (typeof m.to !== 'string') missing.push('to');
  let invalid = missing.length ? `missing ${missing.join(', ')}` : null;
  if (!invalid && m.from === m.to) invalid = 'from and to are the same';
  if (!invalid && m.expect && (m.expect !== 'survives' || !m.why)) invalid = 'expect must be "survives" with a why';
  if (invalid) {
    results.push({ ...out, verdict: 'INVALID', note: invalid });
    continue;
  }
  const requested = resolve(rootDir, m.file);
  // realpath follows symlinks, so a path through a linked node_modules resolves outside the root.
  const path = existsSync(requested) ? realpathSync(requested) : requested;
  const rel = relative(rootDir, path);
  if (!existsSync(requested) || rel.startsWith('..') || isAbsolute(rel)) {
    results.push({ ...out, verdict: 'INVALID', note: 'file does not exist or resolves outside --root' });
    continue;
  }
  const original = readFileSync(path);
  const text = original.toString('utf8');
  if (!Buffer.from(text, 'utf8').equals(original)) {
    results.push({ ...out, verdict: 'INVALID', note: 'file is not valid UTF-8; mutating it would change other bytes' });
    continue;
  }
  const count = text.split(m.from).length - 1;
  if (count !== 1) {
    results.push({ ...out, verdict: 'MISANCHORED', note: `from matched ${count} times` });
    continue;
  }
  if (!baselines.has(m.test)) baselines.set(m.test, await runTest(m.test));
  const base = baselines.get(m.test);
  if (base.signal) {
    results.push(interruptedBy(out, base.signal));
    break;
  }
  if (base.code !== 0 || base.timedOut) {
    results.push({ ...out, verdict: 'ABORTED', note: 'test failed or hung on the unmutated source', outputTail: tail(base.output) });
    continue;
  }
  const mutated = Buffer.from(text.replace(m.from, () => m.to), 'utf8');
  checkDestination(path);
  writeFileSync(journalPath, JSON.stringify({ path, original: original.toString('base64'), originalSha: sha(original), mutatedSha: sha(mutated) }));
  writeFileSync(path, mutated);
  let run;
  try {
    run = await runTest(m.test);
  } finally {
    try {
      restoreFromJournal();
    } catch (e) {
      writeFileSync(resultsPath, JSON.stringify(results, null, 2));
      console.error(`${e.message}\nresults so far: ${resultsPath}`);
      process.exit(1);
    }
  }
  if (run.signal) {
    results.push(interruptedBy(out, run.signal));
    break;
  }
  let verdict;
  if (run.timedOut) verdict = 'TIMEOUT';
  else if (run.code === 0) verdict = m.expect ? 'DECLARED' : 'SURVIVED';
  else verdict = m.expect ? 'UNEXPECTED' : 'KILLED';
  results.push({ ...out, verdict, seconds: run.seconds, baselineTail: tail(base.output, 15), outputTail: tail(run.output) });
}

writeFileSync(resultsPath, JSON.stringify(results, null, 2));
for (const r of results) console.log(`${r.verdict.padEnd(11)} ${r.name}${r.note ? `  (${r.note})` : ''}`);
console.log(`results: ${resultsPath}`);
process.exit(results.every((r) => ['KILLED', 'DECLARED'].includes(r.verdict)) ? 0 : 1);
