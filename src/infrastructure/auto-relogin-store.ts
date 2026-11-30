import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { AUTO_RELOGIN_SERVICES, defaultAutoRelogin, type AutoReloginService, type AutoReloginSettings } from '../shared/auto-relogin.ts'

interface StoredSettings extends Partial<AutoReloginSettings> {
  connectAllOnStartup?: boolean
}

export class AutoReloginStore {
  private settings = { ...defaultAutoRelogin }
  private connectAllOnStartup = false
  private writes = Promise.resolve()
  private readonly directory: string
  private readonly file: string

  constructor(directory: string) {
    this.directory = directory
    this.file = join(directory, 'auto-relogin.json')
  }

  async load(): Promise<void> {
    try {
      const stored: StoredSettings | null = JSON.parse(await readFile(this.file, 'utf8'))
      for (const service of AUTO_RELOGIN_SERVICES) this.settings[service] = stored?.[service] === true
      this.connectAllOnStartup = stored?.connectAllOnStartup === true
    } catch {
      // Missing or unreadable settings leave automatic re-login off.
    }
  }

  get(): AutoReloginSettings { return { ...this.settings } }
  enabled(service: AutoReloginService): boolean { return this.settings[service] }
  getConnectAllOnStartup(): boolean { return this.connectAllOnStartup }

  private update<T>(mutate: () => { settings: AutoReloginSettings; connectAllOnStartup: boolean }, read: () => T): Promise<T> {
    const write = this.writes.then(async () => {
      const next = mutate()
      const temporary = join(this.directory, `auto-relogin-${randomUUID()}.tmp`)
      await mkdir(this.directory, { recursive: true })
      try {
        await writeFile(temporary, JSON.stringify({ ...next.settings, connectAllOnStartup: next.connectAllOnStartup }), { flag: 'wx' })
        await rename(temporary, this.file)
      } finally {
        await rm(temporary, { force: true }).catch(() => {})
      }
      this.settings = next.settings
      this.connectAllOnStartup = next.connectAllOnStartup
      return read()
    })
    this.writes = write.then(() => {}, () => {})
    return write
  }

  set(service: AutoReloginService, enabled: boolean): Promise<AutoReloginSettings> {
    return this.update(
      () => ({ settings: { ...this.settings, [service]: enabled }, connectAllOnStartup: this.connectAllOnStartup }),
      () => this.get()
    )
  }

  setConnectAllOnStartup(enabled: boolean): Promise<boolean> {
    return this.update(
      () => ({ settings: { ...this.settings }, connectAllOnStartup: enabled }),
      () => this.getConnectAllOnStartup()
    )
  }
}
