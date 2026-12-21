------------------------------- MODULE Receipts -------------------------------
EXTENDS Naturals
CONSTANT Fault
VARIABLES pc, origin, reader, copies, recorded, later, retry, file, body, decision, edited
vars == <<pc, origin, reader, copies, recorded, later, retry, file, body, decision, edited>>

Init == /\ pc = "start" /\ origin = "none" /\ reader = "first"
        /\ copies = 0 /\ recorded = FALSE /\ later = "pending" /\ retry = FALSE /\ file = TRUE
        /\ body = "original" /\ decision = "open" /\ edited = FALSE

\* One task creation can straddle unload and a scan in the next plugin instance.
Start(source) == /\ pc = "start" /\ pc' = "creating" /\ origin' = source
                 /\ UNCHANGED <<reader, copies, recorded, later, retry, file, body, decision, edited>>
Live == Start("live")
Select == Start("selection")
Create == /\ pc = "creating" /\ pc' = "writing" /\ copies' = copies + 1
          /\ UNCHANGED <<origin, reader, recorded, later, retry, file, body, decision, edited>>
Record == /\ pc = "writing" /\ pc' = "stored" /\ recorded' = TRUE
          /\ UNCHANGED <<origin, reader, copies, later, retry, file, body, decision, edited>>
Reload == /\ reader = "first"
          /\ pc \in {"creating", "writing", "stored", "failed", "saved"}
          /\ reader' = "new" /\ UNCHANGED <<pc, origin, copies, recorded, later, retry, file, body, decision, edited>>
Scan == /\ reader = "new" /\ origin # "none" /\ reader' = "scanned"
        /\ copies' = IF ~recorded /\ Fault = "lostClaim" THEN copies + 1 ELSE copies
        /\ UNCHANGED <<pc, origin, recorded, later, retry, file, body, decision, edited>>

\* A second task can fail before unload. A third task stays unselected.
FailLater == /\ pc = "stored" /\ reader = "first" /\ origin = "selection"
             /\ pc' = "failed" /\ later' = "failed" /\ retry' = (Fault # "missingRetry")
             /\ UNCHANGED <<origin, reader, copies, recorded, file, body, decision, edited>>
FailFormatted == /\ pc = "failed" /\ reader = "scanned"
                 /\ pc' = "failedTwice"
                 /\ UNCHANGED <<reader, origin, copies, recorded, later, retry, file, body, decision, edited>>
RetryLater == /\ pc \in {"failed", "failedTwice"} /\ reader = "scanned" /\ retry
              /\ pc' = "partial" /\ retry' = FALSE
              /\ later' = IF pc = "failedTwice" /\ Fault = "forgetRetry" THEN "failed" ELSE "done"
              /\ UNCHANGED <<reader, origin, copies, recorded, file, body, decision, edited>>
Gap == /\ pc = "stored" /\ reader = "scanned" /\ origin = "selection"
       /\ pc' = "absent" /\ file' = FALSE /\ edited' = TRUE /\ body' = "manual"
       /\ UNCHANGED <<origin, copies, recorded, later, retry, reader, decision>>
ResendFormatted == /\ pc = "absent" /\ pc' = "returned" /\ file' = (Fault # "takeAll")
                   /\ later' = IF Fault = "takeAll" THEN "done" ELSE later
                   /\ body' = IF Fault = "takeAll" THEN "draft" ELSE body
                   /\ UNCHANGED <<origin, reader, copies, recorded, retry, decision, edited>>
ChooseRest == /\ pc \in {"stored", "partial"} /\ reader = "scanned"
              /\ pc' = "complete" /\ later' = "done" /\ file' = FALSE
              /\ UNCHANGED <<origin, reader, copies, recorded, retry, body, decision, edited>>

\* A project replacement has one preview, one decision and at most one manual edit.
Preview == /\ pc = "start" /\ pc' = "preview" /\ UNCHANGED <<reader, origin, copies, recorded, later, retry, file, body, decision, edited>>
Decide(value) == /\ pc = "preview" /\ pc' = "decided" /\ decision' = value
                 /\ UNCHANGED <<reader, origin, copies, recorded, later, retry, file, body, edited>>
Approve == Decide("yes")
Refuse == Decide("no")
Interrupt == Decide("closed")
Edit == /\ ~edited /\ pc \in {"preview", "decided", "saved", "replayed"}
        /\ edited' = TRUE /\ body' = "manual" /\ UNCHANGED <<pc, reader, origin, copies, recorded, later, retry, file, decision>>
Apply == /\ pc = "decided"
         /\ LET allowed == (decision = "yes" /\ ~edited) \/ Fault = "bypass" IN
            /\ recorded' = allowed
            /\ body' = IF allowed THEN "draft" ELSE body
            /\ file' = ~(allowed \/ decision = "no")
         /\ pc' = "saved" /\ UNCHANGED <<reader, origin, copies, later, retry, decision, edited>>
Replay == /\ pc = "saved" /\ recorded /\ reader = "new"
          /\ pc' = "replayed" /\ body' = IF Fault = "repeat" THEN "draft" ELSE body
          /\ UNCHANGED <<reader, origin, copies, recorded, later, retry, file, decision, edited>>
Changed == /\ pc = "replayed" /\ pc' = "changed" /\ file' = TRUE /\ decision' = "open"
           /\ UNCHANGED <<reader, origin, copies, recorded, later, retry, body, edited>>
ApproveNew == /\ pc = "changed" /\ pc' = "approvedNew" /\ decision' = "new"
              /\ UNCHANGED <<reader, origin, copies, recorded, later, retry, body, edited, file>>
SaveNew == /\ pc = "approvedNew" /\ pc' = "revised"
           /\ body' = IF Fault = "noWrite" THEN body ELSE "revised"
           /\ file' = FALSE /\ UNCHANGED <<reader, origin, copies, recorded, later, retry, decision, edited>>
Done == /\ (pc \in {"complete", "revised", "returned"} \/ (pc = "saved" /\ ~recorded))
        /\ UNCHANGED vars

Next == Live \/ Select \/ Create \/ Record \/ Reload \/ Scan \/ FailLater \/ FailFormatted
        \/ RetryLater \/ Gap \/ ResendFormatted \/ ChooseRest \/ Preview \/ Approve \/ Refuse
        \/ Interrupt \/ Edit \/ Apply \/ Replay \/ Changed \/ ApproveNew \/ SaveNew \/ Done
Once == copies <= 1 /\ (origin # "none" /\ recorded => copies = 1)
Pending == /\ (later = "failed" => retry /\ file)
           /\ (pc = "returned" => later = "pending" /\ file)
           /\ (pc = "partial" => file /\ ~retry)
           /\ (pc = "saved" /\ decision # "no" /\ ~recorded => file)
Approval == /\ (edited /\ pc # "revised" => body = "manual")
            /\ (pc = "saved" /\ decision # "yes" => ~recorded /\ body # "draft")
Progress == /\ (pc = "revised" => body = "revised" /\ decision = "new" /\ ~file)
            /\ (pc = "complete" => copies = 1 /\ recorded /\ later = "done" /\ ~file)
            /\ (pc = "saved" /\ decision = "yes" /\ ~edited => recorded /\ body = "draft")
=============================================================================
