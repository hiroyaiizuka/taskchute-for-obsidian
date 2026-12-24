/** What the person answered in the delete dialog, besides yes. */
export interface DeleteChoice {
  /** The linked row the dialog named, and whether it is deleted too. Absent when it did not ask. */
  linked?: { instanceId: string; take: boolean }
}
