export interface SavedCredentials { username: string; password: string }

export interface CredentialStatus {
  available: boolean
  saved: boolean
  username: string | null
  message: string
}

export interface CredentialActionResult { ok: boolean; message: string; status: CredentialStatus }

// Removing a saved password can leave a live session. When credentials are
// saved again an unknown owner cannot establish that the session is theirs.
export function newSchoolAccount(previous: CredentialStatus, current: CredentialStatus): boolean {
  return !!current.username && previous.username !== current.username
}

export interface AccountBridge {
  getStatus(): Promise<CredentialStatus>
  save(credentials: SavedCredentials): Promise<CredentialActionResult>
  forget(): Promise<CredentialActionResult>
  onChanged(listener: (status: CredentialStatus) => void): () => void
}
