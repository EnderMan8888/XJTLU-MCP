import type { Language } from './i18n/index.ts'

export const SCHOOL_SERVICES = ['ams', 'ebridge', 'library', 'lmc'] as const
export type SchoolService = typeof SCHOOL_SERVICES[number]
export const AUTO_RELOGIN_SERVICES = [...SCHOOL_SERVICES, 'mail'] as const
export type AutoReloginService = typeof AUTO_RELOGIN_SERVICES[number]
export type AutoReloginSettings = Record<AutoReloginService, boolean>

export const defaultAutoRelogin: AutoReloginSettings = {
  ams: false, ebridge: false, library: false, lmc: false, mail: false
}

export interface SettingsBridge {
  getLanguage(): Promise<Language>
  setLanguage(language: Language): Promise<Language>
  getAutoRelogin(): Promise<AutoReloginSettings>
  setAutoRelogin(service: AutoReloginService, enabled: boolean): Promise<AutoReloginSettings>
  getConnectAllOnStartup(): Promise<boolean>
  setConnectAllOnStartup(enabled: boolean): Promise<boolean>
  connectAll(): Promise<void>
}
