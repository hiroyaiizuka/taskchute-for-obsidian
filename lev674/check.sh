#!/bin/bash
# check.sh <base|old|new>, run in the subject checkout: what a failed test prints on this side.
# Prints verdicts only, never a log.
side=$1; ESC=$(printf '\033'); bad=0; D=tests/zz674; mkdir -p "$D" "$RUNNER_TEMP/l"; L=$RUNNER_TEMP/l
say() { echo "$side | $1 | wanted $2 | got $3"; [ "$2" = "$3" ] || bad=1; }
yes() { grep -q "$1" "$2" && echo yes || echo no; }
for n in 1 2; do printf "it('differs %s', () => { expect({ a: 1 }).toEqual({ a: 2 }) })\n" $n > "$D/colour$n.test.ts"; done
printf "it('names', () => { expect(Object.keys(process.env)).toEqual([]) })\n" > "$D/names.test.ts"
printf "it('values', () => { expect([{ env: { ...process.env } }]).toHaveLength(2) })\n" > "$D/values.test.ts"
[ "$side" = old ] && c=no || c=yes
[ "$side" = base ] && s=yes || s=no
FORCE_COLOR=1 npx jest -w 2 --runTestsByPath "$D/colour1.test.ts" "$D/colour2.test.ts" > "$L/4" 2>&1
say "both colour tests ran" yes "$(sed "s/$ESC\[[0-9;]*m//g" "$L/4" | yes 'Tests: *2 failed, 2 total' /dev/stdin)"
say "colours with workers" $c "$(yes "$ESC\[32m- *Expected" "$L/4")"
env -u CI -u FORCE_COLOR TERM=xterm-256color script -qec "npx jest -i --runTestsByPath $D/colour1.test.ts" /dev/null > "$L/5" 2>&1
say "colours in a terminal, one process" $c "$(yes "$ESC\[32m- *Expected" "$L/5")"
TASKCHUTE_OWNER_WATCH_TRACE="$RUNNER_TEMP/trace.log" npx jest --runInBand --runTestsByPath tests/features/ai-task/terminal-session-broker-resilience.integration.test.ts -t 'a broker SIGKILL closes the watchdog pipe' > "$L/6" 2>&1
say "the traced test passed" yes "$(yes 'Tests:.* 1 passed' "$L/6")"
say "the watchdog wrote its trace" $c "$([ -s "$RUNNER_TEMP/trace.log" ] && echo yes || echo no)"
LEV674_SAMPLE=sample-value-674 npx jest -i --runTestsByPath "$D/names.test.ts" "$D/values.test.ts" > "$L/7" 2>&1
say "both sample tests failed" yes "$(yes 'Tests: *2 failed, 2 total' "$L/7")"
say "the sample name is printed" $s "$(yes LEV674_SAMPLE "$L/7")"
say "the sample value is printed" $s "$(yes sample-value-674 "$L/7")"
if [ "$side" = new ]; then
  G=tests/guardrails/jest-own-home.test.ts
  one() { npx jest --runInBand --runTestsByPath "$1" > "$L/g" 2>&1; }
  one $G; say "a guard test fails unchanged" no "$(yes 'Tests:.* failed' "$L/g")"
  cp jest.config.js "$L/config"; cp tests/setup/needed-env-only.ts "$L/setup"; cp tests/features/ai-task/aiRunTurnsHarness.ts "$L/child"
  sed -i "s#, '<rootDir>/tests/setup/needed-env-only.ts'##" jest.config.js; one $G
  say "guard fails once without the setup file" yes "$(yes 'Tests: *1 failed' "$L/g")"; cp "$L/config" jest.config.js
  sed -i 's/ delete process.env\[name\]/ void name/' tests/setup/needed-env-only.ts; one $G
  say "guard fails once when nothing is removed" yes "$(yes 'Tests: *1 failed' "$L/g")"; cp "$L/setup" tests/setup/needed-env-only.ts
  git show HEAD:tests/features/ai-task/aiRunTurnsHarness.ts > tests/features/ai-task/aiRunTurnsHarness.ts; one tests/features/ai-task/ai-run-turns.test.ts
  say "no test fails with the old Child" no "$(yes 'Tests:.* failed' "$L/g")"; cp "$L/child" tests/features/ai-task/aiRunTurnsHarness.ts
fi
exit $bad
