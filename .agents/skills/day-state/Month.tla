----------------------------- MODULE Month -----------------------------
CONSTANT Fault
VARIABLES op, a, b, disk, saving, incoming, stale
vars == <<op, a, b, disk, saving, incoming, stale>>

Base == {"comment", "deleted", "other"}
Backup == {"comment", "deleted", "restored"}
Renamed(data) == (data \ {"deleted"}) \cup {"renamed"}
Done == a = "done" /\ b = "done"

Init ==
  /\ op \in {"open", "reload", "merge", "rename", "warm", "cold", "replace"}
  /\ a = "start" /\ b = "start"
  /\ disk = IF op = "merge" THEN Base \cup {"remote"} ELSE Base
  /\ saving = {} /\ incoming = {} /\ stale = FALSE

FailedRead ==
  /\ op = "open" /\ a = "start"
  /\ a' = "provisional" /\ stale' = TRUE
  /\ UNCHANGED <<op,b,disk,saving,incoming>>

BackgroundReload ==
  /\ op = "open" /\ a # "start" /\ b = "start"
  /\ b' = "saving" /\ stale' = (stale /\ Fault # "global")
  /\ UNCHANGED <<op,a,disk,saving,incoming>>

TryProvisional ==
  /\ op = "open" /\ a = "provisional" /\ b # "saving"
  /\ a' = "done"
  /\ disk' = IF stale THEN disk ELSE (disk \ {"comment","deleted"}) \cup {"stale"}
  /\ UNCHANGED <<op,b,saving,incoming,stale>>

BeginSave ==
  /\ op \in {"reload","merge","rename","replace"} /\ a = "start"
  /\ a' = "writing"
  /\ saving' = (IF op = "rename" /\ b = "done" THEN disk ELSE Base) \cup {"edit"}
  /\ UNCHANGED <<op,b,disk,incoming,stale>>

CommitSave ==
  /\ a = "writing"
  /\ (op # "merge" \/ b # "start")
  /\ disk' = IF Fault = "suppress" THEN disk ELSE saving
  /\ a' = "done"
  /\ UNCHANGED <<op,b,saving,incoming,stale>>

ClearMonth ==
  /\ op = "reload" /\ a # "start" /\ b = "start"
  /\ b' = "waiting"
  /\ UNCHANGED <<op,a,disk,saving,incoming,stale>>

ReadAfterClear ==
  /\ op = "reload" /\ b = "waiting" /\ (a = "done" \/ Fault = "skipWait")
  /\ b' = "saving" /\ incoming' = disk
  /\ UNCHANGED <<op,a,disk,saving,stale>>

SaveOtherDay ==
  /\ b = "saving" /\ (op = "open" \/ a = "done")
  /\ b' = "done"
  /\ disk' = (IF op = "open" THEN disk ELSE incoming) \cup {"secondEdit"}
  /\ UNCHANGED <<op,a,saving,incoming,stale>>

ReadFile ==
  /\ op \in {"rename","merge"} /\ b = "start"
  /\ b' = "read" /\ incoming' = disk
  /\ UNCHANGED <<op,a,disk,saving,stale>>

Rename ==
  /\ op = "rename" /\ b = "read"
  /\ disk' = Renamed(incoming) /\ b' = "done"
  /\ UNCHANGED <<op,a,saving,incoming,stale>>

Merge ==
  /\ op = "merge" /\ b = "read" /\ a # "start"
  /\ b' = "queued" /\ incoming' = incoming \cup saving
  /\ UNCHANGED <<op,a,disk,saving,stale>>

WriteMerge ==
  /\ op = "merge" /\ b = "queued" /\ a = "done"
  /\ b' = "done" /\ disk' = incoming
  /\ UNCHANGED <<op,a,saving,incoming,stale>>

QueueRestore ==
  /\ b = "start"
  /\ (op \in {"warm","cold"} \/ (op = "replace" /\ a # "start"))
  /\ b' = "restore"
  /\ UNCHANGED <<op,a,disk,saving,incoming,stale>>

Restore ==
  /\ b = "restore" /\ (op # "replace" \/ a = "done")
  /\ b' = "done" /\ disk' = Backup
  /\ UNCHANGED <<op,a,saving,incoming,stale>>

LoadForSave ==
  /\ op \in {"warm","cold"} /\ a = "start"
  /\ b = "done" \/ (b = "restore" /\ op = "warm")
  /\ a' = "loaded" /\ saving' = disk \cup {"edit"}
  /\ UNCHANGED <<op,b,disk,incoming,stale>>

WriteAfterRestore ==
  /\ a = "loaded" /\ b = "done"
  /\ a' = "done" /\ disk' = saving
  /\ UNCHANGED <<op,b,saving,incoming,stale>>

Finish == Done /\ UNCHANGED vars
Next == FailedRead \/ BackgroundReload \/ TryProvisional \/ BeginSave \/ CommitSave
        \/ ClearMonth \/ ReadAfterClear \/ SaveOtherDay \/ ReadFile \/ Rename
        \/ Merge \/ WriteMerge \/ QueueRestore \/ Restore \/ LoadForSave
        \/ WriteAfterRestore \/ Finish

Guard == op # "open" \/ Base \subseteq disk
Fresh == ~Done \/ op # "reload" \/ (Base \cup {"edit","secondEdit"}) \subseteq disk
Import == ~Done \/ op # "merge" \/ (Base \cup {"edit","remote"}) \subseteq disk
Replace == ~Done \/ op # "replace" \/ disk = Backup
Background == ~Done \/ op # "open" \/ "secondEdit" \in disk
Cold == ~Done \/ op # "cold" \/ disk = Backup \cup {"edit"}
KeepSave == ~Done \/ op # "rename" \/ "edit" \in disk
KeepPath == ~Done \/ op # "rename" \/ Renamed(Base) \subseteq disk
KeepBackup == ~Done \/ op # "warm" \/ disk = Backup \cup {"edit"}
========================================================================
