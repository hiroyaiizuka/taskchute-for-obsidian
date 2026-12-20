------------------------------- MODULE Inbox -------------------------------
CONSTANT EarlyRemove
VARIABLES pc, stopped, file, delivered, handled
vars == <<pc, stopped, file, delivered, handled>>

Init == /\ pc = "exists" /\ file = TRUE
        /\ stopped = FALSE /\ delivered = FALSE /\ handled = FALSE

Stop == /\ ~stopped /\ stopped' = TRUE
        /\ UNCHANGED <<pc, file, delivered, handled>>

Exists == /\ pc = "exists" /\ pc' = "read"
          /\ UNCHANGED <<stopped, file, delivered, handled>>

Read == /\ pc = "read"
        /\ pc' = IF stopped THEN "done" ELSE IF EarlyRemove THEN "remove" ELSE "review"
        /\ delivered' = (~stopped /\ ~EarlyRemove)
        /\ UNCHANGED <<stopped, file, handled>>

Remove == /\ pc = "remove"
          /\ file' = FALSE
          /\ delivered' = IF EarlyRemove THEN ~stopped ELSE delivered
          /\ pc' = IF EarlyRemove /\ ~stopped THEN "review" ELSE "done"
          /\ UNCHANGED <<stopped, handled>>

\* Finalization of one queued revision, with no competing file revision.
\* A partial save, interrupt or failure does not authorize consume().
LeavePending == /\ pc = "review" /\ pc' = "done"
                /\ UNCHANGED <<stopped, file, delivered, handled>>

SaveOrCancel == /\ pc = "review" /\ pc' = IF EarlyRemove THEN "done" ELSE "compare"
                /\ handled' = TRUE
                /\ UNCHANGED <<stopped, file, delivered>>

Compare == /\ pc = "compare" /\ pc' = "remove"
           /\ UNCHANGED <<stopped, file, delivered, handled>>

Done == /\ pc = "done" /\ UNCHANGED vars

Next == Stop \/ Exists \/ Read \/ Remove \/ LeavePending \/ SaveOrCancel \/ Compare \/ Done
Transfer == file \/ delivered
RetainPending == pc # "done" \/ ~delivered \/ handled \/ file
=============================================================================
