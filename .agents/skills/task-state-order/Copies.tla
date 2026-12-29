---------------------------- MODULE Copies ----------------------------
CONSTANT Mode
VARIABLES pc, stopped, timers, done, idle
vars == <<pc,stopped,timers,done,idle>>
Init ==
  /\ pc = "both" /\ stopped \in (IF Mode = "normal" THEN {"base","copy"} ELSE {"base"})
  /\ timers = {"base","copy"} /\ done = {} /\ idle = {"third"}
Stop ==
  /\ pc = "both" /\ pc' = "deleted" /\ timers' = timers \ {stopped}
  /\ UNCHANGED <<stopped,done,idle>>
Complete ==
  /\ pc = "deleted" /\ pc' = "logged" /\ done' = {stopped}
  /\ UNCHANGED <<stopped,timers,idle>>
LoadRows ==
  /\ pc = "logged" /\ pc' = "loaded"
  /\ idle' = IF stopped = "base" THEN {"copy","third"} ELSE {"third"}
  /\ UNCHANGED <<stopped,timers,done>>
Match ==
  /\ pc = "loaded" /\ pc' = "done"
  /\ idle' = IF Mode = "broken" \/ stopped = "copy" THEN idle \ {"third"} ELSE idle \ timers
  /\ UNCHANGED <<stopped,timers,done>>
Next == Stop \/ Complete \/ LoadRows \/ Match \/ (pc = "done" /\ UNCHANGED vars)
Safe == pc # "done" \/ (idle = {"third"} /\ done = {stopped} /\ timers = {"base","copy"} \ done)
========================================================================
