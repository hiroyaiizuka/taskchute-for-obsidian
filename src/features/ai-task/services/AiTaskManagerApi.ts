/**
 * The AiTaskManager runtime API version.
 *
 * A plugin update adopts the live manager the previous bundle built (see
 * acquireRetainedAiTaskManager), with that bundle's methods. Bump this
 * whenever AiTaskManager gains or changes a method other code calls: a
 * retained manager with a lower version is not adopted, and the window
 * reloads once so this bundle's own manager restores its sessions.
 *
 * 1: startAgentSession.
 * 2: requestBrainstormStart.
 */
export const AI_TASK_MANAGER_API_VERSION = 2

/** Whether a manager built by some bundle has every method this bundle calls. */
export function speaksCurrentManagerApi(manager: object): boolean {
  const version = (manager as { runtimeApiVersion?: unknown }).runtimeApiVersion
  return typeof version === 'number' && version >= AI_TASK_MANAGER_API_VERSION
}
