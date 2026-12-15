import { AiTaskManager, AiTaskManagerDisposedError } from './AiTaskManager'
import { AI_TASK_MANAGER_API_VERSION } from './AiTaskManagerApi'
import { BROKER_PROTOCOL_VERSION } from './BrokerProof'

// In 3.0.9-beta.18 through 3.2.0-beta.8 the v2 manager has the same
// instance state as v3. These are its entry points that call throwIfDisposed,
// including the ones that check it again after awaiting note or binary I/O.
const entryPoints = [
  'startRun', 'prepareRun', 'startPreparedRun', 'reserveTaskStart',
  'startShellSession', 'startAgentSession', 'resumeAgentSession', 'followUp',
  'rebindRuntimeDependencies',
] as const
const v2Methods = [...entryPoints, 'throwIfDisposed', 'retryHeadlessLaunch', 'dispatchHeadlessAttempt']

// Review this transition again if the current contract or manager state changes.
const targetVersion: number = 3

function rejectOldStart(): never {
  throw new AiTaskManagerDisposedError()
}

/**
 * Preserve a live v2 manager's identity, handles and callbacks. Its unload
 * hook disposes it if the slot points at a different object. Rebinding deps
 * alone leaves the old bundle's host reader and agent definitions in use.
 *
 * Only the released v2 -> v3 transition is supported. An unrecognised or
 * unpatchable instance follows normal retirement, never v2 adoption.
 */
export function prepareLiveV2Manager(
  manager: AiTaskManager,
  phase: 'startup' | 'acquire',
): boolean {
  try {
    const state = manager as unknown as Record<string, unknown>
    if (
      state.runtimeApiVersion !== 2 ||
      manager.terminalBrokerProtocol !== BROKER_PROTOCOL_VERSION ||
      AI_TASK_MANAGER_API_VERSION !== targetVersion ||
      typeof state.runSequence !== 'number' ||
      state.disposed !== false ||
      !Object.isExtensible(manager) ||
      !Object.getOwnPropertyDescriptor(manager, 'runtimeApiVersion')?.writable ||
      !v2Methods.every((key) => typeof state[key] === 'function' &&
        Object.getOwnPropertyDescriptor(manager, key)?.configurable !== false)
    ) return false
    // Even a completed run can still own a running TaskChute timer. Storage
    // can omit that record through quota failure or bounded history eviction.
    if (manager.getRuns().length === 0) return false

    // New calls use this bundle's methods against the same mutable state.
    // Old async continuations retain the original receiver. Neither bundle's
    // prototype is modified.
    const current = phase === 'startup' ? undefined : new Proxy(manager, {
      get(target, key, receiver): unknown {
        const proto = AiTaskManager.prototype
        const source = Object.prototype.hasOwnProperty.call(proto, key) ? proto : target
        return Reflect.get(source, key, receiver)
      },
    })
    // Fence old starts before the first await in plugin startup. Leave the
    // release timer armed and reject retries until licensed acquisition.
    const retry = AiTaskManager.bindV2HeadlessRetries(manager, current)
    const methods: PropertyDescriptorMap = {
      throwIfDisposed: { configurable: true, value: rejectOldStart },
      retryHeadlessLaunch: { configurable: true, value: retry.retryHeadlessLaunch },
      dispatchHeadlessAttempt: { configurable: true, value: retry.dispatchHeadlessAttempt },
    }
    if (current) {
      for (const key of entryPoints) {
        methods[key] = {
          configurable: true, writable: true, value: AiTaskManager.prototype[key].bind(current),
        }
      }
      methods.runtimeApiVersion = { value: targetVersion }
    }
    Object.defineProperties(manager, methods)
    return true
  } catch {
    return false
  }
}
