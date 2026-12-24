// Usage: node command.cjs <bundle.cjs> <shell> <transcript>
// The command the plugin starts a new terminal with, as JSON.
const path = require('node:path')
const [bundle, shell, transcriptPath] = process.argv.slice(2)
const { NodeProcessGateway } = require(path.resolve(bundle))
const { command, args } = new NodeProcessGateway().buildPtyCommand({ binaryPath: shell, args: ['-i', '-l'], rows: 24, cols: 100, transcriptPath })
process.stdout.write(JSON.stringify([command, ...args]))
