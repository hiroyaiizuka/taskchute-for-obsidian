--------------------------- MODULE Boundaries ---------------------------
CONSTANT Fault
VARIABLES op, a, b, disk, cache, loaded, input
vars == <<op, a, b, disk, cache, loaded, input>>
Base == {"first", "deleted", "second"}
Remote == Base \cup {"incoming"}
Backup == {"restored", "deleted", "backup"}
Edited == {"edited", "deleted", "backup"}
Renamed(data) == (data \ {"deleted"}) \cup {"newPath"}
Imports == {"merge","later","laterOnly","hidden","replace","reread","pending"}
Revisions == {"edit","delete","append"}
Renames == Revisions \cup {"arrival"}
Latest == CASE op = "edit" -> {"edited"}
            [] op = "delete" -> {"tombstone"}
            [] OTHER -> {"incoming","later"}
Done == a = "done" /\ b = "done"

Init ==
  /\ op \in {"rename", "merge", "hidden", "later", "laterOnly", "replace", "clean", "retry", "reread","pending"} \cup Renames
  /\ a = "start" /\ b = "start"
  /\ disk = CASE op = "hidden" -> Remote \cup {"hiddenOld"}
               [] op \in Renames -> Base \cup {"hiddenOld"}
               [] op \in {"merge","later","laterOnly","replace","reread","pending"} -> Remote
               [] OTHER -> Base
  /\ cache = IF op = "hidden" \/ op \in Renames THEN Base \cup {"hiddenOld"} ELSE Base
  /\ loaded = {} /\ input = {}

\* Both promises have a snapshot. Either continuation can reserve its write first.
CheckRename ==
  /\ op = "rename" /\ b = "start"
  /\ b' = "checked" /\ input' = disk
  /\ UNCHANGED <<op,a,disk,cache,loaded>>

LoadAppend ==
  /\ op = "rename" /\ b = "checked" /\ a = "start"
  /\ a' = "loaded" /\ loaded' = cache
  /\ UNCHANGED <<op,b,disk,cache,input>>

ReserveAppend ==
  /\ op = "rename" /\ a = "loaded"
  /\ a' = "writing"
  /\ loaded' = (IF Fault = "staleMonth" THEN loaded ELSE cache) \cup {"added"}
  /\ UNCHANGED <<op,b,disk,cache,input>>

ReserveRename ==
  /\ op = "rename" /\ b = "checked" /\ a \in {"loaded","writing"}
  /\ IF a = "loaded" THEN b' = "leading" /\ cache' = Renamed(input)
     ELSE IF Fault = "skipRecheck" THEN b' = "behind" /\ cache' = Renamed(input)
     ELSE b' = "waiting" /\ cache' = cache
  /\ UNCHANGED <<op,a,disk,loaded,input>>

CommitAppend ==
  /\ op = "rename" /\ a = "writing" /\ b \in {"done","behind","waiting"}
  /\ a' = "done" /\ disk' = loaded
  /\ UNCHANGED <<op,b,cache,loaded,input>>

ReadAgain ==
  /\ op = "rename" /\ b = "waiting" /\ a = "done"
  /\ b' = "behind" /\ cache' = Renamed(disk) /\ input' = disk
  /\ UNCHANGED <<op,a,disk,loaded>>

CommitRename ==
  /\ op = "rename"
  /\ (b = "leading" /\ a = "writing") \/ (b = "behind" /\ a = "done")
  /\ b' = "done" /\ disk' = cache
  /\ UNCHANGED <<op,a,cache,loaded,input>>

\* Delivery before the rename or after serialization. Both views receive
\* the same notification while the serialized payload is still pending.
PublishRename ==
  /\ op \in Renames /\ a = "start"
  /\ a' = "published" /\ cache' = Renamed(disk \ {"hiddenOld"}) \cup {"hiddenNew"}
  /\ UNCHANGED <<op,b,disk,loaded,input>>

SerializeRename ==
  /\ op \in Renames /\ a = "published"
  /\ a' = "writing" /\ loaded' = cache
  /\ UNCHANGED <<op,b,disk,cache,input>>

Deliver ==
  /\ op = "arrival" /\ a \in {"start","writing"} /\ b = "start"
  /\ b' = "external" /\ disk' = disk \cup {"incoming"}
  /\ UNCHANGED <<op,a,cache,loaded,input>>

\* The self-write check schedules an import but hands it no file contents.
DetectExternal ==
  /\ op = "arrival" /\ a = "writing" /\ b = "external"
  /\ b' = "scheduled"
  /\ UNCHANGED <<op,a,disk,cache,loaded,input>>

StartArrival ==
  /\ op = "arrival" /\ b = "scheduled"
  /\ b' = IF Fault = "waitRename" THEN "waiting" ELSE "captured"
  /\ input' = IF b' = "waiting" THEN {} ELSE disk
  /\ UNCHANGED <<op,a,disk,cache,loaded>>

CommitPeerFirst ==
  /\ op = "arrival" /\ b = "captured" /\ Fault = "unqueued"
  /\ b' = "early" /\ disk' = input /\ input' = {}
  /\ UNCHANGED <<op,a,cache,loaded>>

FlushRename ==
  /\ op = "arrival" /\ a = "writing"
  /\ IF Fault = "unqueued" THEN b = "early" ELSE b \in {"waiting","captured"}
  /\ a' = "done" /\ disk' = loaded
  /\ UNCHANGED <<op,b,cache,loaded,input>>

ApplyArrival ==
  /\ op = "arrival" /\ a = "done" /\ b \in {"waiting","captured","early"}
  /\ b' = "notify"
  /\ input' = IF b = "waiting" THEN disk ELSE input
  /\ disk' = disk \cup (input' \cap (IF Fault = "replayOld" THEN {"incoming","hiddenOld"} ELSE {"incoming"}))
  /\ cache' = disk'
  /\ UNCHANGED <<op,a,loaded>>

\* Each completed capture represents both views reading that revision.
\* A merge may replace the cache object without restoring a different month.
CaptureFirst ==
  /\ op \in Revisions /\ a = "writing" /\ b = "start"
  /\ b' = "original" /\ disk' = disk \cup {"incoming"} /\ input' = {"incoming"}
  /\ UNCHANGED <<op,a,cache,loaded>>

CaptureLatest ==
  /\ op \in Revisions /\ a = "writing" /\ b \in {"start","original"}
  /\ op # "append" \/ b = "original"
  /\ b' = IF b = "start" THEN "single" ELSE "twice"
  /\ disk' = (disk \ {"incoming"}) \cup Latest /\ input' = input \cup Latest
  /\ UNCHANGED <<op,a,cache,loaded>>

WriteRenamed ==
  /\ op \in Revisions /\ a = "writing" /\ b \in {"single","twice"}
  /\ a' = "done" /\ disk' = loaded
  /\ UNCHANGED <<op,b,cache,loaded,input>>

MergeOriginal ==
  /\ op \in Revisions /\ a = "done" /\ b = "twice"
  /\ b' = "changedRef" /\ disk' = disk \cup {"incoming"} /\ cache' = disk'
  /\ input' = input \ {"incoming"}
  /\ UNCHANGED <<op,a,loaded>>

MergeLatest ==
  /\ op \in Revisions /\ a = "done" /\ b \in {"single","changedRef"}
  /\ b' = "notify"
  /\ LET lost == (op = "edit" /\ Fault = "loseEdit") \/ (op = "delete" /\ Fault = "loseDelete")
                 \/ (op = "append" /\ Fault = "loseLater")
         kept == IF op = "append" THEN disk ELSE disk \ {"incoming"}
     IN disk' = IF b = "changedRef" /\ lost THEN disk ELSE kept \cup input
  /\ cache' = disk'
  /\ UNCHANGED <<op,a,loaded,input>>

\* An ordinary save mutates the shared month. A rename installs a new month
\* before writing. A restore replaces it when the write completes.
BeginWrite ==
  /\ a = "start" /\ op \in Imports
  /\ (op \notin {"later","laterOnly","reread","pending"} \/ b = "reading") /\ (op # "hidden" \/ b = "start")
  /\ a' = "writing"
  /\ cache' = CASE op = "hidden" -> Renamed(Remote) \cup {"hiddenNew"}
                 [] op = "replace" -> cache
                 [] OTHER -> cache \cup {"latest"}
  /\ UNCHANGED <<op,b,disk,loaded,input>>

BeginImport ==
  /\ b = "start" /\ op \in Imports
  /\ op # "hidden" \/ a = "writing"
  /\ IF a = "writing" /\ (op = "replace" \/ (op = "hidden" /\ Fault # "trustPath")
                         \/ (op = "merge" /\ Fault = "waitFirst"))
     THEN b' = "waiting" /\ input' = {}
     ELSE b' = (IF a = "start" THEN "reading" ELSE "captured") /\ input' = disk
  /\ loaded' = IF op = "hidden" THEN {"sameRef","renameQueued"} ELSE {"sameRef"}
  /\ UNCHANGED <<op,a,disk,cache>>

WriteFile ==
  /\ a = "writing" /\ b \in {"waiting","reading","captured"}
  /\ op \in Imports
  /\ a' = IF op \in {"later","laterOnly"} THEN "saved" ELSE "done"
  /\ disk' = IF op = "replace" THEN Backup ELSE cache
  /\ cache' = IF op = "replace" THEN Backup ELSE cache
  /\ loaded' = IF op = "replace" THEN {"replaced"} ELSE loaded
  /\ UNCHANGED <<op,b,input>>

NextUpdate ==
  /\ op \in {"later","laterOnly"} /\ a = "saved"
  /\ a' = "done" /\ disk' = (IF op = "later" THEN Remote ELSE Base) \cup {"later"}
  /\ UNCHANGED <<op,b,cache,loaded,input>>

ResolveRead ==
  /\ op \in Imports /\ op \notin {"reread","pending"} /\ a = "done"
  /\ b \in {"waiting","reading","captured"}
  /\ b' = "ready"
  /\ input' = IF loaded = {"replaced"} THEN
                (IF Fault = "revive" /\ b = "reading" THEN input ELSE disk)
              ELSE IF "renameQueued" \in loaded THEN
                (IF Fault = "trustPath" THEN input ELSE disk)
              ELSE IF b = "waiting" \/ (b = "reading" /\ Fault = "discard") THEN disk
              ELSE IF Fault = "trustRead" THEN input
              ELSE IF Fault = "latestOnly" THEN disk
              ELSE IF disk = cache THEN input ELSE input \cup disk
  /\ UNCHANGED <<op,a,disk,cache,loaded>>

\* A single failed reread does not authorize a write. The next notification
\* can use the earlier, valid input once it has read the month successfully.
FailAdditional ==
  /\ op \in {"reread","pending"} /\ a = "done" /\ b = "reading"
  /\ b' = "unreadable"
  /\ input' = IF op = "pending" THEN input \ cache ELSE IF Fault = "forget" THEN {} ELSE input
  /\ disk' = IF op = "reread" /\ Fault = "unsafe" THEN cache \cup input ELSE disk
  /\ UNCHANGED <<op,a,cache,loaded>>

ReadNotification ==
  /\ op = "reread" /\ b = "unreadable"
  /\ b' = "ready" /\ input' = input \cup disk
  /\ UNCHANGED <<op,a,disk,cache,loaded>>

\* The first failed reread retained only the displaced comment. Another
\* handle shares that month, including a pending entry, until a commit.
PeerInput ==
  /\ op = "pending" /\ b = "unreadable"
  /\ a' \in {"peer","append","edit","delete","restore"}
  /\ b' = "notice" /\ loaded' = {a'}
  /\ disk' = CASE a' = "restore" -> Backup
                [] a' = "append" -> Base \cup {"later"}
                [] a' = "edit" -> Base \cup {"edited"}
                [] a' = "delete" -> Base \cup {"tombstone"}
                [] OTHER -> disk
  /\ cache' = IF a' = "restore" THEN Backup ELSE cache
  /\ input' = IF a' = "restore" /\ Fault # "keepOld" THEN {} ELSE input
  /\ UNCHANGED op

ResolvePeer ==
  /\ op = "pending" /\ b \in {"notice","duplicate"}
  /\ LET newer == "edited" \in disk \/ "tombstone" \in disk
         stale == (Fault = "oldEdit" /\ a = "edit") \/ (Fault = "oldDelete" /\ a = "delete")
         current == cache \cup disk
     IN disk' = IF stale THEN (current \ {"edited","tombstone"}) \cup input
                ELSE IF newer \/ (Fault = "private" /\ a = "peer") THEN current
                ELSE current \cup input
  /\ cache' = disk'
  /\ input' = IF Fault = "leak" /\ a = "peer" THEN input ELSE {}
  /\ a' = IF b = "notice" THEN a ELSE "done"
  /\ b' = IF b = "notice" THEN "duplicate" ELSE "done"
  /\ UNCHANGED <<op,loaded>>

WriteImport ==
  /\ op \in Imports /\ b = "ready"
  /\ b' = IF op \in {"later","laterOnly"} THEN "notify" ELSE "done"
  /\ disk' = cache \cup (IF op = "hidden" THEN input \ {"deleted"} ELSE input)
  /\ UNCHANGED <<op,a,cache,loaded,input>>

NotifyAgain ==
  /\ op \in {"later","laterOnly"} \cup Renames /\ b = "notify"
  /\ b' = "done" /\ input' = disk /\ disk' = disk \cup cache
  /\ UNCHANGED <<op,a,cache,loaded>>

\* Store queues earlier, mid, edited. The last two operations both see edited.
QueueThree ==
  /\ op \in {"clean","retry"} /\ a = "start"
  /\ a' = "first" /\ b' = "restore" /\ loaded' = {"earlier","deleted","second"}
  /\ UNCHANGED <<op,disk,cache,input>>

SaveFirst ==
  /\ a = "first" /\ a' = "queued" /\ disk' = loaded
  /\ UNCHANGED <<op,b,cache,loaded,input>>

RestoreMonth ==
  /\ b = "restore" /\ a = "queued"
  /\ b' = "restored" /\ disk' = Backup /\ cache' = Backup
  /\ UNCHANGED <<op,a,loaded,input>>

TryEdit ==
  /\ b = "restored" /\ a = "queued"
  /\ a' = "attempt" /\ cache' = (cache \ {"restored"}) \cup {"edited"}
  /\ UNCHANGED <<op,b,disk,loaded,input>>

SettleEdit ==
  /\ a = "attempt"
  /\ a' = IF op = "retry" THEN "rejected" ELSE "saved"
  /\ disk' = IF op = "retry" THEN disk ELSE cache
  /\ cache' = IF op = "retry" /\ Fault # "dirty" THEN {} ELSE cache
  /\ UNCHANGED <<op,b,loaded,input>>

CompareAgain ==
  /\ b = "restored" /\ a \in {"rejected","saved"}
  /\ loaded' = IF cache = {} THEN disk ELSE cache
  /\ a' = IF "edited" \in loaded' THEN "success" ELSE "retrying"
  /\ UNCHANGED <<op,b,disk,cache,input>>

RetryWrite ==
  /\ a = "retrying" /\ a' = "success"
  /\ disk' = (loaded \ {"restored"}) \cup {"edited"}
  /\ UNCHANGED <<op,b,cache,loaded,input>>

Clear ==
  /\ a = "success" /\ a' = "done" /\ b' = "done" /\ cache' = {}
  /\ UNCHANGED <<op,disk,loaded,input>>

Finish == Done /\ UNCHANGED vars
Next == CheckRename \/ LoadAppend \/ ReserveAppend \/ ReserveRename \/ CommitAppend
        \/ PublishRename \/ SerializeRename \/ Deliver \/ DetectExternal
        \/ StartArrival \/ CommitPeerFirst \/ FlushRename \/ ApplyArrival
        \/ CaptureFirst \/ CaptureLatest \/ WriteRenamed \/ MergeOriginal \/ MergeLatest
        \/ ReadAgain \/ CommitRename \/ BeginWrite \/ BeginImport \/ WriteFile
        \/ NextUpdate \/ ResolveRead \/ FailAdditional \/ ReadNotification
        \/ PeerInput \/ ResolvePeer \/ WriteImport \/ NotifyAgain \/ QueueThree
        \/ SaveFirst \/ RestoreMonth \/ TryEdit \/ SettleEdit \/ CompareAgain
        \/ RetryWrite \/ Clear \/ Finish

Path == ~Done \/ op # "rename" \/ ("newPath" \in disk /\ "deleted" \notin disk)
PreserveAppend == ~Done \/ op # "rename" \/ (Base \ {"deleted"}) \cup {"added"} \subseteq disk
Incoming == ~Done \/ op # "merge" \/ disk = Remote \cup {"latest"}
Visibility == ~Done \/ op # "hidden" \/ disk = Renamed(Remote) \cup {"hiddenNew"}
Arrival == ~Done \/ op # "arrival" \/ Remote \ {"deleted"} \subseteq disk
NewPathOnly == ~Done \/ op # "arrival" \/ disk \ {"incoming"} = Renamed(Base) \cup {"hiddenNew"}
Revision == ~Done \/ op \notin Revisions \/ disk = Renamed(Base) \cup {"hiddenNew"} \cup Latest
Later == ~Done \/ op # "later" \/ disk = Remote \cup {"latest","later"}
WholeMonth == ~Done \/ op # "replace" \/ disk = Backup
BothInputs == ~Done \/ op # "laterOnly" \/ disk = Remote \cup {"latest","later"}
NoEarlyWrite == b # "unreadable" \/ disk = cache
AfterNotification == ~Done \/ op # "reread" \/ disk = Remote \cup {"latest"}
Consumed == op # "pending" \/ b \notin {"duplicate","done"} \/ input = {}
PeerResult ==
  \/ op # "pending" \/ b \notin {"duplicate","done"}
  \/ disk = CASE loaded = {"restore"} -> Backup
               [] loaded = {"append"} -> Remote \cup {"latest","later"}
               [] loaded = {"edit"} -> Base \cup {"latest","edited"}
               [] loaded = {"delete"} -> Base \cup {"latest","tombstone"}
               [] OTHER -> Remote \cup {"latest"}
Saved == ~Done \/ op \notin {"clean","retry"} \/ disk = Edited
========================================================================
