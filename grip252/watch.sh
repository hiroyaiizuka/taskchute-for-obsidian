#!/usr/bin/env bash
# Throwaway: writes down every browser process and every browser window, with the time, until it is killed.
# Arguments only, never the environment of a process.
out="$1"
echo "$(date +%s%3N) watching" > "$out"
seen=" "
while true; do
  now=$(date +%s%3N)
  while read -r pid ppid args; do
    case "$seen" in *" $pid "*) continue ;; esac
    seen="$seen$pid "
    echo "$now process $pid parent $ppid ($(ps -o comm= -p "$ppid" 2>/dev/null)) ${args:0:300}" >> "$out"
  done < <(ps -eo pid=,ppid=,args= | grep -E 'google/chrome|google-chrome|xdg-open|sensible-browser|firefox|chromium' | grep -v grep)
  xwininfo -root -tree 2>/dev/null | grep -iE 'google chrome|google-chrome|firefox|chromium' | while read -r line; do echo "$now window $line"; done >> "$out"
  sleep 0.05
done
