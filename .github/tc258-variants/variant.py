# variant.py <dir> <a|b|c|d>: writes down why a copy is drawn again or refused, and takes out one change at a time.
#   a: the version before both changes, b: with both, c: without the write to the disk, d: without the redraw
import sys
root, kind = sys.argv[1:]
view = root + "/src/features/ai-task/ui/chat/ChatView.ts"
manager = root + "/src/features/ai-task/services/AiTaskManager.ts"
store = root + "/src/features/ai-task/services/AiRunSessionStateStore.ts"


def change(path, old, new, count=1):
    text = open(path).read()
    assert text.count(old) == count, (path, old, text.count(old))
    open(path, "w").write(text.replace(old, new))



# e: every step of "Send now", and each reason it can be taken back for.
def trace(view, manager):
    mark = lambda name, more="''": "console.debug('[TC258] %s', %s, Date.now() %% 100000)" % (name, more)
    stack = "String(new Error().stack).split('\\n').slice(2, 7).map((line) => line.trim().slice(0, 70)).join(' < ')"
    text = open(manager).read()
    i = text.index("  private prepareRecovery(runId: string, revision: number")
    j = text.index("  /** ", text.index("const once = async () => {", i))
    body = text[i:j]
    def put(old, new):
        nonlocal body
        assert body.count(old) == 1, (old, body.count(old))
        body = body.replace(old, new)
    put("      return valid\n    }\n    if (!owns()) return\n",
        "      if (!valid) " + mark("owns: no", "used, JSON.stringify({ origin: !!origin, place: recovery.place?.folder === origin?.folder && recovery.place?.cwd === origin?.cwd, id: origin?.id === runId, session: origin?.session === owner.sessionId, base: origin?.folder === this.getVaultBasePath(), runCwd: run.cwd === origin?.cwd, recordCwd: run.record.cwd === origin?.cwd, chatCwd: target['deps'].cwd === origin?.cwd, leaving: this.isLeaving || this.disposed, live: live.length, same: live[0] === run, busy: busy.map((chat) => chat === target), retry: this.deps.sessionState?.canOfferRetry?.(owner, stored), chat: run.chat === target, source: this.sources.get(key) === closedLast, sourceSession: !source || source.chat.sessionId === owner.sessionId, active: !!active, grant: !active || this.draftGrant(active.tab, active.grant) === active.generation, thread: this.deps.chatThreads?.find(owner.host, owner.sessionId) === thread, saved: JSON.stringify(saved) === JSON.stringify(expected), edit: !edit || edit.selected(), moved: !moved || moved.owns() })") + "\n      return valid\n    }\n    if (!owns()) return\n")
    put("const cancel = () => { valid = false;", "const cancel = () => { " + mark("cancelled", "used, " + stack) + "; valid = false;")
    put("      used = true\n      if (viaHistory", "      used = true\n      " + mark("once", "viaHistory") + "\n      if (viaHistory")
    put("!== 'saved') { cancel(); return }\n      expected = reserved", "!== 'saved') { " + mark("not reserved") + "; cancel(); return }\n      " + mark("reserved") + "\n      expected = reserved")
    open(manager, "w").write(text[:i] + body + text[j:])
    text = open(view).read()
    text = text.replace("new Notice(", "new SaidNotice(")
    k = text.index("\nexport class ")
    text = text[:k] + "\nclass SaidNotice extends Notice { constructor(said: string | DocumentFragment, ms?: number) { " + mark("notice", "String(said)") + "; super(said, ms) } }\n" + text[k:]
    i = text.index("  private async resendCopy(")
    j = text.index("\n  }\n", i)
    body = text[i:j]
    parts = "JSON.stringify({ shown: this.chatTab === tab, button: this.chatEl.contains(button), isChat: this.contentEl.hasClass('is-chat'), manager: this.host.manager() === this.manager, port: this.closePort() === port, grant: !this.requiresGrant() || !!this.selectedGrant?.(), tab: this.paneTabs.includes(tab), item: tab.recovery === item, matches: matches(tab.recovery), mine: this.cancelResend === cancel })"
    put("    this.cancelResend = cancel\n    try {\n", "    this.cancelResend = cancel\n    " + mark("press", parts) + "\n    try {\n")
    put("      const unknown = row.evidence === 'unknown'\n", "      " + mark("choice", "!!choice, " + parts) + "\n      const unknown = row.evidence === 'unknown'\n")
    put("      if (!selected()) {\n", "      if (!selected()) {\n        " + mark("not selected", parts) + "\n")
    put("      // Only the manager's new snapshot", "      " + mark("handed", parts) + "\n      // Only the manager's new snapshot")
    put("    } catch {\n", "    } catch (error) {\n      " + mark("threw", "String(error)") + "\n")
    put("      if (this.cancelResend !== cancel) return\n      this.cancelResend = undefined\n", "      " + mark("let go", "this.cancelResend === cancel, used, " + stack) + "\n      if (this.cancelResend !== cancel) return\n      this.cancelResend = undefined\n")
    open(view, "w").write(text[:i] + body + text[j:])


if kind == "e":
    trace(view, manager)
    sys.exit()
if kind == "c":
    change(store, "remote?.getCurrentWebContents?.().session?.flushStorageData?.()", "void remote")
elif kind == "b":
    change(store, "remote?.getCurrentWebContents?.().session?.flushStorageData?.()",
           "const at = performance.now(); remote?.getCurrentWebContents?.().session?.flushStorageData?.(); console.debug('[TC258] disk', Math.round(performance.now() - at))")
if kind == "d":
    change(view, "if (!target && this.currentCopy(item) === undefined) return this.refreshCopy(tab, ...drawn)", "")
say = "console.debug('[TC258] target', JSON.stringify({ found: !!target, current: current(), revision: item.revision, latest: this.currentCopy(item) && 1, saved: this.closePort()?.chatRecovery(runId, sessionId)?.revision, at: Date.now() % 100000 }))\n    "
change(view, "    } catch { /* An unreadable history cannot authorize disclosure. */ }\n    if (!current()) return\n",
       "    } catch { /* An unreadable history cannot authorize disclosure. */ }\n    " + say + "if (!current()) return\n")
signature = "  private refreshCopy(tab: PaneChat): void {\n" if kind == "a" else "  private refreshCopy(tab: PaneChat, selected: boolean | 'list' = false, redraw = true): undefined {\n"
change(view, signature, signature + "    console.debug('[TC258] refresh', String(new Error().stack).split('\\n').slice(2, 5).map((line) => line.trim().slice(0, 60)).join(' < '), tab.recovery?.revision, !!this.cancelResend, Date.now() % 100000)\n")
change(view, "  private async renderCopy(tab: PaneChat, selected: boolean | 'list', redraw: boolean): Promise<void> {\n",
       "  private async renderCopy(tab: PaneChat, selected: boolean | 'list', redraw: boolean): Promise<void> {\n    console.debug('[TC258] draw', tab.recovery?.revision, selected, redraw, Date.now() % 100000)\n")
text = open(manager).read()
i = text.index("  async checkRecoveryTarget(item: Recovery)")
j = text.index("\n  }\n", i)
body = text[i:j]
for old, new in [
    ("(origin.taskId && origin.taskId !== item.owner.taskId)) return", "(origin.taskId && origin.taskId !== item.owner.taskId)) return void console.debug('[TC258] check: place', !!origin, !!thread, !!history, JSON.stringify([item.place, origin && { ...origin, id: origin.id === runId }]))"),
    ("if (!current()) return\n", "if (!current()) return void console.debug('[TC258] check: not current before', why())\n"),
    ("(origin.path !== undefined && origin.path !== found.path)) return", "(origin.path !== undefined && origin.path !== found.path)) return void console.debug('[TC258] check: history', items.length, !!found, JSON.stringify([found?.cwd, origin.cwd, found?.archived, origin.path, found?.path]), current(), why())"),
    ("      const current = () => {", "      const why = () => { const s = this.sources.get(copyKey(item.owner)); const rows = this.currentRows(); return JSON.stringify([this.disposed, this.isLeaving, !!s, s?.thread === thread, rows?.map((r) => [r.owner.runId === runId, r.revision, JSON.stringify(r) === snapshot]), this.original(item.owner), this.readTaskId(this.deps.app.vault.getAbstractFileByPath?.(item.owner.taskPath ?? '') as TFile) === item.owner.taskId]) }\n      const current = () => {"),
    ("    } catch { return }", "    } catch (error) { console.debug('[TC258] check: failed', String(error)); return }"),
]:
    assert body.count(old) == 1, (old, body.count(old))
    body = body.replace(old, new)
open(manager, "w").write(text[:i] + body + text[j:])
