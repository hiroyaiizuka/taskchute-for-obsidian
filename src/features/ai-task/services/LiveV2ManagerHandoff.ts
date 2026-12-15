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
  ...entryPoints, 'throwIfDisposed', 'throwIfReleased', 'assertCanStart', 'startPreparedRunCore',
  'retryHeadlessLaunch', 'dispatchHeadlessAttempt', 'releaseTaskStartReservation', 'dispose',
]

// Review this transition again if the current contract or manager state changes.
const targetVersion: number = 3

export type ManagerAdoption =
  | { kind: 'reuse'; activate?: () => void }
  | { kind: 'empty-v2' | 'legacy' }

// The runtime slot outlives a bundle loaded before the license is confirmed.
// Keep the guard with that slot, including the original stop handles and queue.
interface HandoffSlot {
  readonly manager: AiTaskManager
  pendingV2ToV3?: ReturnType<typeof guardV2Manager>
}

function rejectOldStart(): never {
  throw new AiTaskManagerDisposedError()
}

function rejectOldAsyncStart(): Promise<never> {
  return Promise.reject(new AiTaskManagerDisposedError())
}

function guardV2Manager(slot: HandoffSlot) {
  const { manager } = slot
  let proto = AiTaskManager.prototype
  // New calls use this bundle's methods against the same mutable state.
  // Old async continuations retain the original receiver. Neither bundle's
  // prototype is modified.
  const current = new Proxy(manager, {
    get(target, key, receiver): unknown {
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
  // A new board can already save human timers before acquisition. Observe
  // the old view's finally from startup, without opening any start path.
  const timers = AiTaskManager.captureV2Timers(manager)
  // Only the old view holds one of these exact reservations. Take the
  // last good board snapshot before rejecting it, even before acquisition.
  function fenceReservedStarts(entries: PropertyDescriptorMap, start: AiTaskManager['startPreparedRun']) {
    if (!timers) return
    const guarded: AiTaskManager['startPreparedRun'] = (prepared, options, reservation) => {
      return timers.rejectReservedStart(reservation, options?.instanceId, prepared.taskPath, rejectOldAsyncStart)
        ?? start(prepared, options, reservation)
    }
    entries.startPreparedRun = { configurable: true, writable: true, value: guarded }
  }
  if (timers) {
    const release = manager.releaseTaskStartReservation.bind(manager)
    const dispose = manager.dispose.bind(manager)
    methods.v2TimerHandoff = { value: timers }
    // The old bundle armed its own deadline before onload. A late startup
    // must not extend the wait past that original disposal.
    methods.dispose = {
      configurable: true, writable: true,
      value: () => {
        timers.stopObserving()
        timers.endStorageSetup()
        dispose()
      },
    }
    methods.releaseTaskStartReservation = {
      configurable: true, writable: true,
      value: (reservation: Parameters<typeof release>[0]) => {
        release(reservation)
        // Disposal can clear the manager's reservations while v2 awaits
        // its read. The original token still identifies its last write.
        timers.release(reservation, manager)
      },
    }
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
    // While throwIfDisposed admits followUp, a suspended v2 startPreparedRun
    // must still stop before it consumes the view's timer lock.
    methods.assertCanStart = { configurable: true, value: rejectOldStart }
    methods.startPreparedRunCore = { configurable: true, value: rejectOldStart }
    // Close the public entry points while the old continuations drain.
    for (const key of entryPoints) {
      const sync = key === 'reserveTaskStart' || key === 'startShellSession' || key === 'rebindRuntimeDependencies'
      methods[key] = { configurable: true, value: sync ? rejectOldStart : rejectOldAsyncStart }
    }
  }
  fenceReservedStarts(methods, rejectOldAsyncStart)
  Object.defineProperties(manager, methods)
  return Object.freeze({
    slot, manager,
    bind: (licensedPrototype: AiTaskManager) => {
      // The acquiring bundle supplies both public and internal methods.
      // Keep the receiver whose identity the pending continuations check.
      proto = licensedPrototype
      const entries: PropertyDescriptorMap = { runtimeApiVersion: { value: targetVersion } }
      for (const key of entryPoints) {
        entries[key] = { configurable: true, writable: true, value: proto[key].bind(current) }
      }
      fenceReservedStarts(entries, proto.startPreparedRun.bind(current))
      Object.defineProperties(manager, entries)
      return work.activate
    },
  })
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
  slot: HandoffSlot,
  phase: 'startup' | 'acquire',
): ManagerAdoption {
  const { manager } = slot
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
    ) return { kind: 'legacy' }
    // Native size getters check the internal slots even for a popout's
    // Map and Set. A lookalike throws and takes the legacy path below.
    const runs = manager.getRuns()
    if (
      runs.length !== Reflect.get(Map.prototype, 'size', state.runs) ||
      typeof Reflect.get(Set.prototype, 'size', state.pendingStarts) !== 'number'
    ) return { kind: 'legacy' }

    let handoff = slot.pendingV2ToV3
    // A shipped v2 has this method on its prototype. An own method without
    // the matching slot means someone already installed a different guard.
    if (handoff === undefined) {
      if (Object.prototype.hasOwnProperty.call(manager, 'dispatchHeadlessAttempt')) return { kind: 'legacy' }
    } else if (
      handoff.slot !== slot || handoff.manager !== manager ||
      !Object.isFrozen(handoff) || typeof handoff.bind !== 'function'
    ) return { kind: 'legacy' }
    // Even a completed run can still own a running TaskChute timer. Storage
    // can omit that record through quota failure or bounded history eviction.
    // A view can still be saving or rolling back a timer before dispatch,
    // or repairing one after the last run was closed. Keep the manager that
    // owns these locks until the view releases them. A pending binary lookup
    // alone has no timer reservation and is fenced below.
    if (
      runs.length === 0 &&
      Reflect.get(Map.prototype, 'size', state.preparedStartReservations) === 0 &&
      Reflect.get(Set.prototype, 'size', state.orphanedTaskPathReconciliationClaims) === 0 &&
      Reflect.get(Set.prototype, 'size', state.interruptedTaskPathReconciliationClaims) === 0
    ) {
      if (phase === 'startup') {
        // Block both new and suspended v2 starts immediately. Its original
        // dispose() still needs to set disposed and shut down the client if
        // the license gate never admits a replacement.
        if (!Object.getOwnPropertyDescriptor(manager, 'disposed')?.writable) return { kind: 'legacy' }
        Object.defineProperty(manager, 'throwIfDisposed', { configurable: true, value: rejectOldStart })
      } else {
        // A closed v2 view may still finish reading the new board. These
        // methods do not check disposed and cannot see the successor's runs.
        const skipRepair = { value: () => Promise.resolve(false) }
        Object.defineProperties(manager, {
          coordinateOrphanedTaskStateReconciliation: skipRepair,
          coordinateInterruptedTaskStateReconciliation: skipRepair,
        })
      }
      return { kind: 'empty-v2' }
    }

    if (!handoff) {
      handoff = guardV2Manager(slot)
      slot.pendingV2ToV3 = handoff
    }
    if (phase === 'startup') return { kind: 'reuse' }
    const activate = handoff.bind(AiTaskManager.prototype)
    delete slot.pendingV2ToV3
    return { kind: 'reuse', activate }
  } catch {
    return { kind: 'legacy' }
  }
}
