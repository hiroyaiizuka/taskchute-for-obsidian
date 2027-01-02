import { addIcon } from 'obsidian'

/**
 * The emoji each screen goes by, shared by the ☰ menu and the tab header, so
 * a screen looks the same in both. A tab shows its emoji through an icon of
 * our own (Obsidian takes only icon ids there).
 */
export const VIEW_EMOJI = {
  today: '🏠',
  goals: '🎯',
  issues: '❓',
  tree: '🌳',
  projects: '📁',
  bots: '🧭',
} as const

export type ViewIconKey = keyof typeof VIEW_EMOJI

export function viewIconId(key: ViewIconKey): string {
  return `taskchute-view-${key}`
}

/** Registers the tab icons; call once while the plugin loads. */
export function registerViewIcons(): void {
  for (const key of Object.keys(VIEW_EMOJI) as ViewIconKey[]) {
    // Inline style: Obsidian's icon CSS strokes and unfills every svg, which would hide the glyph.
    addIcon(
      viewIconId(key),
      `<text x="50" y="50" font-size="84" text-anchor="middle" dominant-baseline="central" style="fill: currentColor; stroke: none">${VIEW_EMOJI[key]}</text>`,
    )
  }
}
