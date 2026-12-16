/**
 * The broker's copy of advanceCodexModes (CodexTerminalReplay.ts).
 *
 * The broker runs as `node -e <one string>`, so it cannot import the renderer
 * function. Serialising that function with toString() also copies whatever a
 * transform added to it, such as Jest's coverage counters, which the broker
 * does not have. This fragment is plain ES2018 instead, and
 * codex-modes-source.test.ts checks that both copies give the same result.
 */
export const CODEX_MODES_SOURCE = String.raw`function advanceCodexModes(prefix, discarded) {
  const text = prefix + discarded;
  const active = new Map();
  const commands = /\x1bc|\x1b\[\?([0-9;]+)([hl])/g;
  let match;
  while ((match = commands.exec(text))) {
    if (!match[1]) {
      active.clear();
      continue;
    }
    for (const mode of match[1].split(';')) {
      if (!/^(1049|100[023467]|2004)$/.test(mode)) continue;
      const enabled = match[2] === 'h';
      if (mode === '1049' && !enabled) active.clear();
      if (enabled || mode === '1007') active.set(mode, '\x1b[?' + mode + match[2]);
      else active.delete(mode);
    }
  }
  const pending = /\x1b(?:\[[?0-9;:]{0,64})?$/.exec(text);
  return Array.from(active.values()).join('') + (pending ? pending[0] : '');
}`
