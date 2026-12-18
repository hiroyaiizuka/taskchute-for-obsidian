import os from 'node:os'

// jest.config.js points HOME at a temp folder. A run that bypasses it would let
// the real-shell suites write the developer's shell history.
export function assertIsolatedHome(): void {
  if (os.homedir() === os.userInfo().homedir) {
    throw new Error(
      'Jest is running with the real home folder. Run it through jest.config.js, ' +
        'which moves HOME to a temp folder, or set HOME and USERPROFILE to a temp ' +
        'folder and unset ZDOTDIR and HISTFILE, e.g. ' +
        'env HOME="$(mktemp -d)" -u ZDOTDIR -u HISTFILE npm run test:unit',
    )
  }
}

assertIsolatedHome()
