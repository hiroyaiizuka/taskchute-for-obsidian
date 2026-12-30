import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

interface ErrorRecord {
  atMs: number
  windowRole: 'main' | 'popout'
  docGeneration: number
  phase: string
  cycle: number
  kind: string
  message: string
  stack: string
  topOrigin: string
}

interface JudgeModule {
  redactDiagnosticText: (
    raw: string,
    options?: {
      vaultPaths?: string[]
      homePaths?: string[]
      workPaths?: string[]
      includeProcessPaths?: boolean
      redactLongHex?: boolean
    },
  ) => string
  extractTopOrigin: (
    redactedStack: string,
    redactedLocation?: { url?: string; lineNumber?: number; columnNumber?: number },
  ) => string
  evaluateSettingsWindowRuns: (input: Record<string, unknown>) => {
    ok: boolean
    overallAErrorVerdict: string
    overallACode: string
    fingerprints: Array<{ verdict: string; verdictCode: string; failsJob: boolean }>
    failureReasons: string[]
  }
  renderSettingsWindowMarkdown: (
    input: Record<string, unknown>,
    evaluation: Record<string, unknown>,
  ) => string
  verifyNoUnredactedLeaks: (dirPath: string, forbiddenPaths: string[]) => string[]
}

const judge = require('../../.github/tc554-settings-window-judge.cjs') as JudgeModule

describe('settings-window diagnostic redaction and 5-case verdict rules', () => {
  test('redacts runner paths, vault paths, URL queries, emails and key-like tokens while keeping source file, line and column', () => {
    const raw = [
      'TypeError: Illegal invocation in vault /tmp/runner-home/run-1/vault/TaskChute/Project/Course.md',
      '  at TaskChuteSettingTab.hide (plugin:taskchute-plus:14235:19)',
      '  at e.close (app://obsidian.md/app.js?cache=9988&user=user@example.test:1:234567)',
      '  at /home/runner/work/repo/src/services/PathService.ts:485:11',
      '  at C:\\Users\\runneradmin\\work\\repo\\tests\\e2e\\obsidian\\launch.ts:312:9',
      '  auth: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3OCJ9.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
      '  api_key=sk-1234567890abcdef123456 license=TCP-ABCD-EFGH-1234-5678 enable-plugin-7b613c3362c5ea7aa8d67882390e1d29',
      '  webhook https://hooks.example.test/notify?token=supersecret&mail=team@example.invalid',
    ].join('\n')

    const cleaned = judge.redactDiagnosticText(raw, {
      vaultPaths: ['/tmp/runner-home/run-1/vault'],
      homePaths: ['/tmp/runner-home'],
      includeProcessPaths: false,
    })

    // Sensitive items are gone:
    expect(cleaned).not.toContain('/tmp/runner-home')
    expect(cleaned).not.toContain('/home/runner/work/repo')
    expect(cleaned).not.toContain('C:\\Users\\runneradmin')
    expect(cleaned).not.toContain('cache=9988')
    expect(cleaned).not.toContain('user@example.test')
    expect(cleaned).not.toContain('team@example.invalid')
    expect(cleaned).not.toContain('token=supersecret')
    expect(cleaned).not.toContain('sk-1234567890abcdef')
    expect(cleaned).not.toContain('TCP-ABCD-EFGH')
    expect(cleaned).not.toContain('eyJhbGciOiJIUzI1NiJ9')
    expect(cleaned).not.toContain('7b613c3362c5ea7aa8d67882390e1d29')

    // Filenames, lines and columns remain intact:
    expect(cleaned).toContain('<VAULT>/TaskChute/Project/Course.md')
    expect(cleaned).toContain('plugin:taskchute-plus:14235:19')
    expect(cleaned).toContain('app://obsidian.md/app.js?<REDACTED>:1:234567')
    expect(cleaned).toContain('<PATH>/PathService.ts:485:11')
    expect(cleaned).toContain('<PATH>/launch.ts:312:9')
    expect(judge.extractTopOrigin(cleaned)).toBe('plugin:taskchute-plus:14235:19')
  })

  function makeSyntheticInput(errorsByEdition: {
    baseline?: ErrorRecord[]
    merged?: ErrorRecord[]
    legacy?: ErrorRecord[]
  }) {
    const mkRun = (edition: 'baseline' | 'merged' | 'legacy', errors: ErrorRecord[] = []) => ({
      scenario: 'A',
      edition,
      observerMode: 'with-observer',
      runIndex: 1,
      popoutOpenedAndClosedOk: true,
      flowAssertionsOk: true,
      preCancelStatus: edition === 'baseline' ? '無い' : 'ok',
      postChoiceStatus: edition === 'baseline' ? '無い' : 'ok',
      cycleDeltas: [{ cycle: 1, delta: errors.length }],
      errors,
    })

    return {
      candidateSha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      editions: {
        baseline: {
          expectedTree: '58fe09e08ead45cc93e00812e0dd8c866ac160ac',
          actualTree: '58fe09e08ead45cc93e00812e0dd8c866ac160ac',
          treeMatched: true,
          expectedTests: 5,
          executedTests: 5,
          playwrightOk: true,
        },
        merged: {
          expectedTree: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
          actualTree: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
          treeMatched: true,
          expectedTests: 6,
          executedTests: 6,
          playwrightOk: true,
        },
        legacy: {
          expectedTree: 'e56384ad1df6d8ffceab7fdd2e9a70c26c1979ee',
          actualTree: 'e56384ad1df6d8ffceab7fdd2e9a70c26c1979ee',
          treeMatched: true,
          expectedTests: 4,
          executedTests: 4,
          playwrightOk: true,
        },
      },
      scenarioA: [
        mkRun('baseline', errorsByEdition.baseline),
        mkRun('merged', errorsByEdition.merged),
        mkRun('legacy', errorsByEdition.legacy),
      ],
      scenarioB: [
        {
          scenario: 'B',
          edition: 'baseline',
          ok: true,
          popoutOpenedAndClosedOk: true,
          untouchedPreserved: true,
          saveDataDuringEdit: 2,
          saveDataMinutesSequence: [4, 45],
          openLoadDataMinutes: 45,
          openDiskMinutes: 45,
          saveDataAfterClose: 0,
          closedLoadDataMinutes: 45,
          closedDiskMinutes: 45,
          errors: [],
        },
        {
          scenario: 'B',
          edition: 'merged',
          ok: true,
          popoutOpenedAndClosedOk: true,
          untouchedPreserved: true,
          saveDataDuringEdit: 2,
          saveDataMinutesSequence: [4, 45],
          openLoadDataMinutes: 45,
          openDiskMinutes: 45,
          saveDataAfterClose: 0,
          closedLoadDataMinutes: 45,
          closedDiskMinutes: 45,
          errors: [],
        },
      ],
      scenarioC: [
        {
          scenario: 'C',
          edition: 'merged',
          ok: true,
          noSaveAfterBeforeUnload: true,
          completedInNextDoc: true,
          saveDataInNextDoc: 1,
          errors: [],
        },
      ],
    }
  }

  const sampleErr = (origin = 'app://obsidian.md/app.js:1:234567'): ErrorRecord => ({
    atMs: 812.4,
    windowRole: 'main',
    docGeneration: 1,
    phase: 'while_closing',
    cycle: 1,
    kind: 'console.error',
    message: 'TypeError: Illegal access',
    stack: `TypeError: Illegal access\n    at ${origin}`,
    topOrigin: origin,
  })

  test('verdict 1 (both baseline and merged): pre-existing, passes job and renders in table', () => {
    const input = makeSyntheticInput({
      baseline: [sampleErr('plugin:taskchute-plus:14100:12')],
      merged: [sampleErr('plugin:taskchute-plus:14320:12')],
      legacy: [sampleErr('plugin:taskchute-plus:14280:12')],
    })
    const ev = judge.evaluateSettingsWindowRuns(input)
    expect(ev.ok).toBe(true)
    expect(ev.overallACode).toBe('both_baseline_and_merged')
    const md = judge.renderSettingsWindowMarkdown(input, ev)
    expect(md).toContain('前からある物')
  })

  test('verdict 2 (merged without baseline): #554 candidate, fails job', () => {
    const input = makeSyntheticInput({
      baseline: [],
      merged: [sampleErr()],
      legacy: [sampleErr()],
    })
    const ev = judge.evaluateSettingsWindowRuns(input)
    expect(ev.ok).toBe(false)
    expect(ev.overallACode).toBe('merged_only_candidate')
    expect(ev.failureReasons.join('\n')).toContain('#554')
  })

  test('verdict 3 (baseline only): passes job and renders in table', () => {
    const input = makeSyntheticInput({
      baseline: [sampleErr()],
      merged: [],
      legacy: [],
    })
    const ev = judge.evaluateSettingsWindowRuns(input)
    expect(ev.ok).toBe(true)
    expect(ev.overallACode).toBe('baseline_only')
    const md = judge.renderSettingsWindowMarkdown(input, ev)
    expect(md).toContain('比較元だけに出現')
  })

  test('verdict 4 (legacy only): reports reproduced only on legacy, passes job', () => {
    const input = makeSyntheticInput({
      baseline: [],
      merged: [],
      legacy: [sampleErr(), sampleErr(), sampleErr()],
    })
    const ev = judge.evaluateSettingsWindowRuns(input)
    expect(ev.ok).toBe(true)
    expect(ev.overallACode).toBe('legacy_only')
    const md = judge.renderSettingsWindowMarkdown(input, ev)
    expect(md).toContain('旧製品では再現、今の版では出なかった')
  })

  test('verdict 5 (nowhere): reports not reproduced (never claims fixed) and passes job', () => {
    const input = makeSyntheticInput({
      baseline: [],
      merged: [],
      legacy: [],
    })
    const ev = judge.evaluateSettingsWindowRuns(input)
    expect(ev.ok).toBe(true)
    expect(ev.overallACode).toBe('none')
    const md = judge.renderSettingsWindowMarkdown(input, ev)
    expect(md).toContain('再現せず')
    expect(md).not.toContain('解消')
  })

  test('hard gates fail when Scenario B, Scenario C, popout open/close, tree or count mismatches', () => {
    const treeBad = makeSyntheticInput({})
    treeBad.editions.merged.actualTree = '0000000000000000000000000000000000000000'
    treeBad.editions.merged.treeMatched = false
    expect(judge.evaluateSettingsWindowRuns(treeBad).ok).toBe(false)

    const popoutBad = makeSyntheticInput({})
    popoutBad.scenarioA[2].popoutOpenedAndClosedOk = false // even on legacy, broken popout fails
    expect(judge.evaluateSettingsWindowRuns(popoutBad).ok).toBe(false)

    const bBad = makeSyntheticInput({})
    bBad.scenarioB[1].untouchedPreserved = false
    expect(judge.evaluateSettingsWindowRuns(bBad).ok).toBe(false)

    const cBad = makeSyntheticInput({})
    cBad.scenarioC[0].noSaveAfterBeforeUnload = false
    expect(judge.evaluateSettingsWindowRuns(cBad).ok).toBe(false)
  })

  test('artifact leak scanner flags raw paths, emails or URL queries and passes on redacted output', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tc554-redact-check-'))
    try {
      const cleanFile = path.join(tmp, 'clean.md')
      fs.writeFileSync(
        cleanFile,
        judge.redactDiagnosticText('Error at /tmp/secret-home/app.js?token=abc:1:2 mail sample@example.test', {
          homePaths: ['/tmp/secret-home'],
          includeProcessPaths: false,
        }),
      )
      expect(judge.verifyNoUnredactedLeaks(tmp, ['/tmp/secret-home'])).toEqual([])

      fs.writeFileSync(path.join(tmp, 'dirty.txt'), 'leaked /tmp/secret-home/vault')
      expect(judge.verifyNoUnredactedLeaks(tmp, ['/tmp/secret-home']).length).toBeGreaterThan(0)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
