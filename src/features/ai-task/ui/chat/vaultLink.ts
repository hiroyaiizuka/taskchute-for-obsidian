/**
 * The vault path a link of an agent points to: agents link notes by their
 * full path or a file: address, or relative to the vault. Null for web links
 * and for files outside the vault.
 */
export function vaultPathOfLink(href: string, vaultFolder: string | undefined, ignoreCase: boolean): string | null {
  if (!href || href.startsWith('#') || /^(?!file:)[a-z][a-z\d+.-]+:/iu.test(href)) return null
  let path = href
  try {
    path = decodeURIComponent(/^file:/iu.test(href) ? new URL(href).pathname : href)
  } catch {
    // Kept as it is written.
  }
  path = path
    .replace(/^<|>$/gu, '')
    .replace(/\\/gu, '/')
    .replace(/^\/([a-z]:\/)/iu, '$1')
    // A place in the file, as a heading or as `:12` for a line.
    .replace(/#.*$/u, '')
    .replace(/(\.\w+)(?::\d+){1,2}$/u, '$1')
  return vaultPathOf(path, vaultFolder, ignoreCase)
}

/** The vault path of a file on this device; null outside the vault. A relative path is of the vault. */
export function vaultPathOf(file: string, vaultFolder: string | undefined, ignoreCase: boolean): string | null {
  const path = plain(file)
  if (path === null) return null
  if (!path.startsWith('/') && !/^[a-z]:\//iu.test(path)) return path || null
  if (!vaultFolder) return null
  const root = `${plain(vaultFolder)?.replace(/\/$/u, '') ?? ''}/`
  const same = ignoreCase ? path.toLowerCase().startsWith(root.toLowerCase()) : path.startsWith(root)
  return same ? path.slice(root.length) || null : null
}

/** As Obsidian spells its paths: composed letters, no "." or ".."; null when it leads out of where it starts. */
function plain(path: string): string | null {
  const parts: string[] = []
  for (const part of path.normalize('NFC').replace(/\\/gu, '/').split('/')) {
    if (part === '.') continue
    if (part !== '..') parts.push(part)
    else if (parts.length === 0 || (parts.length === 1 && parts[0] === '')) return null
    else parts.pop()
  }
  return parts.join('/')
}
