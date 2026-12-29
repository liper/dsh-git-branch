/**
 * Browser-side fetch client for the plugin's host routes. Plain fetch against
 * same-origin paths; every failure resolves to `{ error }` so callers can
 * branch without try/catch.
 */

import type {
  CreateBranchResult, CreateWorktreeResult, DeleteBranchResult, FetchResult, InspectWorktreeResult,
  PathExistsResult, PushResult, RemoveWorktreeResult, RenameBranchResult, RepoStatus, RouteError,
  SwitchResult, UpdateResult,
} from '../wire.ts'
import {
  ROUTE_BRANCH, ROUTE_BRANCH_DELETE, ROUTE_BRANCH_RENAME, ROUTE_EXISTS, ROUTE_FETCH, ROUTE_INSPECT, ROUTE_PUSH,
  ROUTE_REMOVE, ROUTE_STATUS, ROUTE_SWITCH, ROUTE_UPDATE, ROUTE_WORKTREE,
} from '../wire.ts'

/** One route call outcome: the parsed body, or the error envelope text. */
type Call<T> = (T & { ok: true }) | { ok: false; error: string }

/** POST one JSON body and parse the uniform envelope. */
async function post<T>(url: string, body: unknown): Promise<Call<T>> {
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    let payload: unknown
    try {
      payload = await response.json()
    } catch {
      return { ok: false, error: `HTTP ${String(response.status)}` }
    }
    if (!response.ok) {
      const error = payload as RouteError
      return { ok: false, error: error.error ?? `HTTP ${String(response.status)}` }
    }
    return { ...(payload as T), ok: true }
  } catch (cause) {
    return { ok: false, error: cause instanceof Error ? cause.message : String(cause) }
  }
}

/**
 * Repository status for one directory: the checked-out branch and the branch
 * table. `repo: false` outside any git repository.
 * @param path - absolute workspace directory.
 */
export async function fetchStatus(path: string): Promise<Call<RepoStatus>> {
  try {
    const response = await fetch(`${ROUTE_STATUS}?path=${encodeURIComponent(path)}`, { cache: 'no-store' })
    if (!response.ok) return { ok: false, error: `HTTP ${String(response.status)}` }
    return { ...(await response.json() as RepoStatus), ok: true }
  } catch (cause) {
    return { ok: false, error: cause instanceof Error ? cause.message : String(cause) }
  }
}

/**
 * Switch the session's checkout in place.
 * @param repoPath - absolute directory inside the repository.
 * @param branch - branch display name.
 */
export function requestSwitch(repoPath: string, branch: string): Promise<Call<SwitchResult>> {
  return post<SwitchResult>(ROUTE_SWITCH, { repoPath, branch })
}

/**
 * Create a NEW branch. Without `from`: cut from the directory's current
 * checkout and switch to it in place. With `from` (a local branch or a
 * remote-tracking ref): created AT that start point — left unchecked-out by
 * default (新建), or checked out here too with `checkout` (新建并检出).
 */
export function requestCreateBranch(repoPath: string, name: string, from?: string, checkout?: boolean): Promise<Call<CreateBranchResult>> {
  if (from === undefined) return post<CreateBranchResult>(ROUTE_BRANCH, { repoPath, name })
  return post<CreateBranchResult>(ROUTE_BRANCH, { repoPath, name, from, ...(checkout === true ? { checkout: true } : {}) })
}

/**
 * Rename a LOCAL branch (`git branch -m`); repository-wide, worktree HEADs follow.
 */
export function requestRenameBranch(repoPath: string, name: string, newName: string): Promise<Call<RenameBranchResult>> {
  return post<RenameBranchResult>(ROUTE_BRANCH_RENAME, { repoPath, name, newName })
}

/**
 * Delete a LOCAL branch with the safe form (`git branch -d`); git refuses
 * unmerged commits and branches checked out in any worktree.
 */
export function requestDeleteBranch(repoPath: string, name: string): Promise<Call<DeleteBranchResult>> {
  return post<DeleteBranchResult>(ROUTE_BRANCH_DELETE, { repoPath, name })
}

/**
 * Sync remote-tracking refs (fetch every remote + prune) for the repository.
 */
export function requestFetch(repoPath: string): Promise<Call<FetchResult>> {
  return post<FetchResult>(ROUTE_FETCH, { repoPath })
}

/**
 * Fetch every remote and fast-forward the checked-out branch to its upstream.
 */
export function requestUpdate(repoPath: string): Promise<Call<UpdateResult>> {
  return post<UpdateResult>(ROUTE_UPDATE, { repoPath })
}

/**
 * Push the checked-out branch to its upstream.
 */
export function requestPush(repoPath: string): Promise<Call<PushResult>> {
  return post<PushResult>(ROUTE_PUSH, { repoPath })
}

/**
 * Create or reuse the worktree for a branch.
 * @param repoPath - absolute directory inside the repository.
 * @param branch - branch display name.
 */
export function requestWorktree(repoPath: string, branch: string): Promise<Call<CreateWorktreeResult>> {
  return post<CreateWorktreeResult>(ROUTE_WORKTREE, { repoPath, branch })
}

/**
 * Cut a NEW branch out of the current checkout and isolate it in a fresh
 * worktree.
 * @param repoPath - absolute directory inside the repository.
 * @param branch - the current checkout's branch (or `HEAD` when detached).
 * @param name - explicit name for the new branch; omitted, the host
 * derives `<branch>-wt`, suffixing past taken names.
 */
export function requestWorktreeCutout(repoPath: string, branch: string, name?: string): Promise<Call<CreateWorktreeResult>> {
  return post<CreateWorktreeResult>(ROUTE_WORKTREE, { repoPath, branch, cutout: true, ...(name === undefined ? {} : { name }) })
}

/**
 * Pre-delete facts for one worktree directory: the uncommitted-file count
 * and commits ahead of upstream (informational).
 * @param path - absolute worktree directory.
 */
export function requestInspectWorktree(path: string): Promise<Call<InspectWorktreeResult>> {
  return post<InspectWorktreeResult>(ROUTE_INSPECT, { path })
}

/**
 * Remove one linked worktree (git registration + folder).
 * @param path - absolute worktree directory to delete.
 * @param force - true past uncommitted changes.
 */
export function requestRemoveWorktree(path: string, force: boolean): Promise<Call<RemoveWorktreeResult>> {
  return post<RemoveWorktreeResult>(ROUTE_REMOVE, { path, force })
}

/**
 * Batch directory-existence probe.
 * @param paths - absolute directories to probe.
 */
export function requestPathExists(paths: readonly string[]): Promise<Call<PathExistsResult>> {
  return post<PathExistsResult>(ROUTE_EXISTS, { paths })
}
