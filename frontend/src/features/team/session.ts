// Bind console requests to a tab's authenticated user and selected project.
export type Role = 'admin' | 'designer' | 'reviewer' | 'viewer'
export interface Member { username: string; role: Role }
export interface Project { id: string; name: string; role: Role }
export interface Profile { username: string; platform_admin: boolean; projects: Project[] }

let token = ''
let project = ''

// Restore a session only after the backend confirms that it is in team mode.
export function restoreSession() {
  token = sessionStorage.getItem('autorush-team-session') || ''
  project = sessionStorage.getItem('autorush-team-project') || ''
  return { token, project }
}

// Save the credential in this tab only and discard any prior project selection.
export function signIn(value: string) {
  token = value
  sessionStorage.setItem('autorush-team-session', token)
  sessionStorage.removeItem('autorush-team-project')
  project = ''
}

// Consume an authorized deep link once, retaining its report hash across sign-in.
export function selectLinkedProject(id: string) {
  project = id
  sessionStorage.setItem('autorush-team-project', id)
  const url = new URL(window.location.href)
  url.searchParams.delete('project')
  window.history.replaceState(null, '', url)
}

// Reload from a clean application state to avoid mixing drafts and requests across projects.
export function changeProject(id: string) {
  sessionStorage.setItem('autorush-team-project', id)
  sessionStorage.removeItem('autorush-case-import-session')
  sessionStorage.removeItem('autorush-case-import-id')
  const url = new URL(window.location.href)
  url.searchParams.delete('project')
  url.hash = '/overview'
  window.history.replaceState(null, '', url)
  window.location.reload()
}

// Forget revoked credentials and return to the login screen.
export function clearSession() {
  sessionStorage.removeItem('autorush-team-session')
  changeProject('')
}

// Use the WebSocket subprotocol list so credentials do not appear in request URLs.
export function eventProtocols() {
  return token ? ['autorush', 'session.' + token, 'project.' + project] : undefined
}

// Attach session headers to the same backend as normal console traffic, including binary exports.
export async function consoleFetch(url: string, init: RequestInit) {
  if (!token) return fetch(url, init)
  const headers = new Headers(init.headers)
  headers.set('Authorization', 'Bearer ' + token)
  if (project) headers.set('X-Autorush-Project', project)
  const response = await fetch(url, { ...init, headers, redirect: 'error' })
  if (response.status === 401) clearSession()
  return response
}
