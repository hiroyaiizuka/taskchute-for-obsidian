---------------------------- MODULE SaveProposal ----------------------------
\* One proposal with a task and a text, saved from the conversation or from the list of leftovers.
\* SKILL.md says which code each step stands for.
EXTENDS Naturals, Sequences
CONSTANTS Quits, Fault
VARIABLES plan, alive, taken, file, revised, task, new, text, edited, seen, wrote, noted, runs, spoiled
vars == <<plan, alive, taken, file, revised, task, new, text, edited, seen, wrote, noted, runs, spoiled>>

Conversation == <<"make", "note", "ask", "replace", "note", "remove">>
\* A goal's text goes before its tasks, a project's after. A run may mix the two, which only adds orders.
List == {<<"ask", "replace", "make", "note", "remove">>, <<"ask", "make", "replace", "note", "remove">>}
Wanted == {"task", "text"} \cup (IF taken = "second" THEN {"new"} ELSE {})

Init == /\ plan \in {Conversation} \cup List /\ alive = TRUE /\ taken = "first"
        /\ file = (IF Fault = "removeFirst" THEN "none" ELSE "first") /\ revised = FALSE
        /\ task = 0 /\ new = 0 /\ text = "old" /\ edited = FALSE /\ seen = "nothing"
        /\ wrote = {} /\ noted = {} /\ runs = 1 /\ spoiled = FALSE

At(op) == plan # <<>> /\ Head(plan) = op /\ plan' = Tail(plan)
\* The plugin stopped, or the item is on record: the step does nothing.
Idle(item) == ~alive \/ item \in noted

Make == /\ At("make")
        /\ LET made == IF alive THEN (Wanted \ noted) \cap {"task", "new"} ELSE {} IN
           /\ task' = task + (IF "task" \in made THEN 1 ELSE 0)
           /\ new' = new + (IF "new" \in made THEN 1 ELSE 0)
           /\ wrote' = wrote \cup made
        /\ UNCHANGED <<alive, taken, file, revised, text, edited, seen, noted, runs, spoiled>>
Approve == /\ At("ask") /\ ~Idle("text") /\ seen' = text
           /\ UNCHANGED <<alive, taken, file, revised, task, new, text, edited, wrote, noted, runs, spoiled>>
Close == /\ At("ask") /\ seen' = "nothing"
         /\ UNCHANGED <<alive, taken, file, revised, task, new, text, edited, wrote, noted, runs, spoiled>>
Replace == /\ At("replace")
           /\ LET allowed == ~Idle("text") /\ seen # "nothing" /\ (seen = text \/ Fault = "noCheck") IN
              /\ text' = IF allowed THEN "draft" ELSE text
              /\ wrote' = IF allowed THEN wrote \cup {"text"} ELSE wrote
              /\ spoiled' = (spoiled \/ (allowed /\ text = "hand" /\ seen # "hand"))
           /\ UNCHANGED <<alive, taken, file, revised, task, new, edited, seen, noted, runs>>
\* Also after the plugin stopped: what it was writing still finishes, and is noted.
Note == /\ At("note") /\ wrote' = {}
        /\ noted' = IF Fault = "noRecord" THEN noted ELSE noted \cup wrote
        /\ UNCHANGED <<alive, taken, file, revised, task, new, text, edited, seen, runs, spoiled>>
Remove == /\ At("remove")
          /\ file' = IF alive /\ Wanted \subseteq noted /\ (file = taken \/ Fault = "noCompare") THEN "none" ELSE file
          /\ UNCHANGED <<alive, taken, revised, task, new, text, edited, seen, wrote, noted, runs, spoiled>>

Stop == /\ alive /\ plan # <<>> /\ alive' = FALSE
        /\ UNCHANGED <<plan, taken, file, revised, task, new, text, edited, seen, wrote, noted, runs, spoiled>>
\* Nothing finishes. "any": also while a task just made is not on record.
QuitObsidian == /\ Quits = "any" \/ (Quits = "recorded" /\ wrote \subseteq {"text"})
                /\ alive /\ plan # <<>> /\ alive' = FALSE /\ plan' = <<>> /\ wrote' = {}
                /\ UNCHANGED <<taken, file, revised, task, new, text, edited, seen, noted, runs, spoiled>>
EditByHand == /\ ~edited /\ edited' = TRUE /\ text' = "hand"
              /\ UNCHANGED <<plan, alive, taken, file, revised, task, new, seen, wrote, noted, runs, spoiled>>
SendRevised == /\ ~revised /\ plan # <<>> /\ revised' = TRUE /\ file' = "second"
               /\ UNCHANGED <<plan, alive, taken, task, new, text, edited, seen, wrote, noted, runs, spoiled>>
\* The list offers what is left only once the earlier save has ended.
SaveLeftovers == /\ plan = <<>> /\ file # "none" /\ runs < 3 /\ runs' = runs + 1
                 /\ plan' \in List /\ alive' = TRUE /\ taken' = file /\ seen' = "nothing"
                 /\ UNCHANGED <<file, revised, task, new, text, edited, wrote, noted, spoiled>>
End == plan = <<>> /\ UNCHANGED vars

Next == Make \/ Approve \/ Close \/ Replace \/ Note \/ Remove \/ Stop \/ QuitObsidian
        \/ EditByHand \/ SendRevised \/ SaveLeftovers \/ End

\* What is not saved is still in the file, or in the hands of a save that goes on.
Kept == (file = "none" /\ ~(alive /\ plan # <<>>)) => {"task", "text"} \subseteq noted /\ (revised => "new" \in noted)
Once == task <= 1 /\ new <= 1
ByHand == ~spoiled
=============================================================================
