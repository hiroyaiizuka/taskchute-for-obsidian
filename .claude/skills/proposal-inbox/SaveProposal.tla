---------------------------- MODULE SaveProposal ----------------------------
\* One proposal with a task and a text, saved from the conversation or from the list of leftovers.
\* SKILL.md says which code each step stands for.
EXTENDS Naturals, Sequences
CONSTANTS Quits, Fault
VARIABLES plan, alive, taken, file, revised, task, new, text, edited, seen, wrote, noted, runs, spoiled, matched, older
vars == <<plan, alive, taken, file, revised, task, new, text, edited, seen, wrote, noted, runs, spoiled, matched, older>>

Conversation == <<"make", "note", "ask", "replace", "note", "remove">>
\* The list writes a goal's sections before its tasks, a project's text after its tasks.
List == {<<"ask", "replace", "make", "note", "remove">>, <<"ask", "make", "replace", "note", "remove">>}
Items(version) == {"task", "text"} \cup (IF version = "second" THEN {"new"} ELSE {})
Wanted == Items(taken)

Tasks == {"task", "new"}
Copies(item) == IF item = "task" THEN task ELSE new
\* Only an unrecorded task can be repeated when the AI rewrites the proposal.
Rewrite == older' = [item \in Tasks |-> IF item \in noted THEN older[item] ELSE Copies(item)]
Matches == LET found == {item \in Tasks : /\ Copies(item) = older[item] + 1
                                          /\ (Fault # "rejectNewMatch" \/ older[item] = 0)}
           IN ((IF Fault = "noMatch" THEN {} ELSE found)
               \cup (IF text = "draft" THEN {"text"} ELSE {})) \ noted

Init == /\ plan \in {Conversation} \cup List /\ alive = TRUE /\ taken = "first"
        /\ file = (IF Fault = "removeFirst" THEN "none" ELSE "first") /\ revised = FALSE
        /\ task = 0 /\ new = 0 /\ text = "old" /\ edited = FALSE /\ seen = "nothing"
        /\ wrote = {} /\ noted = {} /\ runs = 1 /\ spoiled = FALSE
        /\ matched = {} /\ older = [item \in Tasks |-> 0]

At(op) == plan # <<>> /\ Head(plan) = op /\ plan' = Tail(plan)
Idle(item) == ~alive \/ item \in (noted \cup matched)

Make == /\ At("make")
        /\ LET made == {item \in Tasks : item \in Wanted /\ ~Idle(item)} IN
           /\ task' = task + (IF "task" \in made THEN 1 ELSE 0)
           /\ new' = new + (IF "new" \in made THEN 1 ELSE 0)
           /\ wrote' = wrote \cup made
        /\ UNCHANGED <<alive, taken, file, revised, text, edited, seen, noted, runs, spoiled, matched, older>>
Approve == /\ At("ask") /\ ~Idle("text") /\ seen' = text
           /\ UNCHANGED <<alive, taken, file, revised, task, new, text, edited, wrote, noted, runs, spoiled, matched, older>>
Close == /\ At("ask") /\ seen' = "nothing"
         /\ UNCHANGED <<alive, taken, file, revised, task, new, text, edited, wrote, noted, runs, spoiled, matched, older>>
Replace == /\ At("replace")
           /\ LET allowed == ~Idle("text") /\ seen # "nothing" /\ (seen = text \/ Fault = "noCheck") IN
              /\ text' = IF allowed THEN "draft" ELSE text
              /\ wrote' = IF allowed THEN wrote \cup {"text"} ELSE wrote
              /\ spoiled' = (spoiled \/ (allowed /\ text = "hand" /\ seen # "hand"))
           /\ UNCHANGED <<alive, taken, file, revised, task, new, edited, seen, noted, runs, matched, older>>
\* Also after the plugin stopped: what it was writing still finishes, and is noted.
Note == /\ At("note") /\ wrote' = {}
        /\ noted' = IF Fault = "noRecord" \/ wrote = {} THEN noted ELSE noted \cup wrote \cup matched
        /\ UNCHANGED <<alive, taken, file, revised, task, new, text, edited, seen, runs, spoiled, matched, older>>
Remove == /\ At("remove")
          /\ file' = IF alive /\ Wanted \subseteq noted /\ (file = taken \/ Fault = "noCompare") THEN "none" ELSE file
          /\ UNCHANGED <<alive, taken, revised, task, new, text, edited, seen, wrote, noted, runs, spoiled, matched, older>>

Stop == /\ alive /\ plan # <<>> /\ alive' = FALSE
        /\ UNCHANGED <<plan, taken, file, revised, task, new, text, edited, seen, wrote, noted, runs, spoiled, matched, older>>
\* Nothing finishes. "any": also while a task just made is not on record.
QuitObsidian == /\ Quits = "any" \/ (Quits = "recorded" /\ wrote \subseteq {"text"})
                /\ alive /\ plan # <<>> /\ alive' = FALSE /\ plan' = <<>> /\ wrote' = {}
                /\ UNCHANGED <<taken, file, revised, task, new, text, edited, seen, noted, runs, spoiled, matched, older>>
EditByHand == /\ ~edited /\ edited' = TRUE /\ text' = "hand"
              /\ UNCHANGED <<plan, alive, taken, file, revised, task, new, seen, wrote, noted, runs, spoiled, matched, older>>
SendRevised == /\ ~revised /\ plan # <<>> /\ revised' = TRUE /\ file' = "second"
               /\ Rewrite
               /\ UNCHANGED <<plan, alive, taken, task, new, text, edited, seen, wrote, noted, runs, spoiled, matched>>
\* The list offers what is left only once the earlier save has ended.
SaveLeftovers == /\ plan = <<>> /\ file # "none" /\ runs < 3 /\ runs' = runs + 1
                 /\ ~(Items(file) \subseteq (noted \cup Matches))
                 /\ plan' \in List /\ alive' = TRUE /\ taken' = file /\ seen' = "nothing"
                 /\ matched' = Matches
                 /\ UNCHANGED <<file, revised, task, new, text, edited, wrote, noted, spoiled, older>>
SendAgain == /\ plan = <<>> /\ runs < 3 /\ runs' = runs + 1
             /\ file' = (IF revised THEN "second" ELSE "first") /\ Rewrite
             /\ plan' = Conversation /\ alive' = TRUE /\ taken' = file' /\ seen' = "nothing"
             /\ matched' = {}
             /\ UNCHANGED <<revised, task, new, text, edited, wrote, noted, spoiled>>
End == plan = <<>> /\ UNCHANGED vars

Next == Make \/ Approve \/ Close \/ Replace \/ Note \/ Remove \/ Stop \/ QuitObsidian
        \/ EditByHand \/ SendRevised \/ SaveLeftovers \/ SendAgain \/ End

\* What is not saved is still in the file, or in the hands of a save that goes on.
Kept == (file = "none" /\ ~(alive /\ plan # <<>>)) => {"task", "text"} \subseteq noted /\ (revised => "new" \in noted)
Once == task <= 1 /\ new <= 1
OnceUnlessSentAgain == \A item \in Tasks : Copies(item) <= older[item] + 1
ByHand == ~spoiled
=============================================================================
