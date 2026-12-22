import type { TaskChutePluginLike } from '@/types'
import { isAiTaskLicensed, isAiTaskSettingEnabled } from '../availability'
import type { SharedChat } from './SharedChatStore'

/** The chats of the vault's projects, last talked in first; none while AI is off or without a license. */
export function chatsToShow(plugin: Pick<TaskChutePluginLike, 'settings' | 'licenseManager' | 'sharedChats'>): SharedChat[] {
  return isAiTaskSettingEnabled(plugin) && isAiTaskLicensed(plugin) ? (plugin.sharedChats?.list() ?? []) : []
}
