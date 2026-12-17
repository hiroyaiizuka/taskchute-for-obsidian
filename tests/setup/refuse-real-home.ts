import os from 'node:os'
import { refuseRealHome } from './real-home'

// Runs before each test file. temporary-home.ts is what should have replaced
// the home folder; this stops the file when it did not (LEV-563).
refuseRealHome(os.homedir())
