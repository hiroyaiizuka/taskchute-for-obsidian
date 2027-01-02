import { TFile, type Vault } from 'obsidian'
import { isRecord } from '@/features/ai-task/sessions/jsonLines'

interface ConfirmedRun {
  runId: string
  taskId: string
}

function validText(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '' && Array.from(value).length <= 2000
}

function summaryOf(data: unknown, runId: string, taskId: string): string | null {
  if (!isRecord(data) || data.schemaVersion !== 1 || data.runId !== runId || data.taskId !== taskId) return null
  const { outcome, summary, artifacts = [], reportedAt } = data
  if (outcome !== 'succeeded' && outcome !== 'failed') return null
  if (!validText(summary) || !Array.isArray(artifacts) || artifacts.length > 50 || !artifacts.every(validText)) return null
  if (typeof reportedAt !== 'string' || reportedAt.length !== 24 || new Date(reportedAt).toJSON() !== reportedAt) return null
  return summary.trim().replace(/\s+/gu, ' ')
}

/** Supply the run and task verified for this thread. A task path alone cannot identify either. */
export async function readThreadReport(
  vault: Pick<Vault, 'getAbstractFileByPath' | 'readBinary'>,
  logsFolder: () => string,
  { runId, taskId }: ConfirmedRun,
): Promise<string | null> {
  if (typeof runId !== 'string' || runId.length > 128 || !/^ai-run-[a-z0-9_-]+$/u.test(runId)) return null
  if (typeof taskId !== 'string' || !taskId || taskId.trim() !== taskId) return null
  try {
    const folder = logsFolder()
    if (/[\\:]/u.test(folder) || folder.split('/').some((part) => !part.trim() || part === '.' || part === '..')) return null
    const path = `${folder}/${runId}.report.json`
    const file = vault.getAbstractFileByPath(path)
    if (!(file instanceof TFile) || file.path !== path) return null
    const bytes = await vault.readBinary(file)
    if (file.path !== path) return null
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    return summaryOf(JSON.parse(text), runId, taskId)
  } catch {
    return null
  }
}
