// Shared team context, permission hints and requests for the optional console.
import { createContext, useContext, useState } from 'react'
import { request } from '../../shared/api'
import { uiLanguage } from '../../shared/i18n'
import { clearSession, type Profile, type Project, type Role } from './session'

export const Team = createContext<(Profile & { project: Project }) | null>(null)

// Keep local and English team labels next to each other.
export function label(zh: string, en: string) {
  return uiLanguage === 'en' ? en : zh
}

export const roles: Record<Role, string> = {
  admin: label('项目管理员', 'Project admin'), designer: label('测试设计者', 'Designer'),
  reviewer: label('审核者', 'Reviewer'), viewer: label('只读成员', 'Viewer'),
}

// Reflect server-side permissions without restricting the local console.
export function useTeam() {
  const team = useContext(Team)
  const role = team?.project.role
  return {
    team, role, canDesign: !role || role === 'admin' || role === 'designer',
    canReview: !role || role === 'admin' || role === 'reviewer',
    canConfigure: !team || (team.platform_admin && role === 'admin'),
  }
}

// Route team calls through the same authenticated transport as other console requests.
export function teamRequest<T>(path: string, method = 'GET', payload?: unknown) {
  return request<T>('/api/v1/team/' + path, { method, body: payload === undefined ? undefined : JSON.stringify(payload) })
}

// Revoke the server-side session before discarding local project state.
export async function logout() {
  await teamRequest('logout', 'POST')
  clearSession()
}

// Keep each team's form busy state and errors local to that panel.
export function useTask() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // Present a failed request without discarding the user's input.
  async function perform(task: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    try { await task() }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }
  return { busy, error, perform }
}
