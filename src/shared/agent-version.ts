// Windows releases always use a three-part version. Clients may include
// a leading v, prerelease suffix or build metadata in their local manifest.
export function cleanAgentVersion(value?: string | null): string | undefined {
  if (!value || value.length > 80) return
  return /^v?(\d+\.\d+\.\d+(?:-[a-z0-9-]+(?:\.[a-z0-9-]+)*)?(?:\+[a-z0-9-]+(?:\.[a-z0-9-]+)*)?)$/i.exec(value.trim())?.[1]
}

export function compareAgentVersion(installed: string | undefined, bundled: string): 'older' | 'current' | 'newer' | 'unknown' {
  const local = cleanAgentVersion(installed)?.split('+')[0]
  if (!local || !/^\d+\.\d+\.\d+$/.test(bundled)) return 'unknown'
  const [release, preview] = local.split('-')
  const parts = release.split('.').map(Number)
  const target = bundled.split('.').map(Number)
  if (![...parts, ...target].every(Number.isSafeInteger)) return 'unknown'
  for (let i = 0; i < parts.length; i++) {
    if (parts[i] !== target[i]) return parts[i] < target[i] ? 'older' : 'newer'
  }
  return preview ? 'older' : 'current'
}
