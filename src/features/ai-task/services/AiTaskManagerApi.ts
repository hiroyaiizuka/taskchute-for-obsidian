/**
 * The AiTaskManager runtime API version.
 *
 * A manager adopted by acquireRetainedAiTaskManager keeps its original
 * bundle's methods and host routing even after dependencies are rebound.
 * Bump this when callers need new methods or behavior, including support
 * for a new host. Older managers are retired and the window reloads once
 * so this bundle's own manager restores their sessions.
 *
 * 1: startAgentSession.
 * 2: requestBrainstormStart.
 * 3: Route Antigravity tasks to agy. A v2 manager can treat Antigravity
 *    as an unknown host and fall back to Claude.
 * 4: Pass TCO_TASK_ID and TCO_RUN_ID to a task's CLI. A v3 manager starts
 *    it without them.
 */
export const AI_TASK_MANAGER_API_VERSION = 4

/** Whether a retained manager satisfies this bundle's execution contract. */
export function speaksCurrentManagerApi(manager: object): boolean {
  const version = (manager as { runtimeApiVersion?: unknown }).runtimeApiVersion
  return typeof version === 'number' && version >= AI_TASK_MANAGER_API_VERSION
}
