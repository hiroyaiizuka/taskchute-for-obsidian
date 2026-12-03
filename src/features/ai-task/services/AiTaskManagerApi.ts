/**
 * The AiTaskManager runtime API version.
 *
 * A plugin update adopts the live manager the previous bundle built (see
 * acquireRetainedAiTaskManager) as the same object, so it keeps that bundle's
 * methods. A caller in the new bundle that uses a method added since then
 * finds nothing there: "Brainstorm it with AI" (LEV-433) called
 * startAgentSession on a 3.0.9-beta.8 manager and told the person to turn AI
 * tasks on, though they were on.
 *
 * Bump this whenever AiTaskManager gains or changes a method other code calls.
 * A retained manager with a lower version is not adopted: its sessions are
 * saved and the window reloads once, and this bundle's own manager restores
 * them.
 *
 * 1: startAgentSession (LEV-433).
 */
export const AI_TASK_MANAGER_API_VERSION = 1

/** Whether a manager built by some bundle has every method this bundle calls. */
export function speaksCurrentManagerApi(manager: object): boolean {
  const version = (manager as { runtimeApiVersion?: unknown }).runtimeApiVersion
  return typeof version === 'number' && version >= AI_TASK_MANAGER_API_VERSION
}
