/**
 * Shared wire contract between the host half (HTTP routes under
 * `/plugin/git-worktree`) and the browser half (the composer branch chip).
 * Zero runtime dependencies: constants and types only, imported by both
 * builds.
 */

/** Absolute pathname prefix every route of this plugin lives under. */
export const ROUTE_PREFIX = '/plugin/git-worktree'

/** GET ROUTE_PREFIX/status?path=<absolute dir> */
export const ROUTE_STATUS = `${ROUTE_PREFIX}/status`

/** POST ROUTE_PREFIX/worktree — create-or-reuse a worktree for a branch. */
export const ROUTE_WORKTREE = `${ROUTE_PREFIX}/worktree`

/** POST ROUTE_PREFIX/switch — in-place branch switch of the session's checkout. */
export const ROUTE_SWITCH = `${ROUTE_PREFIX}/switch`

/** POST ROUTE_PREFIX/branch — create a NEW branch (at the current checkout
 * or an explicit start point, with or without checking it out). */
export const ROUTE_BRANCH = `${ROUTE_PREFIX}/branch`

/** POST ROUTE_PREFIX/branch-rename — rename a LOCAL branch (refs are
 * repository-wide). */
export const ROUTE_BRANCH_RENAME = `${ROUTE_PREFIX}/branch-rename`

/** POST ROUTE_PREFIX/branch-delete — delete a LOCAL branch (`-d`, merged
 * only; git refuses the rest). */
export const ROUTE_BRANCH_DELETE = `${ROUTE_PREFIX}/branch-delete`

/** POST ROUTE_PREFIX/fetch — sync remote-tracking refs (fetch every remote + prune). */
export const ROUTE_FETCH = `${ROUTE_PREFIX}/fetch`

/** POST ROUTE_PREFIX/update — fast-forward the current branch to its upstream. */
export const ROUTE_UPDATE = `${ROUTE_PREFIX}/update`

/** POST ROUTE_PREFIX/push — push the current branch to its upstream. */
export const ROUTE_PUSH = `${ROUTE_PREFIX}/push`

/** POST ROUTE_PREFIX/inspect — pre-delete facts for one worktree directory. */
export const ROUTE_INSPECT = `${ROUTE_PREFIX}/inspect`

/** POST ROUTE_PREFIX/remove — delete one linked worktree (git registration + folder). */
export const ROUTE_REMOVE = `${ROUTE_PREFIX}/remove`

/** POST ROUTE_PREFIX/exists — batch directory-existence probe (fs, no git). */
export const ROUTE_EXISTS = `${ROUTE_PREFIX}/exists`

/** One selectable branch row. */
export interface BranchEntry {
  /** Display name: a bare local name (`main`) or `<remote>/<name>`. */
  name: string
  kind: 'local' | 'remote'
  /** Commits the local branch is AHEAD of its upstream (local rows with an
   * upstream only; absent = no upstream or in sync). */
  ahead?: number
  /** Commits the local branch is BEHIND its upstream (same conditions). */
  behind?: number
}

/** One existing worktree of the repository. */
export interface WorktreeEntry {
  /** Absolute path of the worktree directory. */
  path: string
  /** Checked-out local branch name; absent for a detached or bare worktree. */
  branch: string | undefined
  /** True for the main worktree (the one holding `.git`). */
  main: boolean
}

/** Response of GET status — `repo: false` for a directory outside any git repository. */
export type RepoStatus =
  | { repo: false }
  | {
      repo: true
      /** Main repository directory basename. */
      repoName: string
      /** Absolute path of the main worktree directory. */
      repoRoot: string
      /** True when the queried directory IS the main worktree (its own
       * toplevel holds the shared `.git`). The client's "session sits in a
       * linked worktree" trigger. */
      main: boolean
      /** Branch checked out by the directory the client asked about. */
      currentBranch: string
      /** Local branches plus every remote's remote-only branches (those
       * without a same-named local twin; `<remote>/HEAD` dropped). */
      branches: BranchEntry[]
      /** Every worktree of the repository, main first (git order). */
      worktrees: WorktreeEntry[]
    }

/** POST worktree request body. */
export interface CreateWorktreeBody {
  /** Any directory inside the repository (workspace cwd). */
  repoPath: string
  /** Chosen branch display name: local (`feat-x`) or remote (`origin/feat-x`). */
  branch: string
  /** True: cut a NEW branch out of `branch` (the current checkout's
   * branch — occupied by the main worktree) and isolate it in a fresh
   * worktree. The storage folder is named after the new branch. */
  cutout?: boolean
  /** Cutout only: explicit name for the NEW branch. Default (absent):
   * derived `<branch>-wt`, suffixing past taken names. */
  name?: string
}

/** POST worktree response body. */
export interface CreateWorktreeResult {
  /** The worktree directory (created or reused). */
  path: string
  /** False when an existing worktree for the branch was reused. */
  created: boolean
  /** Present only when the idempotent write of `/.dsh/gitworktree/` into
   * `<repo>/.git/info/exclude` failed: the worktree was created anyway (it
   * cannot be rolled back), so the SOURCE REPOSITORY now shows an untracked
   * `.dsh/` directory — the client must toast this or the user's next
   * `git status` reads as a mystery. */
  excludeWarning?: string
}

/** POST inspect request body. */
export interface InspectWorktreeBody {
  /** The worktree directory to inspect (absolute). */
  path: string
}

/** POST inspect response body — the facts the remove-confirm dialog shows. */
export interface InspectWorktreeResult {
  /** Uncommitted changes in the directory (staged + unstaged + untracked
   * file rows of `git status --porcelain`). */
  dirty: number
  /** Commits the checked-out branch is ahead of its upstream; absent = no
   * upstream. Purely informational: the branch ref survives the removal, so
   * these commits are NOT lost. */
  ahead?: number
}

/** POST remove request body. */
export interface RemoveWorktreeBody {
  /** The linked worktree directory to delete (absolute). */
  path: string
  /** True: force past uncommitted changes (the confirm dialog already
   * showed the dirty count). */
  force?: boolean
}

/** POST remove response body. */
export interface RemoveWorktreeResult {
  /** The removed worktree directory. */
  path: string
  /** True when only a stale registration was pruned (the directory was
   * already gone); false when `git worktree remove` deleted a live folder. */
  pruned: boolean
}

/** POST exists request body. */
export interface PathExistsBody {
  /** Absolute directories to probe (deduped server-side). */
  paths: string[]
}

/** POST exists response body — one entry per DISTINCT requested path; true =
 * the path exists AND is a directory. */
export interface PathExistsResult {
  exists: Record<string, boolean>
}

/** POST switch request body. */
export interface SwitchBody {
  /** Any directory inside the repository (the session's checkout). */
  repoPath: string
  /** Target branch display name (local, or remote whose local twin is created by dwim). */
  branch: string
}

/** POST switch response body. */
export interface SwitchResult {
  /** The branch actually checked out after the switch. */
  branch: string
}

/** POST branch request body. */
export interface CreateBranchBody {
  /** Any directory inside the repository (workspace cwd). Without `from` the
   * new branch is cut from whatever this directory's HEAD points at and
   * checked out HERE. */
  repoPath: string
  /** User-typed name of the branch to create (a local name, verbatim). */
  name: string
  /** Optional start point (a local branch or a remote-tracking ref like
   * `origin/feat-x`). Absent keeps the original in-place semantics: create
   * AND check out here. */
  from?: string
  /** With `from`, ALSO check the new branch out in the queried directory
   * (`git switch -c <name> <from>`) instead of leaving every checkout
   * untouched (`git branch <name> <from>`). Ignored without `from` —
   * the no-`from` shape always checks out. */
  checkout?: boolean
}

/** POST branch response body. */
export interface CreateBranchResult {
  /** The branch created; checked out in the queried directory unless
   * created at a start point with `checkout` left false. */
  branch: string
}

/** POST branch-rename request body. */
export interface RenameBranchBody {
  /** Any directory inside the repository (branch refs are repository-wide). */
  repoPath: string
  /** The branch to rename (a LOCAL name; remote branches are not ours). */
  name: string
  /** User-typed new name (a local name, verbatim). */
  newName: string
}

/** POST branch-rename response body. */
export interface RenameBranchResult {
  /** The branch's new name. */
  branch: string
}

/** POST branch-delete request body. */
export interface DeleteBranchBody {
  /** Any directory inside the repository (branch refs are repository-wide). */
  repoPath: string
  /** The branch to delete (a LOCAL name; remote branches are not ours). */
  name: string
}

/** POST branch-delete response body. */
export interface DeleteBranchResult {
  /** The branch that was deleted. */
  branch: string
}

/** POST fetch request body. */
export interface FetchBody {
  /** Any directory inside the repository (workspace cwd). */
  repoPath: string
}

/** POST fetch response body — the fetch mutates refs server-side; the
 * client refetches /status for the fresh branch list. */
export interface FetchResult {
  /** What the fetch covered: "all" remotes (this plugin always fetches all). */
  remote: string
}

/** POST update request body. */
export interface UpdateBody {
  /** Any directory inside the repository (workspace cwd) — the branch
   * checked out by THIS directory is the one updated. */
  repoPath: string
}

/** POST update response body — fetch every remote, then fast-forward the
 * checked-out branch to its upstream. */
export interface UpdateResult {
  /** The branch that was updated (empty for a detached checkout, which
   * cannot be updated and always errors before this response). */
  branch: string
  /** False when the upstream already contained the branch (nothing moved). */
  updated: boolean
}

/** POST push request body. */
export interface PushBody {
  /** Any directory inside the repository (workspace cwd) — the branch
   * checked out by THIS directory is the one pushed. */
  repoPath: string
}

/** POST push response body — push the checked-out branch to its upstream. */
export interface PushResult {
  /** The branch that was pushed (empty for a detached checkout, which
   * cannot be pushed and always errors before this response). */
  branch: string
  /** False when the upstream already contained the branch (nothing moved). */
  pushed: boolean
}

/** Error envelope every non-2xx response carries. */
export interface RouteError {
  error: string
}
