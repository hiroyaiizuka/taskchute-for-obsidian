// Loads an imported .svg file as its text, the way esbuild's "text" loader does.
module.exports = {
  process(sourceText) {
    return { code: `module.exports = ${JSON.stringify(sourceText)};` }
  },
}
