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
  /\ visible' \in (IF Mode = "normal" THEN {TRUE,FALSE} ELSE {FALSE})
  /\ pc' = IF first = "B" THEN "start" ELSE "stop"
  /\ UNCHANGED <<first, disk, log>>
Peers == IF visible THEN {"B"} ELSE {}
StartA ==
  /\ pc = "start" /\ pc' = "stop"
  /\ disk' = (IF Mode = "broken" THEN Peers ELSE disk) \cup {"A"}
  /\ UNCHANGED <<first, visible, log>>
DeleteA ==
  /\ pc = "stop" /\ pc' = "removed"
  /\ disk' = IF Mode = "removedOnly" /\ first = "A" THEN {} ELSE disk \ {"A"}
  /\ UNCHANGED <<first, visible, log>>
LogA ==
  /\ pc = "removed" /\ pc' = "logged" /\ log' = 1
  /\ disk' = IF Mode = "loggedOnly" /\ first = "A" THEN {}
              ELSE IF Mode = "removedOnly" THEN {"B"} ELSE disk
  /\ UNCHANGED <<first, visible>>
Finish ==
  /\ pc = "logged" /\ pc' = "done"
  /\ disk' = IF Mode = "broken" \/ (Mode = "doneOnly" /\ first = "A") THEN Peers
              ELSE IF Mode = "loggedOnly" THEN {"B"} ELSE disk
  /\ UNCHANGED <<first, visible, log>>
Next == StartFirst \/ StartB \/ ReadA \/ StartA \/ DeleteA \/ LogA \/ Finish
        \/ (pc = "done" /\ UNCHANGED vars)
Safe == (pc # "stop" \/ "B" \in disk)
        /\ ((pc # "removed" /\ pc # "logged" /\ pc # "done") \/ disk = {"B"})
        /\ (pc # "done" \/ log = 1)
========================================================================
