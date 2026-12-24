"""tally.py <log> <rounds>: how often the record was short at the first read, and how long it took to be whole."""
import json
import sys

rows = [json.loads(line.split('RECORD ', 1)[1]) for line in open(sys.argv[1], encoding='utf-8') if line.startswith('RECORD ')]
assert len(rows) == int(sys.argv[2]), len(rows)
print('rounds', len(rows), '| short at the first read', sum(r['atOnce'] < 2 for r in rows),
      '| longest wait ms', max(r['ms'] for r in rows), '| not exactly 2 after 1.5 s', sum(r['later'] != 2 for r in rows))
print('waits of the short ones', sorted(r['ms'] for r in rows if r['atOnce'] < 2))
