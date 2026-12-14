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
      typeof state.throwIfDisposed !== 'function' ||
      typeof state.dispatchHeadlessAttempt !== 'function' ||
      typeof state.runSequence !== 'number' ||
      state.disposed !== false ||
      !Object.isExtensible(manager) ||
      !Object.getOwnPropertyDescriptor(manager, 'runtimeApiVersion')?.writable ||
      !entryPoints.every((key) => typeof manager[key] === 'function' &&
        Object.getOwnPropertyDescriptor(manager, key)?.configurable !== false)
    ) return false
    if (!manager.getRuns().some(({ status }) =>
      status === 'starting' || status === 'running' || status === 'stopping',
    )) return false

    // Fence the original receiver immediately, before the first await in
    // plugin startup. Leave the release timer armed until licensed adoption.
    // A failed headless spawn can be waiting on a fresh binary lookup.
    // Its retry checks the disposed field directly, skipping throwIfDisposed.
    Object.defineProperties(manager, {
      throwIfDisposed: { configurable: true, value: rejectOldStart },
      dispatchHeadlessAttempt: { configurable: true, value: rejectOldStart },
    })
    if (phase === 'startup') return true

    // New calls use this bundle's methods against the same mutable state.
    // Old async continuations still have the original receiver and hit the
    // fence above. Neither bundle's prototype is modified.
    const current = new Proxy(manager, {
      get(target, key, receiver): unknown {
        const proto = AiTaskManager.prototype
        const source = Object.prototype.hasOwnProperty.call(proto, key) ? proto : target
        return Reflect.get(source, key, receiver)
      },
    })
    const methods: PropertyDescriptorMap = {}
    for (const key of entryPoints) {
      methods[key] = {
        configurable: true, writable: true, value: AiTaskManager.prototype[key].bind(current),
      }
    }
    methods.runtimeApiVersion = { value: targetVersion }
    Object.defineProperties(manager, methods)
    return true
  } catch {
    return false
  }
}
