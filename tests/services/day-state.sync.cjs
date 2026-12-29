/* global test -- Jest supplies this outside the default test glob. */
const { checkImport } = require('./day-state.imports.cjs')

test.each(['renamePending', 'laterSync'])('%s', checkImport)
