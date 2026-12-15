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
const v2Methods = [
  ...entryPoints, 'throwIfDisposed', 'throwIfReleased', 'startPreparedRunCore',
  'retryHeadlessLaunch', 'dispatchHeadlessAttempt',
]

// Review this transition again if the current contract or manager state changes.
const targetVersion: number = 3
const waiting = new WeakMap<AiTaskManager, ReturnType<typeof guardV2Manager>>()

function rejectOldStart(): never {
  throw new AiTaskManagerDisposedError()
}

function rejectOldAsyncStart(): Promise<never> {
  return Promise.reject(new AiTaskManagerDisposedError())
}

function guardV2Manager(manager: AiTaskManager) {
  // New calls use this bundle's methods against the same mutable state.
  // Old async continuations retain the original receiver. Neither bundle's
  // prototype is modified.
  const current = new Proxy(manager, {
    get(target, key, receiver): unknown {
      const proto = AiTaskManager.prototype
      const source = Object.prototype.hasOwnProperty.call(proto, key) ? proto : target
      return Reflect.get(source, key, receiver)
    },
  })
  const work = AiTaskManager.bindV2HeadlessWork(manager, current)
  const methods: PropertyDescriptorMap = {
    throwIfDisposed: { configurable: true, value: rejectOldStart },
    retryHeadlessLaunch: { configurable: true, value: work.retryHeadlessLaunch },
    dispatchHeadlessAttempt: { configurable: true, value: work.dispatchHeadlessAttempt },
  }
  if (work.hasPendingFollowUp()) {
    // v2 followUp holds its text only on the async stack. It shares an
    // argument-less disposal check with all starts, then calls throwIfReleased
    // with the actual run. Admit only that existing session at the latter.
    // A v2 standalone launch already awaiting its binary has no later method
    // boundary. All three shipped v2 implementations increment runSequence
    // before any new launch, never for a follow-up. Only the v3 receiver
    // may allocate an ID on this instance.
    const descriptor = Object.getOwnPropertyDescriptor(manager, 'runSequence')
    if (!descriptor?.configurable || !descriptor.writable) rejectOldStart()
    let sequence = descriptor.value as number
    let restored = false
    const restoreCounter = () => {
      if (restored || work.hasPendingFollowUp()) return
      restored = true
      Object.defineProperties(manager, {
        throwIfDisposed: { value: rejectOldStart },
        runSequence: { ...descriptor, value: sequence },
        dispatchHeadlessAttempt: { value: work.dispatchHeadlessAttempt },
      })
    }
    methods.runSequence = {
      configurable: true, enumerable: descriptor.enumerable,
      get: () => sequence,
      set(this: AiTaskManager, next: number) {
        if (this !== current) rejectOldStart()
        sequence = next
        // Also retire the guard if a lookup failed without reaching dispatch.
        restoreCounter()
      },
    }
    methods.dispatchHeadlessAttempt.value = (...args: Parameters<typeof work.dispatchHeadlessAttempt>) => {
      try {
        return work.dispatchHeadlessAttempt(...args)
      } finally {
        restoreCounter()
      }
    }
    methods.throwIfDisposed.value = () => {
      if (manager.isDisposed() || !work.hasPendingFollowUp()) rejectOldStart()
    }
    methods.throwIfReleased = { configurable: true, value: work.throwIfReleased }
    methods.startPreparedRunCore = { configurable: true, value: rejectOldStart }
    // Close the public entry points while the old continuations drain.
    for (const key of entryPoints) {
      const sync = key === 'reserveTaskStart' || key === 'startShellSession' || key === 'rebindRuntimeDependencies'
      methods[key] = { configurable: true, value: sync ? rejectOldStart : rejectOldAsyncStart }
    }
  }
  Object.defineProperties(manager, methods)
  return { current, activate: work.activate }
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

    // Startup and acquisition must share the original snapshot and queue.
    let handoff = waiting.get(manager)
    if (!handoff) {
      handoff = guardV2Manager(manager)
      waiting.set(manager, handoff)
    }
    if (phase === 'acquire') {
      const methods: PropertyDescriptorMap = { runtimeApiVersion: { value: targetVersion } }
      for (const key of entryPoints) {
        methods[key] = {
          configurable: true, writable: true, value: AiTaskManager.prototype[key].bind(handoff.current),
        }
      }
      Object.defineProperties(manager, methods)
    }
    return true
  } catch {
    return false
  }
}

/** Only a successfully rebound lease can consume the pending launches. */
export function activateLiveV2Manager(manager: AiTaskManager): void {
  const handoff = waiting.get(manager)
  if (!handoff) return
  waiting.delete(manager)
  handoff.activate()
}
