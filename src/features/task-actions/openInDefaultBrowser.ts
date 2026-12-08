/**
 * Opens a URL with the OS (the default browser, or the app registered for
 * zoommtg:, msteams:, …), bypassing Obsidian's Web viewer. Falls back to
 * window.open where there is no Electron (mobile).
 */

// Electron is a runtime external in the Obsidian renderer. The loader is
// injectable so Jest never touches the real module.
declare function require(moduleId: string): unknown

export type ModuleLoader = (moduleId: string) => unknown

interface ShellLike {
  openExternal: (url: string) => Promise<void>
}

function defaultModuleLoader(moduleId: string): unknown {
  return require(moduleId)
}

function resolveShell(loadModule: ModuleLoader): ShellLike | null {
  try {
    const electron = loadModule('electron') as { shell?: unknown } | null
    const shell = electron?.shell as Partial<ShellLike> | undefined
    return typeof shell?.openExternal === 'function' ? (shell as ShellLike) : null
  } catch {
    return null
  }
}

export async function openInDefaultBrowser(
  url: string,
  fallback: (url: string) => void,
  loadModule: ModuleLoader = defaultModuleLoader,
): Promise<void> {
  const shell = resolveShell(loadModule)
  if (!shell) {
    fallback(url)
    return
  }
  await shell.openExternal(url)
}
