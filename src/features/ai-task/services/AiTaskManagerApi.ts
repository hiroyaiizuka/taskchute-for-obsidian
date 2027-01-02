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
 * 4: Runs are chats (getConversation, viewConversation).
 * 5: A chat knows its project (getChatThreads, startAgentSession's project).
 * 6: ask.
 * 7: Chats with a Bot (startAgentSession's bot).
 * 8: probeShell.
 * 9: readPastChat.
 * 10: What waits in a closed chat is kept (chatRecoveries, registerDraftSurface).
 * 11: Project conversations (openCoordinator, sendCoordinator).
 * 12: Project thread actions and confirmed follow-ups after resume.
 * 13: Chat commands, connection checks and permission changes (commandList, whenOpened).
 * 14: A message waits when its chat starts in another permission than the one shown, and a planned one is not given twice.
 * 15: Nothing is handed over in a wider permission than the chosen one, and a chat that is opened again shows its AI's record (readInterrupted).
 */
export const AI_TASK_MANAGER_API_VERSION = 15

/** Whether a retained manager satisfies this bundle's execution contract. */
export function speaksCurrentManagerApi(manager: object): boolean {
  const version = (manager as { runtimeApiVersion?: unknown }).runtimeApiVersion
  return typeof version === 'number' && version >= AI_TASK_MANAGER_API_VERSION
}
