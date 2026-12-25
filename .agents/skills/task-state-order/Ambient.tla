---------------------------- MODULE Ambient ----------------------------
CONSTANT Mode
VARIABLES pc, marked, active, launches, tomorrow
vars == <<pc,marked,active,launches,tomorrow>>
Init == pc = "due" /\ marked = FALSE /\ active = FALSE /\ launches = 0 /\ tomorrow = FALSE
Failure ==
  /\ pc = "due" /\ pc' = "backoff" /\ UNCHANGED <<marked,active,launches,tomorrow>>
Accept ==
  /\ pc \in {"due","backoff"} /\ pc' = "accepted" /\ launches' = 1 /\ active' = TRUE
  /\ UNCHANGED <<marked,tomorrow>>
Record ==
  /\ pc = "accepted" /\ pc' = "recorded" /\ marked' = (Mode # "broken")
  /\ UNCHANGED <<active,launches,tomorrow>>
Reload ==
  /\ (pc = "recorded" \/ (Mode = "normal" /\ pc = "accepted"))
  /\ pc' = "reloaded" /\ active' \in {TRUE,FALSE} /\ UNCHANGED <<marked,launches,tomorrow>>
Recheck ==
  /\ pc = "reloaded" /\ pc' = "checked"
  /\ launches' = IF marked \/ active THEN launches ELSE 2
  /\ marked' = TRUE /\ UNCHANGED <<active,tomorrow>>
NextDay ==
  /\ pc = "checked" /\ pc' = "done" /\ tomorrow' = TRUE
  /\ UNCHANGED <<marked,active,launches>>
Next == Failure \/ Accept \/ Record \/ Reload \/ Recheck \/ NextDay \/ (pc = "done" /\ UNCHANGED vars)
Safe == pc # "done" \/ (launches = 1 /\ tomorrow)
========================================================================
