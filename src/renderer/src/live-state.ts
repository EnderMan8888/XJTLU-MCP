// Subscribe first so no updates are missed during the initial IPC read. Once
// the main process publishes an event, the initial response may be older.
export function watchState<T>(
  subscribe: (accept: (state: T) => void) => () => void,
  read: () => Promise<T>,
  accept: (state: T) => void,
  failed: () => void
): () => void {
  let live = true
  let received = false
  const stop = subscribe(next => {
    if (!live) return
    received = true
    accept(next)
  })
  void read().then(
    next => { if (live && !received) accept(next) },
    () => { if (live && !received) failed() }
  )
  return () => { live = false; stop() }
}
