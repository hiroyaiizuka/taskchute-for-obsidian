---------------------------- MODULE Reconnect ----------------------------
CONSTANT Mode
VARIABLES pc, valid, cli, shell, note
vars == <<pc, valid, cli, shell, note>>
Init ==
  /\ pc = "attached" /\ valid \in {TRUE,FALSE}
  /\ cli = FALSE /\ shell = FALSE /\ note = "empty"
Replay ==
  /\ pc = "attached" /\ pc' = "reading"
  /\ UNCHANGED <<valid,cli,shell,note>>
ReadReturn ==
  /\ pc = "reading" /\ pc' = IF shell THEN "done" ELSE "waiting"
  /\ cli' = (valid /\ ~shell /\ Mode # "broken")
  /\ note' = IF cli' THEN "failed7" ELSE note
  /\ UNCHANGED <<valid,shell>>
ShellExit ==
  /\ (pc = "waiting" \/ (Mode = "normal" /\ pc = "reading")) /\ ~shell
  /\ shell' = TRUE /\ pc' = IF pc = "waiting" THEN "done" ELSE pc
  /\ note' = IF cli THEN note ELSE "success0"
  /\ UNCHANGED <<valid,cli>>
Next == Replay \/ ReadReturn \/ ShellExit \/ (pc = "done" /\ UNCHANGED vars)
Safe == pc # "done" \/ (shell /\ cli = valid /\ note = (IF valid THEN "failed7" ELSE "success0"))
========================================================================
