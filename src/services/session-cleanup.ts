// A login must never overtake a previous account's storage cleanup. Share an
// in-flight cleanup and retry a failed one before reusing the same partition.
export class SessionCleanup {
  private task: Promise<void> | null = null
  private dirty = false
  private readonly remove: () => Promise<void>

  constructor(remove: () => Promise<void>) { this.remove = remove }

  get required(): boolean { return this.dirty }

  clear(): Promise<void> {
    if (this.task) return this.task
    this.dirty = true
    this.task = Promise.resolve().then(this.remove)
      .then(() => { this.dirty = false })
      .finally(() => { this.task = null })
    return this.task
  }
}
