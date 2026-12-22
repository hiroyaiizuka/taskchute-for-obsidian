---------------------------- MODULE Restore ----------------------------
CONSTANT Mode
VARIABLES pc, inbox, copy, accepted
vars == <<pc,inbox,copy,accepted>>
Init == pc = "old" /\ inbox = {"old"} /\ copy = {} /\ accepted = FALSE
Capture ==
  /\ pc = "old" /\ pc' = "copied" /\ copy' = inbox
  /\ UNCHANGED <<inbox,accepted>>
Append ==
  /\ ~accepted /\ (pc = "removed" \/ (Mode = "normal" /\ pc = "copied"))
  /\ accepted' = TRUE /\ inbox' = inbox \cup {"new"} /\ UNCHANGED <<pc,copy>>
Trash ==
  /\ pc = "copied" /\ pc' = "removed" /\ inbox' = {} /\ UNCHANGED <<copy,accepted>>
Rollback ==
  /\ pc = "removed" /\ accepted /\ pc' = "rollback"
  /\ inbox' = IF Mode = "broken" THEN copy ELSE copy \cup inbox
  /\ UNCHANGED <<copy,accepted>>
Commit ==
  /\ pc = "removed" /\ accepted /\ pc' = "committed" /\ UNCHANGED <<copy,accepted,inbox>>
Cleanup ==
  /\ pc = "committed" /\ pc' = "success" /\ copy' = {} /\ UNCHANGED <<accepted,inbox>>
Finish == pc \in {"rollback","success"} /\ UNCHANGED vars
Next == Capture \/ Append \/ Trash \/ Rollback \/ Commit \/ Cleanup \/ Finish
Safe == (pc # "rollback" \/ inbox = {"new","old"}) /\ (pc # "success" \/ inbox = {"new"})
========================================================================
