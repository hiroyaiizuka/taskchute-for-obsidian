import { ExecutionLogService } from '@/features/log/services/ExecutionLogService'
import { ExecutionLogService as Before } from '@/features/log/services/Tc266Before'
import { LogReconciler } from '@/features/log/services/LogReconciler'
import { createPluginStub } from './logTestUtils'

test('hold reconciliation until log choice, then reconcile once', async () => {
  const reconcile = jest.spyOn(LogReconciler.prototype, 'reconcilePendingDeltas')
    .mockResolvedValue({processedMonths: 0, processedEntries: 0})
  const warn = jest.spyOn(console, 'warn')
  try {
    const { plugin } = createPluginStub()
    let chosen = false
    Object.assign(plugin.pathManager, {peekGroupFolderPath: () => chosen ? 'LOGS' : null})
    const before = new Before(plugin)
    await before.ensureReconciled()
    expect(reconcile).toHaveBeenCalledTimes(1)
    reconcile.mockClear()

    const service = new ExecutionLogService(plugin)
    await service.ensureReconciled()
    expect(reconcile).toHaveBeenCalledTimes(0)
    chosen = true
    await service.ensureReconciled()
    expect(reconcile).toHaveBeenCalledTimes(1)
    expect(warn).not.toHaveBeenCalled()
  } finally {
    warn.mockRestore()
    reconcile.mockRestore()
  }
})
