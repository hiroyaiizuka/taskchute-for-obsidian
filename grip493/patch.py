p = "tests/e2e/obsidian/launch.ts"
s = open(p).read()
a = '["--no-sandbox",'
assert s.count(a) == 1
open(p, "w").write(s.replace(a, '["--use-mock-keychain", "--no-sandbox",'))
p = "tests/e2e/specs/today/align-task-rows.spec.ts"
s = open(p).read()
a = "    await row.hover()\n    await grip.hover()\n"
assert s.count(a) == 1
s = s.replace(a, "    await grip.evaluate((el) => { el.setAttribute('data-probe', '1') })\n" + a)
b = '.toHaveCSS("opacity", "1")\n'
assert s.count(b) == 1
s = s.replace(b, b + """    const state = await grip.evaluate((el) => {
      const box = el.getBoundingClientRect()
      const at = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
      return { opacity: getComputedStyle(el).opacity, sameElement: el.hasAttribute('data-probe'), gripHover: el.matches(':hover'),
        rowHover: !!el.closest('.task-item')?.matches(':hover'), at: at ? `${at.tagName}.${at.className}` : null, isGrip: at === el || el.contains(at),
        box: [box.x, box.y, box.width, box.height], focus: document.hasFocus(), hovered: Array.from(document.querySelectorAll(':hover')).slice(-1).map((e) => `${e.tagName}.${e.className}`) }
    })
    if (state.opacity !== "1") console.log("GRIP", where, name, JSON.stringify(state))
""")
open(p, "w").write(s)
