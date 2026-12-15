/**
 * The AiTaskManager runtime API version.
 *
 * A manager adopted by acquireRetainedAiTaskManager keeps its original
 * bundle's methods and host routing even after dependencies are rebound.
 * Bump this when callers need new methods or behavior, including support
 * for a new host. Older managers normally retire with one window reload.
 * LiveV2ManagerHandoff preserves v2 run records in place because a reload
 * loses local processes and can forget the owner of a running task timer.
 *
 * 1: startAgentSession.
 * 2: requestBrainstormStart.
 * 3: Route Antigravity tasks to agy. A v2 manager can treat Antigravity
 *    as an unknown host and fall back to Claude.
 */
export const AI_TASK_MANAGER_API_VERSION = 3

/** Whether a retained manager satisfies this bundle's execution contract. */
export function speaksCurrentManagerApi(manager: object): boolean {
  const version = (manager as { runtimeApiVersion?: unknown }).runtimeApiVersion
  return typeof version === 'number' && version >= AI_TASK_MANAGER_API_VERSION
}
