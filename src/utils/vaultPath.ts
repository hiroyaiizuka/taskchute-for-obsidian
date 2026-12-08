/**
 * `relative` (a vault path, always with /) under the vault folder `base`, in
 * the separators `base` uses: \ for a Windows path written with \ only.
 */
export function joinVaultPath(base: string, relative: string): string {
  const separator = base.includes('\\') && !base.includes('/') ? '\\' : '/'
  return `${base.replace(/[\\/]+$/, '')}${separator}${relative.split('/').join(separator)}`
}
