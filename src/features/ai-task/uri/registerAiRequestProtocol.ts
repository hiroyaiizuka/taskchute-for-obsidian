import { Notice } from 'obsidian'
import { t } from '@/i18n'
import type { TaskChutePlugin } from '@/types'
import type { TaskChuteViewController } from '@/app/taskchute/TaskChuteViewController'
import { AI_REQUEST_PROTOCOL_ACTION, type AiRequestParams } from './aiRequestProtocol'
import { AiRequestHandler } from './AiRequestHandler'
import { AiRequestResponseWriter } from './AiRequestResponseWriter'
import { createAiRequestHost } from './aiRequestHost'
import { readRequestId } from './parseAiRequest'

/**
 * Registers obsidian://taskchute (LEV-459). Requests are carried out one at a
 * time, in the order they arrive, once the workspace has been restored: two
 * of them must not drive the same view at once.
 */
export function registerAiRequestProtocol(
  plugin: TaskChutePlugin,
  viewController: TaskChuteViewController,
): void {
  const handler = new AiRequestHandler(createAiRequestHost(plugin, viewController))
  const writer = new AiRequestResponseWriter(plugin)
  const layoutReady = new Promise<void>((resolve) => {
    plugin.app.workspace.onLayoutReady(resolve)
  })
  let unloaded = false
  plugin.register(() => {
    unloaded = true
  })

  const answer = async (params: AiRequestParams): Promise<void> => {
    await layoutReady
    for (const kind of ['task', 'log'] as const) if (!unloaded) await plugin.pathManager.verifyGroupFolderPath?.(kind)
    if (unloaded) return
    const unchosen = plugin.pathManager.peekGroupFolderPath?.('log') === null && plugin.pathManager.getCandidateFolderPaths?.('log')
    if (unchosen && readRequestId(params)) {
      // Stopping an AI or closing its tab needs no log folder. The timers do: which of the two holds them is not known.
      if (params['op'] === 'stop-ai' || params['op'] === 'close-ai-tabs') await handler.handle(params)
      new Notice(t('chooseFolder.message', 'Both {first} and {second} contain files. Choose which folder to use.', { first: unchosen.singularPath, second: unchosen.pluralPath }))
      return // Nothing is carried out after the choice: an AI must not start long after it was asked for.
    }
    const response = await handler.handle(params)
    if (!response) {
      console.warn('[AiRequest] Ignored a request without a valid requestId', params['op'])
      return
    }
    await writer.write(response)
  }

  let queue: Promise<void> = Promise.resolve()
  plugin.registerObsidianProtocolHandler(AI_REQUEST_PROTOCOL_ACTION, (params) => {
    queue = queue
      .then(() => answer(params))
      .catch((error: unknown) => {
        console.error('[AiRequest] Could not answer a request', error)
      })
  })
}
