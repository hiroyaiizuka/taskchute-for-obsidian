const { Obsidian } = require('@tests/features/ai-task/renamedNoteHarness')
const { flush } = require('@tests/features/ai-task/aiRunTurnsHarness')

let app
afterEach(() => {
  app?.closeViews()
  jest.useRealTimers()
  jest.restoreAllMocks()
})

function fixture(mode) {
  app = new Obsidian(mode)
  const base = app.plugin.pathManager.getLogDataPath()
  const month = app.today.slice(0, 7)
  const read = suffix => JSON.parse(app.vault.files.get(base + '/' + month + suffix).text)
  const entries = () => read('-tasks.json').taskExecutions[app.today] ?? []
  return { app, base, month, read, entries }
}
module.exports = { fixture, flush }
