interface ReloadableView {
  reloadTasksAndRestore(options?: { runBoundaryCheck?: boolean; queueIfInProgress?: boolean }): Promise<void>
}

/** Where a short-lived TaskChute view comes from (TaskChuteViewController). */
export interface BackgroundViewSource<View, Method> {
  createBackgroundView(requiredMethods: Method[]): Promise<{ view: View; close(): void } | null>
}

/** Reads the notes, the day state and the running timers back in, after any load still on its way. */
export function readBackIn(view: ReloadableView): Promise<void> {
  return view.reloadTasksAndRestore({ runBoundaryCheck: false, queueIfInProgress: true })
}

/**
 * Runs `work` in a short-lived TaskChute view in the background, so it never
 * changes the date of a view the person is looking at.
 */
export async function inBackgroundView<View extends ReloadableView, Method, Result>(
  source: BackgroundViewSource<View, Method>,
  requiredMethods: Method[],
  work: (view: View) => Promise<Result>,
): Promise<Result | 'no-view'> {
  const session = await source.createBackgroundView(requiredMethods)
  if (!session) return 'no-view'
  try {
    // Its first load may still be on its way; acting before it lands would
    // race the restore of the running timers.
    await readBackIn(session.view)
    return await work(session.view)
  } finally {
    session.close()
  }
}
