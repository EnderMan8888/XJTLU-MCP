import { t } from '../../shared/i18n'
import type { ReactNode } from 'react'
import { canRetrySchoolLogin, type ConnectionPhase } from '../../shared/ams'

export function SchoolLoginActions({ phase, disabled, onManual, onRetry, children }: {
  phase: ConnectionPhase; disabled: boolean; onManual: () => void; onRetry: () => void; children?: ReactNode
}): React.JSX.Element {
  if (phase === 'verification-required') {
    return <button type="button" className="primary" disabled={disabled} onClick={onManual}>{t('完成验证')}</button>
  }
  if (!canRetrySchoolLogin(phase)) return <>{children}</>
  return <>
    <button type="button" disabled={disabled} onClick={onManual}>{t('手动登录')}</button>
    <button type="button" className="primary" disabled={disabled} onClick={onRetry}>{t('自动重试')}</button>
  </>
}
