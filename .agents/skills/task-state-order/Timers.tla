---------------------------- MODULE Timers ----------------------------
CONSTANT Mode
VARIABLES pc, first, visible, disk, log
vars == <<pc, first, visible, disk, log>>
Init ==
  /\ pc = "open" /\ first \in {"A","B"}
  /\ visible = FALSE /\ disk = {} /\ log = 0
StartFirst ==
  /\ pc = "open" /\ pc' = "first" /\ disk' = {first}
  /\ UNCHANGED <<first, visible, log>>
StartB ==
  /\ pc = "first" /\ first = "A" /\ pc' = "both"
  /\ disk' = disk \cup {"B"} /\ UNCHANGED <<first, visible, log>>
ReadA ==
  /\ (pc = "both" \/ (pc = "first" /\ first = "B"))
  /\ visible' \in (IF Mode = "normal" THEN {TRUE,FALSE} ELSE {TRUE})
  /\ pc' = IF first = "B" THEN "start" ELSE "stop"
  /\ UNCHANGED <<first, disk, log>>
Peers == IF visible /\ Mode # "broken" THEN {"B"} ELSE {}
StartA ==
  /\ pc = "start" /\ pc' = "stop" /\ disk' = Peers \cup {"A"}
  /\ UNCHANGED <<first, visible, log>>
DeleteA ==
  /\ pc = "stop" /\ pc' = "removed"
  /\ disk' = IF Mode = "removedOnly" /\ first = "A" THEN {} ELSE disk \ {"A"}
  /\ UNCHANGED <<first, visible, log>>
LogA ==
  /\ pc = "removed" /\ pc' = "logged" /\ log' = 1
  /\ disk' = IF Mode = "loggedOnly" /\ first = "A" THEN {}
              ELSE IF Mode = "removedOnly" THEN Peers ELSE disk
  /\ UNCHANGED <<first, visible>>
SaveDay ==
  /\ pc = "logged" /\ pc' = "done" /\ disk' = Peers
  /\ UNCHANGED <<first, visible, log>>
Next == StartFirst \/ StartB \/ ReadA \/ StartA \/ DeleteA \/ LogA \/ SaveDay
        \/ (pc = "done" /\ UNCHANGED vars)
Safe == (pc # "stop" \/ "B" \in disk)
        /\ ((pc # "removed" /\ pc # "logged" /\ pc # "done") \/ disk = {"B"})
        /\ (pc # "done" \/ log = 1)
========================================================================
