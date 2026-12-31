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
