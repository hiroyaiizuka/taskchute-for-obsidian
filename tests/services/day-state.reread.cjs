/* global test -- Jest supplies this outside the default test glob. */
const { checkImport } = require('./day-state.imports.cjs')

test.each(['rereadClean', 'rereadFailure'])('%s', checkImport)
