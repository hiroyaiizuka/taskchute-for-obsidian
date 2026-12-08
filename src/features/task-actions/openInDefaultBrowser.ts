/**
 * Opens a URL with the OS (LEV-338 feedback ①): the default browser for
 * http(s), the registered app for zoommtg:, msteams:, … — never Obsidian's
 * Web viewer, which takes the links window.open gets while it is on, and
 * so keeps a Zoom link from reaching the Zoom app.
 *
 * Desktop asks Electron's shell. Where there is no Electron (mobile), the
 * plain window.open already goes to the system, so it is the fallback.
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
