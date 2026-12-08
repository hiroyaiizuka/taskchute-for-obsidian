import { joinVaultPath } from '@/utils/vaultPath'

describe('joinVaultPath', () => {
  test.each([
    ['/Users/me/Vault', 'Goals/講座.md', '/Users/me/Vault/Goals/講座.md'],
    ['/Users/me/Vault/', 'Goals/講座.md', '/Users/me/Vault/Goals/講座.md'],
    ['C:\\Users\\me\\Vault', 'Goals/講座.md', 'C:\\Users\\me\\Vault\\Goals\\講座.md'],
    ['C:\\Users\\me\\Vault\\', 'a.md', 'C:\\Users\\me\\Vault\\a.md'],
    ['C:/Users/me/Vault', 'Goals/a.md', 'C:/Users/me/Vault/Goals/a.md'],
  ])('%s + %s → %s', (base, relative, expected) => {
    expect(joinVaultPath(base, relative)).toBe(expected)
  })
})
