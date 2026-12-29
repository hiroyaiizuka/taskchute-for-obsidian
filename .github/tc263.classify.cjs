// Do not persist message text, stack frames, selector strings or file names.
const kinds = [
  ["fixture_errors", /console errors \/ uncaught exceptions in Obsidian/i],
  ["illegal_access", /illegal access/i],
  ["target_closed", /target page, context or browser has been closed|target closed/i],
  ["session_closed", /session (?:has been |was )?closed/i],
  ["page_closed", /page (?:has been |was )?closed/i],
  ["context_destroyed", /execution context was destroyed|cannot find context with specified id/i],
  ["frame_detached", /frame (?:was |has been |got )?detached/i],
  ["element_detached", /element is not attached|element was detached/i],
  ["strict_locator", /strict mode violation/i],
  ["protocol", /protocol error/i],
  ["timeout", /timed out|timeout/i],
  ["assertion", /expect\(|assertionerror/i],
  ["crash", /crash/i],
  ["type_error", /typeerror/i],
  ["reference_error", /referenceerror/i],
]
module.exports = function classify(error) {
  const text = error.message ?? error.value ?? ""
  const first = String(text).split(/\r?\n/, 1)[0]
  const stack = String(error.stack ?? "")
  const file = error.location?.file ?? ""
  return {
    kind: kinds.find(([, pattern]) => pattern.test(first))?.[0] ?? "other",
    click: /locator\.click/i.test(first),
    protocol: /protocol error/i.test(first),
    dispatchMouse: /Input\.dispatchMouseEvent/.test(first),
    actionDone: /click action done|click action completed/i.test(text),
    source: file.endsWith("project-comments.spec.ts") ? "spec" :
      file.endsWith("fixtures.ts") ? "fixture" : /plugin:taskchute-plus/.test(stack) ? "plugin_frame" :
      /playwright-core/.test(stack) ? "playwright_frame" : "unknown",
  }
}
