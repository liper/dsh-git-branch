/**
 * dsh-git-branch browser half: the composer branch chip
 * (conversation.input.left) for sessions inside a git repository. The chip
 * shows the checked-out branch and opens the branch picker, whose verbs
 * (checkout, create, rename, delete, copy, fetch, update, push, worktree hop
 * and worktree removal) run through the host half's own routes. Adopting a
 * freshly created worktree registers it and starts a session through the
 * framework's uiWorkspace navigation.
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
// Type-only: pulls ctx.sessions (ISessions) — the client face.
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
// Type-only: pulls the ui-workspace service merge (ctx.uiWorkspace).
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
// Type-only: pulls the ui-conversation SlotMap merge (conversation.input.left).
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
// Type-only: session-domain slot kit (conversation.input.left owner share).
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
// Type-only: pulls the ui-renderer merge (ctx.slots, the SlotRegistry).
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@deepseek-ai/dsh-client-locale/client'
import { BranchChipDock } from './BranchChip.tsx'
import { requestPathExists, requestRemoveWorktree } from './api.ts'
import { en, zh, type GitWorktreeKey } from './locales.ts'
import type { BranchChipInjected } from './slots.ts'
import { removeWorktreeFully } from './worktree-remove-flow.ts'

export type { BranchChipInjected } from './slots.ts'
export type { GitWorktreeKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** The git branch chip, worktree dialogs, and picker copy. */
    'git-worktree': GitWorktreeKey
  }
}

/** Dictionary namespace owned by this plugin. */
const NS = 'git-worktree'

/** Required services: slot ledger, session/workspace runtimes and navigation, locale. */
export const inject = ['slots', 'sessions', 'workspaces', 'uiWorkspace', 'locale']

/** Normalize a directory path for workspace/worktree matching. */
function pathKey(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+$/, '')
}

export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'git-worktree: dictionaries')

  /** The DSH half of one worktree removal, read from the live snapshots:
   * the workspace registration sitting on the directory, whether any of its
   * sessions is running (the verb withholds), and how many visible sessions
   * the confirm dialog will spell as "archived too". */
  const removalFacts = (path: string): { running: boolean; workspaceId: string | undefined; archiveIds: string[] } => {
    const workspaces = ctx.workspaces.list.getSnapshot()
    const workspace = workspaces.items.find(item => pathKey(item.path) === pathKey(path))
    if (workspace === undefined) return { running: false, workspaceId: undefined, archiveIds: [] }
    const sessions = ctx.sessions.list.getSnapshot()
    const archived = new Set(workspaces.archivedSessionIds)
    let running = false
    const archiveIds: string[] = []
    for (const sessionId of workspace.sessionIds) {
      const summary = sessions.byId[sessionId as SessionId]
      if (summary === undefined) continue
      if (summary.running) running = true
      if (summary.blank || summary.origin === 'subagent') continue
      if (!archived.has(sessionId)) archiveIds.push(sessionId)
    }
    return { running, workspaceId: workspace.workspaceId as string, archiveIds }
  }

  const chipInjected = (): BranchChipInjected => ({
    adoptWorktree: async (path) => {
      const workspace = await ctx.workspaces.create({ path })
      ctx.uiWorkspace.startSession(workspace.workspaceId)
    },
    describeWorktreeRemoval: (path) => {
      const facts = removalFacts(path)
      return { running: facts.running, archiveCount: facts.archiveIds.length }
    },
    // Git first, archives and workspace unregistration after, so a refused
    // git removal leaves the workspace world untouched.
    removeWorktree: async (path, force) => {
      const facts = removalFacts(path)
      await removeWorktreeFully(
        {
          removeWorktree: async (target, targetForce) => {
            const result = await requestRemoveWorktree(target, targetForce)
            if (!result.ok) throw new Error(result.error)
          },
          probeDirectories: async (paths) => {
            const result = await requestPathExists(paths)
            return result.ok ? { exists: result.exists } : undefined
          },
          archiveSession: (sessionId) => ctx.workspaces.archiveSession(sessionId as SessionId),
          deleteWorkspace: (workspaceId) => ctx.workspaces.delete(workspaceId as WorkspaceId),
        },
        {
          path,
          force,
          ...facts.workspaceId === undefined ? {} : { workspaceId: facts.workspaceId },
          archiveSessionIds: facts.archiveIds,
        },
      )
    },
  })

  ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
    name: 'conversation.input.left',
    id: 'git-worktree',
    order: 5,
    locale: NS,
    inject: chipInjected,
  }, BranchChipDock))
}
