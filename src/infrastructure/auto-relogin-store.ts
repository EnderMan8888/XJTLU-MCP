import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Language } from '../shared/i18n/index.ts'
import { AUTO_RELOGIN_SERVICES, defaultAutoRelogin, type AutoReloginService, type AutoReloginSettings } from '../shared/auto-relogin.ts'

interface StoredSettings extends Partial<AutoReloginSettings> {
  connectAllOnStartup?: boolean
  language?: Language
}

export class AutoReloginStore {
  private settings = { ...defaultAutoRelogin }
  private connectAllOnStartup = false
  private language: Language = 'zh-CN'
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
      this.language = stored?.language === 'en' ? 'en' : 'zh-CN'
    } catch {
      // Missing or unreadable settings leave automatic re-login off.
      this.settings = { ...defaultAutoRelogin }
      this.connectAllOnStartup = false
      this.language = 'zh-CN'
    }
  }

  get(): AutoReloginSettings { return { ...this.settings } }
  enabled(service: AutoReloginService): boolean { return this.settings[service] }
  getConnectAllOnStartup(): boolean { return this.connectAllOnStartup }

  getLanguage(): Language { return this.language }
  setLanguage(language: Language): Promise<Language> {
    return this.update(() => ({ language }), () => this.language)
  }

  private update<T>(mutate: () => { settings?: AutoReloginSettings; connectAllOnStartup?: boolean; language?: Language }, read: () => T): Promise<T> {
    const write = this.writes.then(async () => {
      const next = { settings: this.settings, connectAllOnStartup: this.connectAllOnStartup, language: this.language, ...mutate() }
      const temporary = join(this.directory, `auto-relogin-${randomUUID()}.tmp`)
      await mkdir(this.directory, { recursive: true })
      try {
        await writeFile(temporary, JSON.stringify({ ...next.settings, connectAllOnStartup: next.connectAllOnStartup, language: next.language }), { flag: 'wx' })
        await rename(temporary, this.file)
      } finally {
        await rm(temporary, { force: true }).catch(() => {})
      }
      this.settings = next.settings
      this.connectAllOnStartup = next.connectAllOnStartup
      this.language = next.language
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
