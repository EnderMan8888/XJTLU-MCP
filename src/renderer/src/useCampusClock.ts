import { useEffect, useState } from 'react'

// Keep the agenda and booking controls on the same minute, including when
// Windows resumes or the workbench is restored from the system tray.
export function useCampusClock(): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    let timer: number
    const update = (): void => {
      window.clearTimeout(timer)
      const current = Date.now()
      setNow(current)
      timer = window.setTimeout(update, 60_000 - current % 60_000)
    }
    update()
    document.addEventListener('visibilitychange', update)
    window.addEventListener('focus', update)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', update)
      window.removeEventListener('focus', update)
    }
  }, [])
  return now
}
