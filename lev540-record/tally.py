"""tally.py <folder> <blocks> <rounds in a block>: from the timers gone to the record whole, for each version."""
import json
import sys

folder, blocks, rounds = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
print('| version | rounds | gap ms: least | median | most | timers gone, ms after the stop (median) | not exactly 2 after 1.5 s |')
print('|---|---|---|---|---|---|---|')
for piece in ['base', 'fix']:
    rows = []
    for block in range(1, blocks + 1):
        with open(f'{folder}/{piece}.{block}.log', encoding='utf-8') as log:
            rows += [json.loads(line.split('RECORD ', 1)[1]) for line in log if line.startswith('RECORD ')]
    assert len(rows) == blocks * rounds, (piece, len(rows))
    gaps = sorted(r['whole'] - r['gone'] for r in rows)
    gone = sorted(r['gone'] for r in rows)
    print('|', ' | '.join(str(v) for v in [piece, len(rows), gaps[0], gaps[len(gaps) // 2], gaps[-1], gone[len(gone) // 2], sum(r['later'] != 2 for r in rows)]), '|')
    print('gaps', piece, gaps, file=sys.stderr)
