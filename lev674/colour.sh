#!/bin/bash
# colour.sh <base|old|new>: every colour code in the output of a failing test, in four ways of running it.
side=$1; ESC=$(printf '\033'); D=tests/zz674; mkdir -p "$D"
printf "it('differs', () => { expect({ a: 1 }).toEqual({ a: 2 }) })\n" > "$D/colour1.test.ts"
printf "it('differs too', () => { expect('one').toBe('two') })\n" > "$D/colour2.test.ts"
T="$D/colour1.test.ts $D/colour2.test.ts"
codes() { echo "$side | $1 | $(grep -o "$ESC\[[0-9;]*m" "$2" | tr -d "$ESC" | sort | uniq -c | awk '{printf "%s x%s  ", $2, $1}')| code frame coloured $(grep -cE "$ESC\[[0-9;]*m *(>|\|)" "$2")"; }
L=$RUNNER_TEMP/c; mkdir -p "$L"
FORCE_COLOR=1 npx jest -w 2 --runTestsByPath $T > "$L/1" 2>&1; codes "workers, FORCE_COLOR=1" "$L/1"
env -u CI -u FORCE_COLOR TERM=xterm-256color script -qec "npx jest -w 2 --runTestsByPath $T" /dev/null > "$L/2" 2>&1; codes "terminal, workers" "$L/2"
env -u CI -u FORCE_COLOR TERM=xterm-256color script -qec "npx jest -i --runTestsByPath $T" /dev/null > "$L/3" 2>&1; codes "terminal, one process" "$L/3"
CI=true npx jest --runTestsByPath $T > "$L/4" 2>&1; codes "CI, no terminal" "$L/4"
CI=true NO_COLOR=1 npx jest --runTestsByPath $T > "$L/5" 2>&1; codes "CI, NO_COLOR=1" "$L/5"
