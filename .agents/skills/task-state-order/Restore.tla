---------------------------- MODULE Restore ----------------------------
CONSTANT Mode
VARIABLES pc, inbox, copy, append
vars == <<pc,inbox,copy,append>>
Init == pc = "old" /\ inbox = {"old"} /\ copy = {} /\ append = "none"
Capture ==
  /\ pc = "old" /\ pc' = "copied" /\ copy' = inbox
  /\ UNCHANGED <<inbox,append>>
Request ==
  /\ append = "none" /\ (pc = "copied" \/ (Mode = "normal" /\ pc = "removed"))
  /\ append' = "waiting" /\ UNCHANGED <<pc,inbox,copy>>
Append ==
  /\ append = "waiting" /\ pc = (IF Mode = "broken" THEN "copied" ELSE "removed")
  /\ append' = "saved" /\ inbox' = inbox \cup {"new"} /\ UNCHANGED <<pc,copy>>
Trash ==
  /\ pc = "copied"
  /\ (Mode = "normal" \/ append = (IF Mode = "broken" THEN "saved" ELSE "waiting"))
  /\ pc' = "removed" /\ inbox' = {} /\ UNCHANGED <<copy,append>>
Rollback ==
  /\ pc = "removed" /\ append = "saved" /\ pc' = "rollback"
  /\ inbox' = copy \cup inbox /\ UNCHANGED <<copy,append>>
Commit ==
  /\ pc = "removed" /\ append = "saved" /\ pc' = "committed" /\ UNCHANGED <<copy,append,inbox>>
Cleanup ==
  /\ pc = "committed" /\ pc' = "success" /\ copy' = {} /\ UNCHANGED <<append,inbox>>
Finish == pc \in {"rollback","success"} /\ UNCHANGED vars
Next == Capture \/ Request \/ Append \/ Trash \/ Rollback \/ Commit \/ Cleanup \/ Finish
Safe == (pc # "rollback" \/ inbox = {"new","old"}) /\ (pc # "success" \/ inbox = {"new"})
========================================================================
