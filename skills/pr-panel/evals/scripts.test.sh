#!/usr/bin/env bash
# Regression tests for pr-panel's scripts. Builds every fixture in a temporary directory and touches
# nothing else. Run after any change to scripts/:   bash evals/scripts.test.sh
set -uo pipefail

SK="$(cd "$(dirname "$0")/../scripts" && pwd)"
T=$(mktemp -d "${TMPDIR:-/tmp}/pr-panel-test.XXXXXX")
T=$(cd "$T" && pwd -P)
trap 'rm -rf "$T"' EXIT
fails=0
pass() { echo "ok    $1"; }
fail() { echo "FAIL  $1"; fails=$((fails + 1)); }
check() { if eval "$2"; then pass "$1"; else fail "$1"; fi; }
sha() { shasum -a 256 "$1" | cut -d' ' -f1; }

# ---------- worktree.sh ----------
R="$T/repo"
mkdir -p "$R/config" && cd "$R" && git init -q && git config user.email t@t && git config user.name t
echo '{"name":"x"}' > package.json
printf 'linked_paths: [node_modules, config/seed.db]\n' > spec-workflow.yaml
printf 'node_modules\nconfig/seed.db\n' > .gitignore
git add -A && git commit -qm base && H=$(git rev-parse HEAD)
mkdir -p node_modules && echo seed > config/seed.db

"$SK/worktree.sh" add "$R" rel/wt "$H" >/dev/null 2>&1; check "worktree: relative path refused" '[ $? -eq 2 ]'
"$SK/worktree.sh" add "$R" "$R/new/wt" "$H" >/dev/null 2>&1; check "worktree: path inside repo refused" '[ $? -eq 2 ] && [ ! -e "$R/new" ]'
"$SK/worktree.sh" add "$R" "$T/x/../repo/in" "$H" >/dev/null 2>&1; check "worktree: .. into repo refused" '[ $? -eq 2 ]'
ln -s "$R" "$T/link"
"$SK/worktree.sh" add "$R" "$T/link/in" "$H" >/dev/null 2>&1; check "worktree: symlink into repo refused" '[ $? -eq 2 ]'
mkdir -p "$T/sib" && git -C "$T/sib" init -q && touch "$T/sib/keep"
"$SK/worktree.sh" add "$R" "$T/sib" "$H" >/dev/null 2>&1; check "worktree: other repo left alone" '[ $? -ne 0 ] && [ -e "$T/sib/keep" ]'
out=$("$SK/worktree.sh" add "$R" "$T/run/wt" "$H" 2>&1)
check "worktree: add prints path" '[ "$out" = "$T/run/wt" ]'
check "worktree: node_modules linked" '[ -L "$T/run/wt/node_modules" ]'
check "worktree: linked_paths linked" '[ -L "$T/run/wt/config/seed.db" ]'
check "worktree: hooks off (no post-checkout effects)" '[ -z "$(git -C "$T/run/wt" status --porcelain)" ]'
"$SK/worktree.sh" add "$R" "$T/run/wt" "$H" >/dev/null 2>&1; check "worktree: re-add replaces" '[ $? -eq 0 ]'
"$SK/worktree.sh" remove "$R" "$T/run/wt" >/dev/null 2>&1
check "worktree: remove" '[ ! -e "$T/run/wt" ] && [ -z "$(git -C "$R" worktree list | grep run/wt)" ]'

mkdir -p "$T/beyond"
ln -s "$T/beyond" destination
git add destination && git commit -qm 'add symlink fixture'
git update-index --add --cacheinfo 120000,"$(git rev-parse HEAD:destination)",config
git commit -qm 'symlink parent of linked file'
"$SK/worktree.sh" add "$R" "$T/run/wt" "$(git rev-parse HEAD)" >/dev/null 2>&1
check "worktree: refuses symlinked destination parent before linking" '[ $? -ne 0 ] && [ ! -e "$T/beyond/seed.db" ]'
"$SK/worktree.sh" remove "$R" "$T/run/wt" >/dev/null 2>&1

# ---------- mutate.mjs ----------
M="$T/mut"; mkdir -p "$M/src" && echo "gitdir: elsewhere" > "$M/.git"
cat > "$M/src/calc.js" <<'EOF'
function clamp(x, lo, hi) {
  if (x < lo) return lo;
  if (x > hi) return hi;
  return x;
}
function loop(n) { return n; }
module.exports = { clamp, loop };
EOF
cat > "$M/test.js" <<'EOF'
const assert = require('assert'); const { clamp, loop } = require('./src/calc');
assert.strictEqual(clamp(-1, 0, 10), 0); assert.strictEqual(clamp(5, 0, 10), 5); loop(1);
EOF
echo 'process.exit(1)' > "$M/fail.js"
mkdir -p "$T/ext" && echo 'x = 1' > "$T/ext/lib.js" && ln -s "$T/ext" "$M/node_modules"
printf 'caf\xe9 = 1\n' > "$M/latin1.txt"
S0=$(sha "$M/src/calc.js")
cat > "$T/m.json" <<'EOF'
[
 {"name":"killed","file":"src/calc.js","from":"if (x < lo) return lo;","to":"if (x < lo) return hi;","test":"node test.js"},
 {"name":"survived","file":"src/calc.js","from":"if (x > hi) return hi;","to":"if (x > hi) return x;","test":"node test.js"},
 {"name":"declared","file":"src/calc.js","from":"return n; }","to":"return n + 0; }","test":"node test.js","expect":"survives","why":"equivalent"},
 {"name":"unexpected","file":"src/calc.js","from":"return x;\n}","to":"return -1;\n}","test":"node test.js","expect":"survives","why":"wrong"},
 {"name":"misanchored","file":"src/calc.js","from":"return","to":"throw","test":"node test.js"},
 {"name":"aborted","file":"src/calc.js","from":"return x;\n}","to":"return 0;\n}","test":"node fail.js"},
 {"name":"timeout","file":"src/calc.js","from":"function loop(n) { return n; }","to":"function loop(n) { while(true){} }","test":"node test.js"},
 {"name":"outside","file":"../etc","from":"a","to":"b","test":"node test.js"},
 {"name":"via-link","file":"node_modules/lib.js","from":"x = 1","to":"x = 2","test":"node test.js"},
 {"name":"latin1","file":"latin1.txt","from":"= 1","to":"= 2","test":"node test.js"},
 {"name":"empty-to","file":"src/calc.js","from":"  if (x < lo) return lo;\n","to":"","test":"node test.js"},
 {"name":"same","file":"src/calc.js","from":"return x;","to":"return x;","test":"node test.js"},
 {"name":"deletes-file","file":"src/calc.js","from":"if (x > hi) return hi;","to":"if (x > hi) return x;","test":"node test.js; rm -f src/calc.js; exit 0"}
]
EOF
node "$SK/mutate.mjs" "$T/m.json" --root "$M" --timeout 5 > "$T/m.out" 2>&1
v() { python3 -c "import json,sys;print({r['name']:r['verdict'] for r in json.load(open('$T/m.json.results.json'))}.get('$1'))"; }
for pair in killed:KILLED survived:SURVIVED declared:DECLARED unexpected:UNEXPECTED misanchored:MISANCHORED \
  aborted:ABORTED timeout:TIMEOUT outside:INVALID via-link:INVALID latin1:INVALID empty-to:KILLED same:INVALID deletes-file:SURVIVED; do
  check "mutate: ${pair%%:*} -> ${pair##*:}" '[ "$(v ${pair%%:*})" = "${pair##*:}" ]'
done
check "mutate: source restored byte-for-byte" '[ "$(sha "$M/src/calc.js")" = "$S0" ]'
check "mutate: link target untouched" 'grep -q "x = 1" "$T/ext/lib.js"'
check "mutate: baselineTail recorded" 'python3 -c "import json;r=json.load(open(\"$T/m.json.results.json\"));assert \"baselineTail\" in r[0]"'
node "$SK/mutate.mjs" "$T/m.json" --root "$R" >/dev/null 2>&1; check "mutate: main checkout refused" '[ $? -eq 2 ]'

cat > "$T/slow.json" <<'EOF'
[{"name":"slow","file":"src/calc.js","from":"if (x < lo) return lo;","to":"if (x < lo) return hi;","test":"sleep 2 && node test.js"}]
EOF
node "$SK/mutate.mjs" "$T/slow.json" --root "$M" --timeout 30 >/dev/null 2>&1 & P=$!; sleep 3; kill -9 $P; wait $P 2>/dev/null
check "mutate: crash leaves journal" '[ -e "$T/slow.json.journal.json" ]'
node "$SK/mutate.mjs" "$T/slow.json" --root "$M" >/dev/null 2>&1; check "mutate: refuses while journal exists" '[ $? -eq 1 ]'
node "$SK/mutate.mjs" "$T/slow.json" --root "$M" --restore >/dev/null 2>&1
check "mutate: --restore puts bytes back" '[ "$(sha "$M/src/calc.js")" = "$S0" ] && [ ! -e "$T/slow.json.journal.json" ]'
cat > "$T/sig.json" <<'EOF'
[{"name":"sig","file":"src/calc.js","from":"if (x < lo) return lo;","to":"if (x < lo) return hi;","test":"grep -q 'return hi' src/calc.js && kill -INT $$; node test.js"},
 {"name":"next","file":"src/calc.js","from":"if (x > hi) return hi;","to":"if (x > hi) return x;","test":"node test.js"}]
EOF
node "$SK/mutate.mjs" "$T/sig.json" --root "$M" >/dev/null 2>&1
check "mutate: signal -> INTERRUPTED and stop" 'python3 -c "import json;r=json.load(open(\"$T/sig.json.results.json\"));assert [x[\"verdict\"] for x in r]==[\"INTERRUPTED\"]"'
check "mutate: restored after interrupt" '[ "$(sha "$M/src/calc.js")" = "$S0" ]'

cat > "$M/child.js" <<'EOF'
const fs = require('node:fs');
if (fs.readFileSync('src/calc.js','utf8').includes('return 99;')) {
  fs.writeFileSync('started','yes');
  setTimeout(() => fs.writeFileSync('late','yes'), 1600);
}
EOF
cat > "$T/child.json" <<'EOF'
[{"name":"child","file":"src/calc.js","from":"return n; }","to":"return 99; }","test":"node child.js && echo ok"}]
EOF
node "$SK/mutate.mjs" "$T/child.json" --root "$M" --timeout 1 >/dev/null 2>&1
sleep 1
check "mutate: timeout stops shell children" '[ -e "$M/started" ] && [ ! -e "$M/late" ] && grep -q TIMEOUT "$T/child.json.results.json" && [ "$(sha "$M/src/calc.js")" = "$S0" ]'
echo 'before' > "$T/beyond/plain"
printf '[{"name":"root","file":"plain","from":"before","to":"after","test":"true"}]\n' > "$T/plain.json"
node "$SK/mutate.mjs" "$T/plain.json" --root "$T/beyond" >/dev/null 2>&1
check "mutate: refuses a plain directory" '[ $? -eq 2 ]'
printf '{"path":"%s","original":"c2VlZAo=","originalSha":"%s","mutatedSha":"%s"}\n' "$T/beyond/plain" "$(sha "$R/config/seed.db")" "$(sha "$T/beyond/plain")" > "$T/plain.json.journal.json"
node "$SK/mutate.mjs" "$T/plain.json" --root "$M" --restore >/dev/null 2>&1
check "mutate: restore stays in its worktree" '[ $? -ne 0 ] && grep -qx before "$T/beyond/plain"'

# ---------- findings.mjs ----------
F="$T/f"; mkdir -p "$F"
echo '{"repo":"o/r","pr":1,"base":"a","head":"b","title":"t","root":"/x"}' > "$F/target.json"
ok='[{"lane":"code-review","status":"Ran","note":"a\nb"}]'
run_f() { printf '%s' "$1" > "$F/findings.json"; printf '%s' "${2:-$ok}" > "$F/lanes.json"; node "$SK/findings.mjs" "$F" > "$F/out" 2>&1; code=$?; }
case_f() { # name, findings json, expected exit, grep pattern ('' for none), [lanes json]
  run_f "$2" "${5:-}"
  if [ "$code" = "$3" ] && { [ -z "$4" ] || grep -q "$4" "$F/out"; }; then pass "findings: $1"; else fail "findings: $1 (exit $code)"; fi
}
ev='[{"kind":"trace","detail":"a.cls:3"}]'
case_f "top-level array -> exit 1" '[]' 1 ''
case_f "misspelt key -> exit 1" '{"finding":[]}' 1 ''
case_f "confirmed R1 (capitalised) -> needs work" '{"findings":[{"title":"x","why":"w","row":"R1","category":"Security","confidence":"Confirmed","harm":"h","intent":"i","evidence":'"$ev"'}]}' 0 'Verdict: needs work'
case_f "no evidence -> plausible" '{"findings":[{"title":"x","why":"w","row":"R1","category":"correctness","confidence":"confirmed","harm":"h","intent":"i","tried":"t","evidence":[]}]}' 0 'ship with fixes'
case_f "string evidence flagged" '{"findings":[{"title":"x","why":"w","row":"R1","category":"correctness","confidence":"confirmed","harm":"h","intent":"i","evidence":["t"]}]}' 1 ''
case_f "R4 without mutant -> plausible" '{"findings":[{"title":"x","why":"w","row":"R4","category":"test","confidence":"confirmed","tried":"checked trace only","harm":"h","intent":"i","evidence":'"$ev"'}]}' 0 '1 question'
case_f "demoted R4 needs tried" '{"findings":[{"title":"x","why":"w","row":"R4","category":"test","confidence":"confirmed","harm":"h","intent":"i","evidence":'"$ev"'}]}' 1 'tried'
case_f "untyped evidence" '{"findings":[{"title":"x","why":"w","row":"R1","category":"correctness","confidence":"confirmed","harm":"h","intent":"i","evidence":[{"detail":"t"}]}]}' 1 'kind'
case_f "unknown evidence" '{"findings":[{"title":"x","why":"w","row":"R6","category":"docs","confidence":"confirmed","evidence":[{"kind":"guess","detail":"t"}]}]}' 1 'kind'
case_f "wrong category flagged, verdict not ship" '{"findings":[{"title":"x","why":"w","row":"R1","category":"cleanup","confidence":"confirmed","evidence":'"$ev"'}]}' 1 'ship with fixes'
case_f "plausible R1 needs tried" '{"findings":[{"title":"x","why":"w","row":"R1","category":"security","confidence":"plausible"}]}' 1 ''
case_f "rejection needs reason" '{"findings":[],"rejected":[{"title":"y","why":"w"}]}' 1 ''
case_f "missing why is sent back" '{"findings":[{"title":"x","row":"R7","category":"cleanup","confidence":"confirmed","evidence":'"$ev"'}]}' 1 ''
case_f "why over 280 characters is sent back" '{"findings":[{"title":"x","why":"'"$(printf 'w%.0s' $(seq 281))"'","row":"R7","category":"cleanup","confidence":"confirmed","evidence":'"$ev"'}]}' 1 ''
case_f "fix over 280 characters is sent back" '{"findings":[{"title":"x","why":"w","fix":"'"$(printf 'f%.0s' $(seq 281))"'","row":"R7","category":"cleanup","confidence":"confirmed","evidence":'"$ev"'}]}' 1 ''
case_f "a duplicate finding id is sent back" '{"findings":[{"id":"F2","title":"x","why":"w","row":"R7","category":"cleanup","confidence":"confirmed","evidence":'"$ev"'},{"title":"y","why":"w","row":"R7","category":"cleanup","confidence":"confirmed","evidence":'"$ev"'}]}' 1 'used by more than one finding'
case_f "an id that can't be a marker is sent back" '{"findings":[{"id":"F 1","title":"x","why":"w","row":"R7","category":"cleanup","confidence":"confirmed","evidence":'"$ev"'}]}' 1 'must be 1-40 letters'
case_f "R6 correctness allowed" '{"findings":[{"title":"x","why":"w","row":"R6","category":"correctness","confidence":"confirmed","evidence":'"$ev"'}]}' 0 '1 should-fix'
case_f "code-review skipped -> incomplete" '{"findings":[]}' 0 'incomplete' '[{"lane":"code-review","status":"Skipped"}]'
run_f '{"findings":[]}'
check "findings: newline in lane note kept in one row" 'grep -q "| code-review | Ran | a b |" "$F/report.md"'

# ---------- post.mjs ----------
P="$T/post"; PR="$T/postrepo"; mkdir -p "$P" "$PR"; cd "$PR" && git init -q && git config user.email t@t && git config user.name t
git config diff.noprefix true && git config diff.renames false
printf 'a\nb\n' > "sp ace.txt"; printf 'x\n' > "café.txt"; printf 'q\n' > 'quo"te.txt'; printf 'one\ntwo\nthree\n' > plus.txt
printf 'gone\n' > del.txt; printf 'r1\nr2\nr3\nr4\nr5\n' > old.txt; printf 'n' > nonl.txt
git add -A && git commit -qm base && B=$(git rev-parse HEAD)
printf 'a\nb\nc\n' > "sp ace.txt"; printf 'x\ny\n' > "café.txt"; printf 'q\nw\n' > 'quo"te.txt'; printf 'one\n++ tricky\ntwo\nthree\nfour\n' > plus.txt
git rm -q del.txt; git mv old.txt new.txt; printf 'r1\nr2\nr3\nr4\nr5\nr6\n' > new.txt; printf 'n\nm' > nonl.txt
git add -A && git commit -qm head && HH=$(git rev-parse HEAD)
echo "{\"repo\":\"o/r\",\"pr\":1,\"base\":\"$B\",\"head\":\"$HH\",\"root\":\"$PR\"}" > "$P/target.json"
echo "$ok" > "$P/lanes.json"
python3 - "$P" <<'EOF'
import json,sys
yes=[("sp ace.txt",3),("café.txt",2),('quo"te.txt',2),("plus.txt",2),("plus.txt",5),("new.txt",6),("nonl.txt",2)]
no=[("del.txt",1),("plus.txt",40),("new.txt",2)]
c=[{"id":f"Y{i}","title":"y","file":p,"line":l,"severity":"should-fix","confidence":"confirmed"} for i,(p,l) in enumerate(yes)]
c+=[{"id":f"N{i}","title":"n","file":p,"line":l,"severity":"should-fix","confidence":"confirmed"} for i,(p,l) in enumerate(no)]
for finding in c:
    finding.update(row='R6',category='docs',why='why-text',evidence=[dict(kind='doc',detail='README:1')])
json.dump({"findings":c},open(sys.argv[1]+'/findings.json','w'))
EOF
node "$SK/findings.mjs" "$P" >/dev/null
node "$SK/post.mjs" "$P" > "$P/out" 2>&1
check "post: dry run posts nothing" 'grep -q "dry run: nothing posted" "$P/out"'
check "post: anchors exactly the in-diff lines" 'python3 -c "import json;p=json.load(open(\"$P/review-payload.json\"));ids=sorted(c[\"body\"].split(\"pr-panel: \")[1].split(\" \")[0] for c in p[\"comments\"]);assert ids==[f\"Y{i}\" for i in range(7)], ids"'
check "post: event is COMMENT" 'python3 -c "import json;assert json.load(open(\"$P/review-payload.json\"))[\"event\"]==\"COMMENT\""'

# Where each kind of finding goes in the posted review.
P2="$T/post2"; mkdir -p "$P2"; cp "$P/target.json" "$P/lanes.json" "$P2/"
python3 - "$P2" <<'EOF2'
import json,sys
ev=[dict(kind='trace',detail='plus.txt:2')]
f=[dict(id='MF',title='mustfix-title',why='why-text',file='plus.txt',line=2,row='R1',category='correctness',confidence='confirmed',harm='h',intent='i',evidence=ev),
   dict(id='SF',title='shouldfix-title',why='why-text',file='plus.txt',line=5,row='R6',category='docs',confidence='confirmed',evidence=ev),
   dict(id='SFOFF',title='offdiff-title',why='why-text',file='plus.txt',line=40,row='R5',category='test',confidence='confirmed',evidence=ev),
   dict(id='NIT',title='nit-title',why='why-text',file='sp ace.txt',line=3,row='R7',category='cleanup',confidence='confirmed',evidence=ev),
   dict(id='Q',title='question-title',why='why-text',file='café.txt',line=2,row='R1',category='security',confidence='plausible',tried='t'),
   dict(id='PRE',title='pre-title',why='why-text',file='new.txt',line=6,row='R8',category='correctness',confidence='confirmed',evidence=ev)]
json.dump({"findings":f,"rejected":[dict(title='rejected-title',why='why-text',lanes=['code-review'],reason='a.cls:1 shows it is intended')]},open(sys.argv[1]+'/findings.json','w'))
EOF2
node "$SK/findings.mjs" "$P2" >/dev/null 2>&1
node "$SK/post.mjs" "$P2" > "$P2/out" 2>&1
layout() { python3 - "$P2/review-payload.json" "$1" <<'EOF2'
import json,sys
p=json.load(open(sys.argv[1])); b=p['body']; c=p['comments']; case=sys.argv[2]
ids=sorted(x['body'].split('pr-panel: ')[1].split(' ')[0] for x in c)
by={x['body'].split('pr-panel: ')[1].split(' ')[0]:x['body'] for x in c}
rest=b.index('<details><summary><b>❓ 1 question · 🔵 1 nitpick · ⚪ 1 pre-existing</b></summary>')
ok={'inline':ids==['MF','SF'],
    'labels':'**🔴 issue (blocking):** mustfix-title' in by.get('MF','') and '**🟡 issue (non-blocking):** shouldfix-title' in by.get('SF',''),
    'groups':(lambda r: r.index('#### ❓ Questions (1)') < r.index('**❓ question (possible must-fix):** question-title') < r.index('#### 🔵 Nitpicks (1)') < r.index('**🔵 nitpick:** nit-title') < r.index('#### ⚪ Pre-existing (1)') < r.index('**⚪ note (pre-existing):** pre-title'))(b[rest:]),
    'dot':b.splitlines()[1].startswith('🔴 **pr-panel review: needs work**'),
    'inline-fold':all((lambda o: v.index('why-text') < o and 'plus.txt:2' in v[o:v.index('</details>', o)] and 'plus.txt:2' not in v[:o])(v.index('<details><summary>Evidence</summary>')) for v in by.values()),
    'body-fold':(lambda i: (lambda o: b.index('why-text', i) < o and 'plus.txt:2' not in b[i:o] and 'plus.txt:2' in b[o:b.index('</details>', o)])(b.index('<details><summary>Evidence</summary>', i)))(b.index('offdiff-title')),
    'offdiff':'### Not on a changed line' in b and b.index('offdiff-title')<rest,
    'collapsed':all(b.index(t)>rest for t in ['nit-title','question-title','pre-title']),
    'local-only':all(t not in b for t in ['rejected-title','| Lane |','R1 ','Intent check']),
    'header':b.startswith('<!-- pr-panel -->') and 'pr-panel review: needs work' in b[:rest] and '1 must-fix (1 inline)' in b[:rest] and '2 should-fix (1 inline, 1 below)' in b[:rest]}[case]
sys.exit(0 if ok else 1)
EOF2
}
check "post: only confirmed must-fix and should-fix go inline" 'layout inline'
check "post: labels are 🔴 issue (blocking) and 🟡 issue (non-blocking)" 'layout labels'
check "post: the verdict line starts with its colour dot" 'layout dot'
check "post: questions, nitpicks and pre-existing each sit under their own heading and symbol" 'layout groups'
check "post: inline comments show why, with evidence folded below it" 'layout inline-fold'
check "post: body findings show why, with evidence only inside the fold" 'layout body-fold'
check "post: a must-fix or should-fix off the diff is visible in the body" 'layout offdiff'
check "post: nits, questions and pre-existing are collapsed under a label naming them" 'layout collapsed'
check "post: rejected, lanes, rows and intent checks stay local" 'layout local-only'
check "post: body starts with title and verdict" 'layout header'

# A posted review must not cite run files or the run directory, which PR readers can't open. The
# finding sits off the diff so its evidence is published in the body; inline comments carry no evidence.
P3="$T/post3"; mkdir -p "$P3"; cp "$P/target.json" "$P3/"
leak_case() { # name, evidence detail, lane note, [lane status]
  printf '[{"lane":"code-review","status":"Ran"},{"lane":"docs","status":"%s","note":"%s"}]' "${4:-Ran}" "$3" > "$P3/lanes.json"
  python3 - "$P3" "$2" <<'EOF2'
import json,sys
ev=[dict(kind='mutant',detail=sys.argv[2])]
f=[dict(id='MF',title='mustfix-title',why='why-text',file='plus.txt',line=40,row='R1',category='correctness',confidence='confirmed',harm='h',intent='i',evidence=ev)]
json.dump({"findings":f},open(sys.argv[1]+'/findings.json','w'))
EOF2
  rm -f "$P3/review-payload.json"
  node "$SK/findings.mjs" "$P3" >/dev/null 2>&1
  node "$SK/post.mjs" "$P3" > "$P3/out" 2>&1; code=$?
}
leak_case x 'k1 SURVIVED: mutants.json.results.json' 'ok'
check "post: evidence naming a run file is refused" '[ $code -ne 0 ] && grep -q "mutants.json.results.json" "$P3/out" && [ ! -e "$P3/review-payload.json" ]'
leak_case x 'a mutant dropping plus.txt:2 passed all 3 tests' "see $P3/lane-spec.md" Skipped
check "post: a skipped lane's note with the run directory is refused" '[ $code -ne 0 ] && [ ! -e "$P3/review-payload.json" ]'
leak_case x 'still open, see previous.json' 'ok'
check "post: evidence naming previous.json is refused" '[ $code -ne 0 ] && grep -q "previous.json" "$P3/out"'
leak_case x 'a mutant dropping plus.txt:2 passed all 3 tests' 'xhigh, 1 finding'
check "post: self-contained evidence passes" '[ $code -eq 0 ] && [ -e "$P3/review-payload.json" ]'

mkdir "$T/bin"
cat > "$T/bin/gh" <<'EOF'
#!/bin/bash
# A stand-in for `gh api`: answers from fixture files and records writes.
ep=""; method=GET; input=""; args=("$@")
for ((i=0; i<${#args[@]}; i++)); do
  case "${args[$i]}" in
    repos/*) ep="${args[$i]%%\?*}" ;;
    --method) method="${args[$((i+1))]}" ;;
    --input) input="${args[$((i+1))]}" ;;
  esac
done
body() { if [ "$input" = "-" ]; then cat; else cat "$input"; fi; }
case "$method $ep" in
  "GET repos/o/r/pulls/1") cat "$FAKE/live" ;;
  "POST repos/o/r/pulls/1/reviews") body > "$FAKE/sent"; echo '{"id":91,"html_url":"fixture"}' ;;
  "GET repos/o/r/pulls/1/reviews") echo "[$(cat "$FAKE/reviews" 2>/dev/null || echo '[]')]" ;;
  "GET repos/o/r/pulls/1/reviews/77") if [ -n "$FLAKY_500" ] && [ -e "$FAKE/put" ]; then cat "$FAKE/put"; else cat "$FAKE/review"; fi ;;
  # Like the real API: the per-review list has no line; the PR-level list (slurped pages) does.
  "GET repos/o/r/pulls/1/reviews/77/comments") python3 -c "import json,sys;print(json.dumps([dict(c,line=None,original_line=None,side=None) for c in json.load(open(sys.argv[1]))]))" "$FAKE/rcomments" ;;
  "GET repos/o/r/pulls/1/comments") echo "[$(cat "$FAKE/rcomments")]" ;;
  # FLAKY_500=1 applies the write, then fails like GitHub's 500 with an empty body.
  "PUT repos/o/r/pulls/1/reviews/77") body > "$FAKE/put"; [ -n "$FLAKY_500" ] && { echo 'unexpected end of JSON input' >&2; exit 1; }; echo '{"html_url":"fixture-edit"}' ;;
  "PATCH repos/o/r/pulls/comments/"*) body > "$FAKE/patched-${ep##*/}"; [ -n "$FLAKY_500" ] && { echo 'unexpected end of JSON input' >&2; exit 1; }; echo '{}' ;;
  "GET repos/o/r/pulls/comments/"*) cat "$FAKE/patched-${ep##*/}" 2>/dev/null || echo '{"body":""}' ;;
  *) echo "unexpected gh call: $method $ep" >&2; exit 2 ;;
esac
EOF
chmod +x "$T/bin/gh"
export PATH="$T/bin:$PATH" FAKE="$T"
[ "$(command -v gh)" = "$T/bin/gh" ] || exit 2
live() { printf '{"number":1,"base":{"repo":{"full_name":"%s"},"sha":"%s"},"head":{"sha":"%s"}}\n' "$1" "$2" "$3" > "$T/live"; }
refused() {
  rm -f "$T/sent"
  if node "$SK/post.mjs" "$P" --send > "$P/out" 2>&1 || [ -e "$T/sent" ]; then fail "post: $1"; else pass "post: $1"; fi
}
live o/r "$B" "$B"
refused "changed PR head"
live other/r "$B" "$HH"
refused "wrong repo"
live o/r "$HH" "$HH"
refused "changed merge base"
live o/r "$B" "$HH"
rm -f "$T/sent"
node "$SK/post.mjs" "$P" --send > "$P/out" 2>&1
check "post: matching target sends preview to fake gh" '[ $? -eq 0 ] && cmp "$T/sent" "$P/review-payload.json"'
check "post: the receipt records the review id and a snapshot of what was posted" 'python3 -c "import json;r=json.load(open(\"$P/posted.json\"));assert r[\"review_id\"]==91 and r[\"head\"]==\"$HH\" and len(r[\"findings\"])==10 and r[\"posted_at\"]"'
cp "$P/posted.json" "$T/posted.real"
P5="$T/post5"; mkdir -p "$P5"; cp "$P"/target.json "$P"/lanes.json "$P"/findings.json "$P"/findings.checked.json "$P"/report.md "$P5/"; mkdir "$P5/posted.json"
rm -f "$T/sent"; node "$SK/post.mjs" "$P5" --send > "$P5/out" 2>&1; p5=$?
check "post: a receipt that can't be written still reports the posted review" '[ $p5 -eq 0 ] && grep -q "^posted: fixture" "$P5/out" && grep -q "Don.t post it again" "$P5/out"'
for file in report.md findings.checked.json target.json findings.json lanes.json; do
  cp "$P/$file" "$T/saved"
  case "$file" in
    report.md) echo stale >> "$P/$file" ;;
    findings.checked.json) sed 's/"title": "y"/"title": "stale"/' "$T/saved" > "$P/$file" ;;
    target.json) sed 's/"root"/"title":"changed","root"/' "$T/saved" > "$P/$file" ;;
    findings.json) echo '{"findings":[]}' > "$P/$file" ;;
    lanes.json) echo '[]' > "$P/$file" ;;
  esac
  refused "stale $file"
  mv "$T/saved" "$P/$file"
done
# --edit: replace an earlier pr-panel review's body and inline comments in place.
python3 - "$P" "$T" "$HH" <<'EOF2'
import json,sys
P,T,HH=sys.argv[1:]
c=json.load(open(P+'/review-payload.json'))['comments']
mk=lambda b:b.split('pr-panel: ')[1].split(' ')[0]
# Includes a comment from another review (76) with the same marker, which --edit must ignore.
json.dump([dict(id=1000+i,pull_request_review_id=77,path=x['path'],line=x['line'],original_line=x['line'],original_commit_id=HH,side='RIGHT',body='<!-- pr-panel: %s -->\nold'%mk(x['body'])) for i,x in enumerate(c)]
          +[dict(id=999,pull_request_review_id=76,path='elsewhere.txt',line=1,original_line=1,original_commit_id=HH,side='RIGHT',body='<!-- pr-panel: %s -->\nother review'%mk(c[0]['body']))],open(T+'/rcomments.full','w'))
# After a later push GitHub marks a comment outdated: line becomes null, original_line stays.
json.dump([dict(x,line=None) if x['id']==1000 else x for x in json.load(open(T+'/rcomments.full'))],open(T+'/rcomments.outdated','w'))
json.dump(dict(id=77,body='<!-- pr-panel -->\nold',commit_id=HH,state='COMMENTED',submitted_at='2026-12-17T10:00:00Z'),open(T+'/review.ok','w'))
EOF2
edit_case() { # name, expect (ok|refused), review fixture, comments fixture, [--send]
  cp "$3" "$T/review"; cp "$4" "$T/rcomments"; rm -f "$T"/put "$T"/patched-*
  node "$SK/post.mjs" "$P" --edit 77 ${5:-} > "$P/out" 2>&1; code=$?
  if [ "$2" = ok ]; then [ $code -eq 0 ]; else [ $code -ne 0 ] && [ ! -e "$T/put" ] && ! ls "$T"/patched-* >/dev/null 2>&1; fi
}
edited_all() { python3 - "$P" "$T" <<'EOF2'
import json,glob,sys
P,T=sys.argv[1:]
p=json.load(open(P+'/review-payload.json'))
assert json.load(open(T+'/put'))['body']==p['body']
mk=lambda b:b.split('pr-panel: ')[1].split(' ')[0]
posted={mk(c['body']):c['id'] for c in json.load(open(T+'/rcomments')) if c.get('pull_request_review_id')==77 and c['body'].startswith('<!-- pr-panel: ')}
want={f"{T}/patched-{posted[mk(c['body'])]}":c['body'] for c in p['comments']}
assert want and sorted(glob.glob(T+'/patched-*'))==sorted(want)
assert all(json.load(open(f))['body']==b for f,b in want.items())
EOF2
}
check "edit: dry run changes nothing" 'edit_case dry ok "$T/review.ok" "$T/rcomments.full" && [ ! -e "$T/put" ] && ! ls "$T"/patched-* >/dev/null 2>&1'
check "edit: --send replaces the body and every inline comment" 'edit_case send ok "$T/review.ok" "$T/rcomments.full" --send && edited_all'
check "edit: an outdated comment is matched by where it was posted" 'edit_case outdated ok "$T/review.ok" "$T/rcomments.outdated" --send && edited_all'
live o/r "$B" 1111111111111111111111111111111111111111
FLAKY_500=1 edit_case flaky ok "$T/review.ok" "$T/rcomments.full" --send; flaky_code=$code
check "edit: an update GitHub applied but answered with an error counts as done" '[ $flaky_code -eq 0 ] && edited_all && grep -q "^edited:" "$P/out"'
check "edit: still works after the PR gets new commits" 'edit_case pushed ok "$T/review.ok" "$T/rcomments.full" --send && edited_all'
rm -f "$T/sent"; node "$SK/post.mjs" "$P" --send > "$P/out" 2>&1
check "post: a new review is still refused after new commits" '[ $? -ne 0 ] && [ ! -e "$T/sent" ]'
live o/r "$B" "$HH"
python3 -c "import json;c=json.load(open('$T/rcomments.full'));json.dump([x for x in c if x['id']!=1000],open('$T/rcomments.missing','w'))"
check "edit: refuses when a finding has no posted comment" 'edit_case missing refused "$T/review.ok" "$T/rcomments.missing" --send && grep -q "has no posted comment to replace" "$P/out"'
python3 -c "import json;r=json.load(open('$T/review.ok'));r['commit_id']='0'*40;json.dump(r,open('$T/review.stale','w'))"
check "edit: refuses a review on another commit" 'edit_case stale refused "$T/review.stale" "$T/rcomments.full" --send && grep -q "not the reviewed" "$P/out"'
python3 -c "import json;r=json.load(open('$T/review.ok'));r['body']='LGTM';json.dump(r,open('$T/review.human','w'))"
python3 -c "import json;r=json.load(open('$T/review.ok'));r['body']='# pr-panel review notes from Alice';json.dump(r,open('$T/review.lookalike','w'))"
check "edit: refuses a human review that only looks like pr-panel's" 'edit_case lookalike refused "$T/review.lookalike" "$T/rcomments.full" --send && grep -q "is not a pr-panel review" "$P/out"'
python3 -c "import json;c=json.load(open('$T/rcomments.full'));c[0]['body']='quoting <!-- pr-panel: '+c[0]['body'].split('pr-panel: ')[1];json.dump(c,open('$T/rcomments.quoted','w'))"
check "edit: a marker that isn't at the start of a comment doesn't count" 'edit_case quoted refused "$T/review.ok" "$T/rcomments.quoted" --send && grep -q "has no pr-panel marker" "$P/out"'
python3 -c "import json;c=json.load(open('$T/rcomments.full'));c[0]['side']='LEFT';json.dump(c,open('$T/rcomments.left','w'))"
check "edit: a comment on the left side doesn't match" 'edit_case left refused "$T/review.ok" "$T/rcomments.left" --send'
python3 -c "import json;c=json.load(open('$T/rcomments.full'));d=dict(c[0],id=4242);json.dump(c+[d],open('$T/rcomments.dupe','w'))"
check "edit: a marker on two posted comments is refused" 'edit_case dupe refused "$T/review.ok" "$T/rcomments.dupe" --send && grep -q "appears on more than one posted comment" "$P/out"'
python3 -c "import json;r=json.load(open('$T/review.ok'));r['state']='PENDING';r['submitted_at']=None;json.dump(r,open('$T/review.pending','w'))"
check "edit: refuses a review that isn't submitted" 'edit_case pending refused "$T/review.pending" "$T/rcomments.full" --send && grep -q "is not submitted" "$P/out"'
python3 -c "import json;c=json.load(open('$T/rcomments.full'));b=c[0]['body'].split(chr(10));b[0]=b[0]+' see above';c[0]['body']=chr(10).join(b);json.dump(c,open('$T/rcomments.prose','w'))"
check "edit: a marker line with extra text doesn't count" 'edit_case prose refused "$T/review.ok" "$T/rcomments.prose" --send && grep -q "has no pr-panel marker" "$P/out"'
check "edit: refuses a review that isn't pr-panel's" 'edit_case human refused "$T/review.human" "$T/rcomments.full" --send && grep -q "is not a pr-panel review" "$P/out"'
# ---------- follow-up reviews ----------
# previous.mjs: sibling runs of the same PR in the cache folder; the posted review picks the one.
FC="$T/cache/o/r"; mkdir -p "$FC/run.old" "$FC/run.older" "$FC/run.other" "$FC/run.cur"
python3 - "$FC" "$HH" "$B" <<'EOF2'
import json,sys,os,time
FC,HH,B=sys.argv[1:]
t=lambda pr,head:dict(repo='o/r',pr=pr,base=B,head=head,title='t',root='/x')
mk=lambda i,sev,conf:dict(id=i,title=i+'-title',file='plus.txt',line=2,severity=sev,confidence=conf,why='w')
for d,pr,head in [('run.old',1,HH),('run.older',1,'a'*40),('run.other',2,HH),('run.cur',1,'b'*40)]:
    json.dump(t(pr,head),open(f'{FC}/{d}/target.json','w'))
for d in ['run.old','run.older','run.other']:
    json.dump(dict(counted=[mk('F1','must-fix','confirmed'),mk('F2','should-fix','confirmed'),mk('F3','nit','confirmed'),mk('F4','should-fix','plausible')]),open(f'{FC}/{d}/findings.checked.json','w'))
os.utime(f'{FC}/run.older/findings.checked.json',(time.time()+60,time.time()+60))
EOF2
printf '[{"id":77,"body":"<!-- pr-panel -->\\nold","commit_id":"%s","submitted_at":"2026-12-17T10:00:00Z","html_url":"https://x/review77"}]' "$HH" > "$T/reviews"
printf '[{"id":5,"pull_request_review_id":77,"body":"<!-- pr-panel: F1 -->\\nx","html_url":"https://x/c1"},{"id":6,"pull_request_review_id":76,"body":"<!-- pr-panel: F2 -->\\nx","html_url":"https://x/wrong"}]' > "$T/rcomments"
prev() { python3 -c "import json,sys;p=json.load(open('$FC/run.cur/previous.json'));print($1)"; }
node "$SK/previous.mjs" "$FC/run.cur" > "$T/prev.out" 2>&1
check "previous: picks the run whose head is the posted review's commit" '[ "$(prev "p[\"head\"]")" = "$HH" ] && [ "$(prev "p[\"review_id\"]")" = 77 ]'
check "previous: keeps only confirmed must-fix and should-fix" '[ "$(prev "[f[\"id\"] for f in p[\"findings\"]]")" = "['"'"'F1'"'"', '"'"'F2'"'"']" ]'
check "previous: links findings to that review's comments only" '[ "$(prev "[f[\"url\"] for f in p[\"findings\"]]")" = "['"'"'https://x/c1'"'"', '"'"'https://x/review77'"'"']" ]'
check "previous: a finding with no inline comment links to the review" '[ "$(prev "[f[\"link\"] for f in p[\"findings\"]]")" = "['"'"'comment'"'"', '"'"'review'"'"']" ]'
rm -f "$T/reviews" "$FC/run.cur/previous.json"; node "$SK/previous.mjs" "$FC/run.cur" > "$T/prev.out" 2>&1
check "previous: with nothing posted, takes the latest earlier run" '[ "$(prev "p[\"head\"]")" = "$(printf a%.0s $(seq 40))" ] && [ "$(prev "p[\"review_id\"]")" = None ]'
printf '[{"id":78,"body":"<!-- pr-panel -->","commit_id":"%s","submitted_at":"2026-12-17T11:00:00Z","html_url":"u"}]' "$(printf c%.0s $(seq 40))" > "$T/reviews"
rm -f "$FC/run.cur/previous.json"; node "$SK/previous.mjs" "$FC/run.cur" > "$T/prev.out" 2>&1
check "previous: no run matching the posted review means a first review" '[ ! -e "$FC/run.cur/previous.json" ] && grep -q "treating this as a first review" "$T/prev.out"'
rm -f "$T/reviews"

# Reviews: pending ones and human look-alikes don't count, and ties go to the higher id.
latest() { node --input-type=module -e "import { latestPanelReview } from '$SK/github.mjs'; const r = latestPanelReview(JSON.parse(process.argv[1])); console.log(r ? r.id : 'none');" "$1"; }
check "previous: a pending review is skipped" '[ "$(latest '"'"'[{"id":77,"body":"<!-- pr-panel -->","state":"COMMENTED","submitted_at":"2026-12-17T10:00:00Z"},{"id":80,"body":"<!-- pr-panel -->","state":"PENDING","submitted_at":null}]'"'"')" = 77 ]'
check "previous: equal times go to the higher review id" '[ "$(latest '"'"'[{"id":77,"body":"<!-- pr-panel -->","state":"COMMENTED","submitted_at":"2026-12-17T10:00:00Z"},{"id":79,"body":"<!-- pr-panel -->","state":"COMMENTED","submitted_at":"2026-12-17T10:00:00Z"}]'"'"')" = 79 ]'
check "previous: a human review that looks like pr-panel's is ignored" '[ "$(latest '"'"'[{"id":81,"body":"# pr-panel review notes from Alice","state":"COMMENTED","submitted_at":"2026-12-17T10:00:00Z"}]'"'"')" = none ]'

# Several runs at the posted commit: the one that recorded posting it wins; otherwise refuse.
mkdir -p "$FC/run.dup" "$FC/run.bad"
cp "$FC/run.old/target.json" "$FC/run.dup/"; cp "$FC/run.old/findings.checked.json" "$FC/run.dup/"
cp "$FC/run.old/target.json" "$FC/run.bad/"; python3 -c "import json;c=json.load(open('$FC/run.old/findings.checked.json'));c['flagged']=[{'title':'x','reason':'y'}];json.dump(c,open('$FC/run.bad/findings.checked.json','w'))"
touch "$FC/run.dup/findings.checked.json" "$FC/run.bad/findings.checked.json"
printf '[{"id":77,"body":"<!-- pr-panel -->\\nold","state":"COMMENTED","commit_id":"%s","submitted_at":"2026-12-17T10:00:00Z","html_url":"https://x/review77"}]' "$HH" > "$T/reviews"
printf '[{"id":5,"pull_request_review_id":77,"body":"<!-- pr-panel: F1 -->\\nx","html_url":"https://x/c1"}]' > "$T/rcomments"
echo '{"previous":"stale"}' > "$FC/run.cur/previous.json"
node "$SK/previous.mjs" "$FC/run.cur" > "$T/prev.out" 2>&1
check "previous: two unrecorded runs at the posted commit are refused, and stale output removed" '[ ! -e "$FC/run.cur/previous.json" ] && grep -q "several earlier runs" "$T/prev.out"'
echo '{"review_id":77}' > "$FC/run.old/posted.json"
node "$SK/previous.mjs" "$FC/run.cur" > "$T/prev.out" 2>&1
check "previous: the run that recorded posting the review wins over a newer one" '[ "$(prev "p[\"run_dir\"].split(\"/\")[-1]")" = run.old ]'
check "previous: a run that failed validation is never chosen" '! grep -q run.bad "$FC/run.cur/previous.json"'
rm -f "$T/reviews"; python3 -c "import os,time;os.utime('$FC/run.bad/findings.checked.json',(time.time()+600,time.time()+600))"
node "$SK/previous.mjs" "$FC/run.cur" > "$T/prev.out" 2>&1
check "previous: with nothing posted, a newer run that failed validation is skipped" '[ "$(prev "p[\"run_dir\"].split(\"/\")[-1]")" != run.bad ]'
printf '[{"id":77,"body":"<!-- pr-panel -->\\nold","state":"COMMENTED","commit_id":"%s","submitted_at":"2026-12-17T10:00:00Z","html_url":"https://x/review77"}]' "$HH" > "$T/reviews"

# A receipt written by a real post: previous.mjs uses its snapshot, even after the run's files change.
mkdir -p "$FC/run.real"; cp "$P/target.json" "$P/findings.checked.json" "$FC/run.real/"; cp "$T/posted.real" "$FC/run.real/posted.json"
printf '[{"id":91,"body":"<!-- pr-panel -->\\nreal","state":"COMMENTED","commit_id":"%s","submitted_at":"2026-12-17T11:30:00Z","html_url":"https://x/review91"}]' "$HH" > "$T/reviews"
echo '[]' > "$T/rcomments"
python3 -c "import json;p='$FC/run.real/findings.checked.json';c=json.load(open(p));c['counted'][0]['line']=999;json.dump(c,open(p,'w'))"
node "$SK/previous.mjs" "$FC/run.cur" > "$T/prev.out" 2>&1
check "previous: a real receipt picks its run and its snapshot wins over later file changes" '[ "$(prev "p[\"run_dir\"].split(\"/\")[-1]")" = run.real ] && [ "$(prev "[f[\"line\"] for f in p[\"findings\"] if f[\"id\"]==\"Y0\"][0]")" != 999 ]'
# A second receipt for the same review (an edit from another run): the newest wins.
mkdir -p "$FC/run.real2"; cp "$FC/run.real/"* "$FC/run.real2/"; python3 -c "import json;p='$FC/run.real2/posted.json';r=json.load(open(p));r['posted_at']='2999-01-01T00:00:00Z';json.dump(r,open(p,'w'))"
node "$SK/previous.mjs" "$FC/run.cur" > "$T/prev.out" 2>&1
check "previous: with two receipts for one review, the newest wins" '[ "$(prev "p[\"run_dir\"].split(\"/\")[-1]")" = run.real2 ]'
# Receipts exist, but the latest review isn't one of them: refuse rather than guess by commit.
printf '[{"id":92,"body":"<!-- pr-panel -->\\nother","state":"COMMENTED","commit_id":"%s","submitted_at":"2026-12-17T12:30:00Z","html_url":"u"}]' "$HH" > "$T/reviews"
node "$SK/previous.mjs" "$FC/run.cur" > "$T/prev.out" 2>&1
check "previous: a review no receipt names isn't guessed by commit when receipts exist" '[ ! -e "$FC/run.cur/previous.json" ] && grep -q "recorded by any earlier run" "$T/prev.out"'
rm -rf "$FC/run.real" "$FC/run.real2"
# An unreadable sibling run is skipped with a warning.
mkdir -p "$FC/run.junk"; echo '{' > "$FC/run.junk/target.json"; echo '{}' > "$FC/run.junk/findings.checked.json"
printf '[{"id":77,"body":"<!-- pr-panel -->\\nold","state":"COMMENTED","commit_id":"%s","submitted_at":"2026-12-17T10:00:00Z","html_url":"https://x/review77"}]' "$HH" > "$T/reviews"
node "$SK/previous.mjs" "$FC/run.cur" > "$T/prev.out" 2>&1
check "previous: an unreadable sibling run is skipped with a warning" '[ $? -eq 0 ] && [ -e "$FC/run.cur/previous.json" ] && grep -q "skipped .*run.junk" "$T/prev.out"'
rm -rf "$FC/run.junk"

# A chain A -> B -> C: B's still-open finding keeps pointing at A's comment.
mkdir -p "$FC/run.b"; HB=$(printf e%.0s $(seq 40))
python3 - "$FC" "$HB" "$B" <<'EOF2'
import json,sys
FC,HB,B=sys.argv[1:]
json.dump(dict(repo='o/r',pr=1,base=B,head=HB,title='t',root='/x'),open(f'{FC}/run.b/target.json','w'))
json.dump(dict(counted=[dict(id='B1',previous_id='F1',title='b1',file='plus.txt',line=2,severity='should-fix',confidence='confirmed',why='w')]),open(f'{FC}/run.b/findings.checked.json','w'))
json.dump(dict(head='x'*40,findings=[dict(id='F1',url='https://x/c1',link='comment')]),open(f'{FC}/run.b/previous.json','w'))
json.dump(dict(review_id=90),open(f'{FC}/run.b/posted.json','w'))
EOF2
printf '[{"id":90,"body":"<!-- pr-panel -->\\nB","state":"COMMENTED","commit_id":"%s","submitted_at":"2026-12-17T12:00:00Z","html_url":"https://x/review90"}]' "$HB" > "$T/reviews"
echo '[]' > "$T/rcomments"
node "$SK/previous.mjs" "$FC/run.cur" > "$T/prev.out" 2>&1
check "previous: a still-open finding keeps its original comment across follow-ups" '[ "$(prev "[(f[\"id\"],f[\"url\"],f[\"link\"]) for f in p[\"findings\"]]")" = "[('"'"'B1'"'"', '"'"'https://x/c1'"'"', '"'"'comment'"'"')]" ]'

# GitHub responses over Node's 1 MB default don't break it.
python3 -c "import json;json.dump([dict(id=1000+i,pull_request_review_id=90,body='<!-- pr-panel: Z%d -->\n'%i+'x'*12000,html_url='u') for i in range(100)],open('$T/rcomments','w'))"
node "$SK/previous.mjs" "$FC/run.cur" > "$T/prev.out" 2>&1
check "previous: a 1.2 MB comment list is read" '[ $? -eq 0 ] && [ -e "$FC/run.cur/previous.json" ]'
rm -f "$T/reviews" "$T/rcomments"

# findings.mjs: every earlier finding needs a status, and open ones link to one current finding.
P4="$T/post4"; mkdir -p "$P4"; cp "$P/target.json" "$P/lanes.json" "$P4/"
printf '{"head":"%s","review_url":"https://x/review77","findings":[{"id":"F1","severity":"must-fix","title":"old-fixed-title","url":"https://x/c1","link":"comment"},{"id":"F2","severity":"should-fix","title":"old-open-title","url":"https://x/review77","link":"review"},{"id":"F9","severity":"should-fix","title":"old-gone-title","url":null,"link":null}]}' "$(printf d%.0s $(seq 40))" > "$P4/previous.json"
follow() { # findings json for P4; prints exit code
  printf '%s' "$1" > "$P4/findings.json"; node "$SK/findings.mjs" "$P4" > "$P4/out" 2>&1; echo $?; }
EV='[{"kind":"trace","detail":"plus.txt:2"}]'
NEWF='{"id":"A","title":"new-title","why":"w","file":"plus.txt","line":2,"row":"R1","category":"correctness","confidence":"confirmed","harm":"h","intent":"i","evidence":'"$EV"'}'
OPENF='{"id":"B","previous_id":"F2","title":"still-title","why":"still-why","file":"plus.txt","line":5,"row":"R6","category":"docs","confidence":"confirmed","evidence":'"$EV"'}'
GOOD='{"findings":['"$NEWF,$OPENF"'],"previous":[{"id":"F1","status":"fixed","evidence":'"$EV"'},{"id":"F2","status":"open"},{"id":"F9","status":"gone","evidence":'"$EV"'}]}'
check "follow-up: statuses for every earlier finding pass" '[ "$(follow "$GOOD")" = 0 ] && grep -q "Since the last review" "$P4/report.md"'
MISSING='{"findings":['"$NEWF,$OPENF"'],"previous":[{"id":"F1","status":"fixed","evidence":'"$EV"'},{"id":"F2","status":"open"}]}'
NOLINK='{"findings":['"$NEWF"'],"previous":[{"id":"F1","status":"fixed","evidence":'"$EV"'},{"id":"F2","status":"open"},{"id":"F9","status":"gone","evidence":'"$EV"'}]}'
NOEV='{"findings":['"$NEWF,$OPENF"'],"previous":[{"id":"F1","status":"fixed"},{"id":"F2","status":"open"},{"id":"F9","status":"gone","evidence":'"$EV"'}]}'
BADLINK='{"findings":['"$NEWF,$OPENF"'],"previous":[{"id":"F1","status":"fixed","evidence":'"$EV"'},{"id":"F2","status":"fixed","evidence":'"$EV"'},{"id":"F9","status":"gone","evidence":'"$EV"'}]}'
check "follow-up: a missing status is sent back" '[ "$(follow "$MISSING")" = 1 ]'
check "follow-up: open without a linked current finding is sent back" '[ "$(follow "$NOLINK")" = 1 ]'
check "follow-up: fixed without evidence is sent back" '[ "$(follow "$NOEV")" = 1 ]'
check "follow-up: previous_id naming a fixed finding is sent back" '[ "$(follow "$BADLINK")" = 1 ]'

NOKIND='{"findings":['"$NEWF,$OPENF"'],"previous":[{"id":"F1","status":"fixed","evidence":[{"detail":"plus.txt:2"}]},{"id":"F2","status":"open"},{"id":"F9","status":"gone","evidence":'"$EV"'}]}'
check "follow-up: fixed evidence without a kind is sent back" '[ "$(follow "$NOKIND")" = 1 ]'

# post.mjs: only new findings go inline; still-open ones link to their earlier comment.
follow "$GOOD" >/dev/null; node "$SK/post.mjs" "$P4" > "$P4/out" 2>&1
fl() { python3 - "$P4/review-payload.json" "$1" "$(printf d%.0s $(seq 10))" <<'EOF2'
import json,sys
p=json.load(open(sys.argv[1])); b=p['body']; case=sys.argv[2]; h=sys.argv[3]
ids=[c['body'].split('pr-panel: ')[1].split(' ')[0] for c in p['comments']]
res=b.find('### ✅ Resolved since the last review'); still=b.find('### Still open from the last review')
ok={'inline':ids==['A'],
    'summary':f'Since the last review (`{h}`): ✅ 1 fixed · 1 no longer applies · 1 still open · 1 new' in b,
    'resolved':res>=0 and 'old-fixed-title ([earlier comment](https://x/c1))' in b[res:] and 'old-gone-title: no longer applies' in b[res:],
    'still':still>=0 and 'still-title · [earlier review](https://x/review77)' in b[still:] and 'still-why' in b[still:] and b.count('still-title')==1}[case]
sys.exit(0 if ok else 1)
EOF2
}
check "follow-up post: only new findings go inline" 'fl inline'
check "follow-up post: the summary line counts fixed, gone, open and new" 'fl summary'
check "follow-up post: resolved findings are listed with their earlier comments" 'fl resolved'
check "follow-up post: a still-open finding links its earlier comment and isn't reposted" 'fl still'
cp "$P4/previous.json" "$T/prev4.saved"; python3 -c "import json;p=json.load(open('$P4/previous.json'));p['findings'][1]['url']=None;json.dump(p,open('$P4/previous.json','w'))"
node "$SK/post.mjs" "$P4" > "$P4/out" 2>&1
check "follow-up post: previous.json changed after validation is refused" '[ $? -ne 0 ] && grep -q "saved review changed" "$P4/out"'
mv "$T/prev4.saved" "$P4/previous.json"
DOWN='{"findings":['"$NEWF"',{"id":"B","previous_id":"F2","title":"still-title","why":"still-why","file":"plus.txt","line":5,"row":"R6","category":"docs","confidence":"plausible"}],"previous":[{"id":"F1","status":"fixed","evidence":'"$EV"'},{"id":"F2","status":"open"},{"id":"F9","status":"gone","evidence":'"$EV"'}]}'
follow "$DOWN" >/dev/null; node "$SK/post.mjs" "$P4" > "$P4/out" 2>&1
rm -f "$T/sent" "$P4/posted.json"; node "$SK/post.mjs" "$P4" --send > "$P4/send.out" 2>&1
check "follow-up post: a downgraded still-open finding stays in the receipt" 'python3 -c "import json;r=json.load(open(\"$P4/posted.json\"));assert [(f[\"id\"],f[\"confidence\"]) for f in r[\"findings\"] if f[\"id\"]==\"B\"]==[(\"B\",\"plausible\")]"'
check "follow-up post: a downgraded still-open finding keeps its earlier link" 'python3 -c "import json;b=json.load(open(\"$P4/review-payload.json\"))[\"body\"];i=b.index(\"still-title\");assert \"[earlier review](https://x/review77)\" in b[i:i+200]"'

echo '{"findings":[{"row":"R1","category":"docs","title":"invalid","confidence":"confirmed"}]}' > "$P/findings.json"
node "$SK/findings.mjs" "$P" >/dev/null 2>&1
refused "flagged finding"
node "$SK/post.mjs" "$P" >/dev/null 2>&1
check "post: failed validation also blocks dry run" '[ $? -ne 0 ]'

echo
if [ $fails -eq 0 ]; then echo "all passed"; else echo "$fails failed"; exit 1; fi
