const fs=require('node:fs')
const path=require('node:path')
const dir=path.join(process.env.HOME,'subject/tests/e2e')
if (process.platform!=='linux'||process.env.CI!=='true') throw Error('temporary Linux runner only')
fs.copyFileSync(path.join(__dirname,'trace.cjs'),path.join(dir,'tc306.cjs'),fs.constants.COPYFILE_EXCL)
function patch(file,from,to) {
  const name=path.join(dir,file)
  const s=fs.readFileSync(name,'utf8')
  if (s.split(from).length!==2) throw Error('fixture has changed')
  fs.writeFileSync(name,s.replace(from,to))
}
patch('fixtures.ts','const session = await launchObsidian','require("./tc306.cjs").begin(testInfo.repeatEachIndex)\n    const session = await launchObsidian')
patch('fixtures.ts','await use(session)','await use(session)\n      require("./tc306.cjs").outcome(session, testInfo.errors.length === 0)')
patch('obsidian/launch.ts','    return {\n      page,\n      vaultDir,','    await require("../tc306.cjs").attach(page)\n    return {\n      page,\n      vaultDir,')
patch('obsidian/launch.ts','return process.platform === "darwin" ? ["--use-mock-keychain"] : []','return ["--use-mock-keychain"]')
patch('obsidian/launch.ts',`  try {
    return await launchOnce(options, opened)
  } catch (error) {
    if (!windowWasClosed(error)) throw error
    return launchOnce(options, opened)
  }`,'  return launchOnce(options, opened)')
