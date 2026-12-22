---------------------------- MODULE Recovery ----------------------------
CONSTANT Mode
VARIABLES pc, guarded, watching, wrote
vars == <<pc,guarded,watching,wrote>>
Init == pc = "failed" /\ guarded = TRUE /\ watching = FALSE /\ wrote = FALSE
Edit ==
  /\ pc = "failed" /\ pc' = "protected" /\ wrote' = ~guarded /\ UNCHANGED <<guarded,watching>>
Watch ==
  /\ pc \in {"protected","healthy"} /\ ~watching /\ watching' = TRUE
  /\ UNCHANGED <<pc,guarded,wrote>>
Recover ==
  /\ pc = "protected" /\ pc' = "healthy" /\ UNCHANGED <<guarded,watching,wrote>>
Notify ==
  /\ pc = "healthy" /\ watching /\ pc' = "merged" /\ guarded' = (Mode = "broken")
  /\ UNCHANGED <<watching,wrote>>
Retry ==
  /\ watching /\ (pc = "merged" \/ (Mode = "normal" /\ pc = "healthy"))
  /\ pc' = "done" /\ wrote' = ~guarded /\ UNCHANGED <<guarded,watching>>
Next == Edit \/ Watch \/ Recover \/ Notify \/ Retry \/ (pc = "done" /\ UNCHANGED vars)
Safe == wrote = (pc = "done")
========================================================================
