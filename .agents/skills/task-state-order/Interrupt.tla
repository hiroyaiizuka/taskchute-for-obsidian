---------------------------- MODULE Interrupt ----------------------------
CONSTANT Mode
VARIABLES pc, kind, repaired, person, timer
vars == <<pc,kind,repaired,person,timer>>
Init ==
  /\ pc = "live" /\ kind \in (IF Mode = "normal" THEN {"solo","linked","attached","lost"} ELSE {"solo"})
  /\ repaired = FALSE /\ person = TRUE /\ timer = "old"
Reload ==
  /\ pc = "live" /\ pc' = IF kind = "attached" THEN "done" ELSE "interrupted"
  /\ UNCHANGED <<kind,repaired,person,timer>>
Repair ==
  /\ pc = "interrupted" /\ pc' = "repaired" /\ repaired' = TRUE
  /\ timer' = IF kind = "linked" THEN "logged" ELSE "idle"
  /\ UNCHANGED <<kind,person>>
StartAgain ==
  /\ pc = "repaired" /\ pc' = "new" /\ timer' = "new"
  /\ UNCHANGED <<kind,repaired,person>>
Late ==
  /\ pc = "new" /\ pc' = "done"
  /\ timer' = IF Mode = "broken" THEN "idle" ELSE timer
  /\ UNCHANGED <<kind,repaired,person>>
Next == Reload \/ Repair \/ StartAgain \/ Late \/ (pc = "done" /\ UNCHANGED vars)
Safe == person /\ (pc # "done" \/ (IF kind = "attached" THEN ~repaired /\ timer = "old"
                                    ELSE repaired /\ timer = "new"))
========================================================================
