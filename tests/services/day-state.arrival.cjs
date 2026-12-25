/* global test -- Jest supplies this outside the default test glob. */
const { checkImport } = require('./day-state.imports.cjs')
const { notifyDuringRename } = require('./day-state.notify.cjs')

test.each(['renamePrior', 'renameArrival'])('%s', name => checkImport(name, undefined, notifyDuringRename))
