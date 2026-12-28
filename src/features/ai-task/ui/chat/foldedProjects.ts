import type { App } from 'obsidian'
import { chatProjectComparator, onProjectOrderChange } from '@/features/project/openProjects'

const STORAGE_KEY = 'taskchute-plus.ai-chat-folded-projects'

/** The projects whose chats are folded away in the list, on this device. */
export class FoldedProjects {
  private readonly folded: Set<string>

  constructor(private readonly app: App) {
    const stored: unknown = app.loadLocalStorage(STORAGE_KEY)
    this.folded = new Set(Array.isArray(stored) ? stored.filter((path) => typeof path === 'string') : [])
  }

  projectComparator(): ((a: string, b: string) => number) | undefined {
    return chatProjectComparator(this.app)
  }

  onOrderChange(listener: () => void): () => void {
    return onProjectOrderChange(this.app, listener)
  }

  has(project: string): boolean {
    return this.folded.has(project)
  }

  toggle(project: string): void {
    if (!this.folded.delete(project)) this.folded.add(project)
    this.app.saveLocalStorage(STORAGE_KEY, [...this.folded])
  }
}
