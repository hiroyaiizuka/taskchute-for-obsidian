/**
 * AI Task - Antigravity CLI (`agy`)
 *
 * Verified on agy v1.5.29:
 * - Interactive launch with initial prompt: `agy [...extraArgs] -i=PROMPT`
 *   (empty prompt: plain `agy [...extraArgs]`).
 * - Headless stream execution: `agy -p=PROMPT --output-format stream-json`
 *   (see antigravityHeadless below).
 * - Execution modes: manual = `[]`, auto (default) = `['--mode', 'auto']`,
 *   skip-permissions = `['--dangerously-skip-permissions']`.
 * - Models & reasoning: `agy models` lists effort-suffixed IDs such as
 *   `gemini-4-neon-high\tGemini 4 Neon (High)`, while passing both an
 *   effort-suffixed `--model` and `--effort` conflicts. We normalize effort
 *   variants to their base model ID (`gemini-4-neon`) and record the supported
 *   `reasoningLevels` so `--model` works cleanly both with and without
 *   `--effort`.
 */

import antigravityLogo from '@lobehub/icons-static-svg/icons/antigravity.svg'
import { StreamJsonDispatcher, type StreamJsonCommand } from '../services/dispatchers/StreamJsonDispatcher'
import { createAntigravityStreamParser, parseAntigravityLine } from '../services/streams/antigravityStream'
import { newestPerLine, withoutVariantWords } from '../models/modelLines'
import type { AiAgentDefinition, AiListedModel } from './AiAgentDefinition'
import { windowsJoin } from './windowsPaths'
import { antigravitySessions } from '../sessions/antigravitySessions'
import type { AiReasoningBudget } from '../config/AiTaskAdvancedOptions'

const EFFORT_PREFIX = '--effort='
const ANTIGRAVITY_EFFORT_BUDGETS: readonly AiReasoningBudget[] = [
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
]
const EFFORT_SUFFIX_PATTERN = /^(.+)-(none|low|medium|high|xhigh|max)$/iu
const EFFORT_PARENS_PATTERN = /\s*\((?:None|Low|Medium|High|XHigh|Extra High|Max)\)\s*$/iu
const ANSI_ESCAPE_PATTERN = new RegExp(`${String.fromCharCode(0x1b)}\\[[0-9;?]*[ -/]*[@-~]`, 'gu')
const MODEL_ROW_PATTERN = /^([A-Za-z0-9][A-Za-z0-9._:/-]*)(?:\t+|\s{2,})(.+)$/u

function cleanAntigravityModelLabel(rawLabel: string): string {
  const withoutEffortParens = rawLabel.replace(EFFORT_PARENS_PATTERN, '').trim()
  return withoutVariantWords(withoutEffortParens) || rawLabel.trim()
}

/**
 * Parse `agy models` output. Handles both TTY output (`\r` braille spinner +
 * space-padded columns) and piped output (`Fetching available models...` +
 * tab-separated `<id>\t<Display Name>`). Effort-suffixed rows are collapsed to
 * their base model ID with `reasoningLevels` populated; models without effort
 * suffixes keep their exact ID and label with `reasoningLevels: []`.
 */
export function parseAntigravityModels(output: string): AiListedModel[] {
  const grouped = new Map<
    string,
    { id: string; label: string; levels: Set<string>; hasEffortVariants: boolean }
  >()

  for (const rawSegment of output.split(/[\r\n]+/u)) {
    const cleaned = rawSegment
      .replace(ANSI_ESCAPE_PATTERN, '')
      .replace(/\u200b|\u200c|\u200d|\ufeff/gu, '')
      .trim()
    if (cleaned.length === 0) continue
    if (/^[\u2800-\u28ff]/u.test(cleaned)) continue
    if (/^fetching available models/iu.test(cleaned)) continue

    const match = MODEL_ROW_PATTERN.exec(cleaned)
    if (!match) continue
    const rawId = match[1].trim()
    const rawLabel = match[2].trim()
    if (rawId.length === 0 || rawLabel.length === 0) continue

    const effortMatch = EFFORT_SUFFIX_PATTERN.exec(rawId)
    if (effortMatch) {
      const baseId = effortMatch[1]
      const effort = effortMatch[2].toLowerCase()
      const existing = grouped.get(baseId)
      if (existing) {
        existing.levels.add(effort)
        existing.hasEffortVariants = true
      } else {
        grouped.set(baseId, {
          id: baseId,
          label: cleanAntigravityModelLabel(rawLabel) || baseId,
          levels: new Set([effort]),
          hasEffortVariants: true,
        })
      }
      continue
    }

    const existing = grouped.get(rawId)
    if (!existing) {
      grouped.set(rawId, {
        id: rawId,
        label: rawLabel,
        levels: new Set(),
        hasEffortVariants: false,
      })
    }
  }

  const rows: AiListedModel[] = Array.from(grouped.values(), (entry) => ({
    id: entry.id,
    label: entry.label,
    reasoningLevels: entry.hasEffortVariants
      ? ANTIGRAVITY_EFFORT_BUDGETS.filter((budget) => entry.levels.has(budget))
      : [],
  }))
  if (rows.length === 0) throw new Error('agy models: no models')
  return newestPerLine(rows, (model) => model.id)
}

/**
 * `agy -p=PROMPT --output-format stream-json [--resume=ID] [...args]`
 * (verified on agy v1.5.29). `-p` takes the prompt as its value; joining
 * values with `=` keeps Go's flag parser from reading a prompt or id such as
 * `-h` or `--mode` as a flag of its own.
 */
const antigravityHeadless: StreamJsonCommand = {
  args: ({ prompt, extraArgs, resumeSessionId }) => [
    `-p=${prompt}`,
    '--output-format',
    'stream-json',
    ...(resumeSessionId ? [`--resume=${resumeSessionId}`] : []),
    ...extraArgs,
  ],
  parseLine: parseAntigravityLine,
  createParser: createAntigravityStreamParser,
}

export const antigravityAgent: AiAgentDefinition = {
  id: 'antigravity',
  label: { key: 'addTask.aiAgentAntigravity', fallback: 'Antigravity' },
  command: 'agy',
  logo: antigravityLogo,
  homeBinDirs: ['.gemini/bin'],
  interactivePromptArgs: (prompt) => [`-i=${prompt}`],
  settingsNote: {
    key: 'settings.aiTask.antigravityNote',
    fallback: 'use multiple models',
  },
  defaultModelDecidedBy: {
    key: 'addTask.aiModelDefaultByAntigravity',
    fallback: 'Antigravity decides',
  },
  pathSetting: {
    key: 'aiTaskAntigravityPath',
    name: {
      key: 'settings.aiTask.antigravityPathName',
      fallback: 'Antigravity CLI path (advanced fallback)',
    },
    desc: {
      key: 'settings.aiTask.antigravityPathDesc',
      fallback:
        'Normally leave this empty: macOS, Linux, and Windows are auto-detected. Set a custom path only when detection fails. On Windows, do not select a command shim.',
    },
  },
  windows: {
    nativeExecutables: (dirs) => [
      windowsJoin(dirs.userProfile, '.local', 'bin', 'agy.exe'),
      windowsJoin(dirs.userProfile, '.gemini', 'bin', 'agy.exe'),
      // Where https://antigravity.google/cli/install.ps1 puts it.
      windowsJoin(dirs.localAppData, 'agy', 'bin', 'agy.exe'),
      windowsJoin(dirs.localAppData, 'Programs', 'Antigravity', 'agy.exe'),
      windowsJoin(dirs.localAppData, 'Antigravity', 'agy.exe'),
      windowsJoin(dirs.programFiles, 'Antigravity', 'agy.exe'),
      windowsJoin(dirs.programFilesX86, 'Antigravity', 'agy.exe'),
      windowsJoin(dirs.userProfile, 'scoop', 'shims', 'agy.exe'),
    ],
    packageEntrypoints: () => [],
  },
  createDispatcher: (gateway, graceTimer) => new StreamJsonDispatcher(gateway, antigravityHeadless, graceTimer),
  sessions: antigravitySessions,
  execModes: {
    manual: [],
    auto: ['--mode', 'auto'],
    'skip-permissions': ['--dangerously-skip-permissions'],
  },
  // Built-in fallback when `agy models` cannot be queried.
  models: [
    { id: 'gemini-4-neon', label: 'Gemini 4 Neon' },
    { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon' },
    { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen' },
  ],
  modelList: { args: ['models'], parse: parseAntigravityModels },
  async defaultModel(source) {
    if (!source.home) return null
    const text = await source.readText(
      source.join(source.home, '.gemini', 'antigravity-cli', 'settings.json'),
    )
    try {
      const settings: unknown = text ? JSON.parse(text) : null
      const model =
        typeof settings === 'object' && settings !== null
          ? (settings as Record<string, unknown>)['model']
          : null
      return typeof model === 'string' && model.trim() ? model.trim() : null
    } catch {
      return null
    }
  },
  reasoning: {
    budgets: ANTIGRAVITY_EFFORT_BUDGETS,
    modesFor: (modelId, _isUnlisted, levels) => {
      if (levels) {
        return levels.some((level) =>
          ANTIGRAVITY_EFFORT_BUDGETS.some((budget) => budget === level),
        )
          ? ['automatic', 'specified']
          : ['automatic']
      }
      if (modelId.toLowerCase().includes('orchestrator')) return ['automatic']
      return ['automatic', 'specified']
    },
    effortArgs: (value) => ['--effort', value],
    effortAt: (args, index) => {
      const token = args[index]
      if (token.startsWith(EFFORT_PREFIX)) {
        return { length: 1, value: token.slice(EFFORT_PREFIX.length) }
      }
      if (token === '--effort') {
        const next = args[index + 1]
        if (next === undefined) return null
        return { length: 2, value: next }
      }
      return null
    },
  },
}
