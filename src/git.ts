/**
 * Git command wrapper for the host half. All git access goes through one
 * injectable `exec` seam (tests substitute it); every method is plain
 * argument assembly plus porcelain parsing, no ambient state.
 */

import { execFile } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { appendFile, mkdir, readFile, rm } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, normalize, resolve } from 'node:path'
import { localBranchName } from './normalize.js'
import type { BranchEntry, WorktreeEntry } from './wire.js'

/** One process result as the seam reports it. */
export interface ExecResult {
  code: number
  stdout: string
  stderr: string
  /** Node-level failure text when the process never produced stderr. */
  errorMessage?: string
  /** True when the executor killed the process at its timeout budget. */
  timedOut?: boolean
}

/**
 * Process executor seam. Runs `file args` with cwd set, captures output as
 * UTF-8 text, and never throws — a non-zero exit is a normal result.
 */
export type Exec = (file: string, args: readonly string[], options: { cwd: string; timeoutMs?: number; env?: Record<string, string | undefined> }) => Promise<ExecResult>

/** Failure of one git invocation: non-zero exit with the stderr text. */
export class GitError extends Error {
  constructor(
    readonly args: readonly string[],
    readonly code: number,
    readonly stderr: string,
    /** True when the executor killed the command at its budget — no verdict. */
    readonly timedOut = false,
  ) {
    super(`git ${args.join(' ')} failed (exit ${code}): ${stderr.trim()}`)
    this.name = 'GitError'
  }
}

/** Facts the status route assembles: repository identity, branches, worktrees. */
export interface RepoFacts {
  /** Absolute main worktree path (`dirname` of `--git-common-dir`, not the
   * queried directory's `--show-toplevel` — a linked worktree's toplevel
   * dies during `worktree remove`). */
  repoRoot: string
  /** Main repository directory basename. */
  repoName: string
  /** The QUERIED directory's own toplevel — the worktree the session sits in. */
  toplevel: string
  /** Whether the QUERIED directory is the main worktree. */
  main: boolean
  /** Branch checked out by the queried directory. */
  currentBranch: string
  /** Local branches plus remote-only branches (those without a local twin). */
  branches: BranchEntry[]
  /** Every worktree of the repository, main first (stale registrations filtered). */
  worktrees: WorktreeEntry[]
}

/** Default hard timeout for one local git call. */
export const GIT_TIMEOUT_MS = 20_000
/** Network budgets: a slow link with a real pack transfer outruns the local default. */
export const FETCH_TIMEOUT_MS = 300_000
export const PUSH_TIMEOUT_MS = 600_000

/** Real executor over node:child_process with a hard timeout. */
export function childProcessExec(file: string, args: readonly string[], options: { cwd: string; timeoutMs?: number; env?: Record<string, string | undefined> }): Promise<ExecResult> {
  return new Promise((resolvePromise) => {
    execFile(file, args, {
      cwd: options.cwd,
      encoding: 'utf8',
      timeout: options.timeoutMs ?? GIT_TIMEOUT_MS,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
      ...(options.env === undefined ? {} : { env: { ...process.env, ...options.env } }),
    }, (error, stdout, stderr) => {
      const code = error === null ? 0 : typeof error.code === 'number' ? error.code : 1
      const timedOut = error !== null && (error as { killed?: boolean }).killed === true
      resolvePromise({
        code,
        stdout: stdout ?? '',
        stderr: stderr ?? '',
        ...(error instanceof Error ? { errorMessage: error.message } : {}),
        ...(timedOut ? { timedOut } : {}),
      })
    })
  })
}

/** Run one git command; a non-zero exit raises {@link GitError} with stderr. */
async function git(exec: Exec, cwd: string, args: readonly string[], timeoutMs?: number): Promise<string> {
  const result = await exec('git', args, { cwd, ...(timeoutMs === undefined ? {} : { timeoutMs }) })
  if (result.code !== 0) {
    const diagnostic = result.stderr.trim() !== ''
      ? result.stderr
      : result.stdout.trim() !== ''
        ? result.stdout
        : result.errorMessage ?? 'git produced no diagnostic output'
    throw new GitError(args, result.code, diagnostic, result.timedOut === true)
  }
  return result.stdout
}

/** Run one git command, mapping a non-zero exit to undefined instead of throwing. */
async function gitMaybe(exec: Exec, cwd: string, args: readonly string[], timeoutMs?: number): Promise<string | undefined> {
  const result = await exec('git', args, { cwd, ...(timeoutMs === undefined ? {} : { timeoutMs }) })
  return result.code === 0 ? result.stdout : undefined
}

/** Directory-existence seam over worktree registrations. */
export type DirExists = (path: string) => boolean

/** Real existence check. */
export const fsDirExists: DirExists = path => existsSync(path)

/**
 * Leftover-directory sweeper after `git worktree remove` unregisters but
 * fails the final rmdir (Windows EPERM when a process still has the folder
 * as cwd). `gone` = deleted; `empty` = still there but vacant (cwd hold);
 * `occupied` = still has files — the caller must not pretend removal finished.
 */
export type SweepDir = (path: string) => Promise<'gone' | 'empty' | 'occupied'>

/** Real leftover sweep: `fs.rm` with Windows EPERM retries, then classify. */
export async function fsSweepDir(path: string): Promise<'gone' | 'empty' | 'occupied'> {
  if (!existsSync(path)) return 'gone'
  try {
    await rm(path, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 })
  } catch {
    // Retries exhausted; classify whatever is still on disk.
  }
  if (!existsSync(path)) return 'gone'
  try {
    return readdirSync(path).length === 0 ? 'empty' : 'occupied'
  } catch {
    return 'occupied'
  }
}

/** stderr of a git rmdir that lost to an OS file lock (not git's dirty check). */
function isDirBusyGitError(error: GitError): boolean {
  const text = error.stderr
  return /permission denied/i.test(text)
    || /\bEPERM\b/i.test(text)
    || /\bEACCES\b/i.test(text)
    || /\bEBUSY\b/i.test(text)
}

/**
 * Whether two paths refer to the same directory on disk, accounting for
 * trailing slashes, slash directions, and Windows case-insensitivity.
 */
function isSamePath(a: string, b: string): boolean {
  const normA = normalize(resolve(a))
  const normB = normalize(resolve(b))
  return process.platform === 'win32'
    ? normA.toLowerCase() === normB.toLowerCase()
    : normA === normB
}

/** Whether `toplevel` is the main worktree: its own .git is the shared git dir. */
function isMainWorktree(toplevel: string, gitDir: string): boolean {
  return isSamePath(resolve(toplevel, '.git'), gitDir)
}

/**
 * Resolve a directory to repository facts, or undefined outside any git
 * repository (including the `git` binary missing: ENOENT surfaces as a
 * non-zero exit through the seam).
 * @param exec - executor seam.
 * @param path - absolute directory the workspace reports.
 * @param dirExists - existence seam for stale-registration filtering.
 */
export async function probeRepo(exec: Exec, path: string, dirExists: DirExists = fsDirExists): Promise<RepoFacts | undefined> {
  const top = await gitMaybe(exec, path, ['rev-parse', '--show-toplevel'])
  if (top === undefined) return undefined
  const commonDir = await gitMaybe(exec, path, ['rev-parse', '--git-common-dir'])
  // Both git outputs carry forward slashes on Windows — normalize every derived path.
  const toplevel = normalize(top.trim())
  const gitDir = commonDir !== undefined && commonDir.trim() !== ''
    ? normalize(resolve(path, commonDir.trim()))
    : resolve(toplevel, '.git')
  // Commands that outlive the queried worktree (worktree list/prune) run at
  // the shared checkout (dirname of --git-common-dir).
  const repoRoot = dirname(gitDir)
  return {
    repoRoot,
    repoName: basename(dirname(gitDir)),
    toplevel,
    main: isMainWorktree(toplevel, gitDir),
    currentBranch: await currentBranch(exec, path),
    branches: await listBranches(exec, repoRoot),
    // A stale registration (directory removed behind git's back) must not
    // reach the UI as a real worktree.
    worktrees: (await listWorktrees(exec, repoRoot)).filter(w => dirExists(w.path)),
  }
}

/** Currently checked-out branch of a directory; `HEAD` when detached or unborn. */
async function currentBranch(exec: Exec, cwd: string): Promise<string> {
  const name = await gitMaybe(exec, cwd, ['branch', '--show-current'])
  const trimmed = name?.trim() ?? ''
  return trimmed === '' ? 'HEAD' : trimmed
}

/**
 * Local branches (each carrying its ahead/behind vs the upstream when one
 * exists) plus remote-only branches across EVERY remote (`<remote>/HEAD` and
 * bare leftover refs dropped; a remote branch with a local twin stays out —
 * the twin is the actionable row).
 */
async function listBranches(exec: Exec, repoRoot: string): Promise<BranchEntry[]> {
  const localOut = await git(exec, repoRoot, ['for-each-ref', 'refs/heads', '--format=%(refname:short)%(upstream:track)'])
  const entries: BranchEntry[] = []
  for (const line of localOut.split('\n')) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    const bracket = trimmed.indexOf('[')
    const name = (bracket === -1 ? trimmed : trimmed.slice(0, bracket)).trim()
    if (name === '') continue
    const track = bracket === -1 ? '' : trimmed.slice(bracket)
    const ahead = /\bahead (\d+)/.exec(track)
    const behind = /\bbehind (\d+)/.exec(track)
    const entry: BranchEntry = { name, kind: 'local' }
    if (ahead !== null) entry.ahead = Number(ahead[1])
    if (behind !== null) entry.behind = Number(behind[1])
    entries.push(entry)
  }
  const remoteOut = await gitMaybe(exec, repoRoot, ['for-each-ref', 'refs/remotes', '--format=%(refname:short)'])
  if (remoteOut !== undefined) {
    const localNames = new Set(entries.filter(e => e.kind === 'local').map(e => e.name))
    for (const line of remoteOut.split('\n')) {
      const name = line.trim()
      if (name === '') continue
      const localName = localBranchName(name)
      if (localName === name || localName === 'HEAD') continue
      if (localNames.has(localName)) continue
      entries.push({ name, kind: 'remote' })
    }
  }
  return entries
}

/** Parse `git worktree list --porcelain` into entries, main first. */
async function listWorktrees(exec: Exec, repoRoot: string): Promise<WorktreeEntry[]> {
  const out = await git(exec, repoRoot, ['worktree', 'list', '--porcelain'])
  const entries: WorktreeEntry[] = []
  let path: string | undefined
  let branch: string | undefined
  let detached = false
  const flush = (): void => {
    if (path === undefined) return
    // Porcelain reports forward slashes on Windows; normalize so consumers
    // can compare against join()-built paths.
    entries.push({ path: normalize(path), branch: detached || branch === undefined ? undefined : branch.replace('refs/heads/', ''), main: entries.length === 0 })
    path = undefined
    branch = undefined
    detached = false
  }
  for (const line of out.split('\n')) {
    if (line.startsWith('worktree ')) {
      flush()
      path = line.slice('worktree '.length).trim()
    } else if (line.startsWith('branch ')) {
      branch = line.slice('branch '.length).trim()
    } else if (line === 'detached') {
      detached = true
    }
  }
  flush()
  return entries
}

/**
 * Resolve a branch display name against the authoritative branch list of the
 * repository.
 * @returns the local name plus the tracking remote when the display name is
 * remote-only, or undefined when neither shape exists.
 */
export async function resolveBranch(exec: Exec, repoRoot: string, branch: string): Promise<{ local: string; remote: string | undefined } | undefined> {
  const localsOut = await git(exec, repoRoot, ['for-each-ref', 'refs/heads', '--format=%(refname:short)'])
  const locals = localsOut.split('\n').map(l => l.trim()).filter(l => l !== '')
  if (locals.includes(branch)) return { local: branch, remote: undefined }
  if (!branch.includes('/')) return undefined
  const local = localBranchName(branch)
  if (local !== branch && locals.includes(local)) return undefined
  const remoteOut = await gitMaybe(exec, repoRoot, ['for-each-ref', 'refs/remotes', `refs/remotes/${branch}`, '--format=%(refname:short)'])
  if (remoteOut !== undefined && remoteOut.trim() !== '') return { local, remote: branch.slice(0, branch.length - local.length - 1) }
  return undefined
}

/**
 * Create (or reuse) the worktree for one branch.
 *
 * Idempotence: git allows one worktree per checked-out branch, so an existing
 * worktree already on `branch` (compared by local name) is returned as-is.
 * A local branch gets `git worktree add <path> <name>`; a remote-only branch
 * gets a new local twin via `git worktree add <path> -b <name> <remoteRef>`.
 * @param exec - executor seam.
 * @param repoRoot - main worktree directory.
 * @param branch - branch display name.
 * @param targetPath - absolute directory to create.
 * @param dirExists - existence seam for stale-registration pruning.
 * @returns the worktree path and whether this call created it.
 */
export async function addWorktree(
  exec: Exec,
  repoRoot: string,
  branch: string,
  targetPath: string,
  dirExists: DirExists = fsDirExists,
): Promise<{ path: string; created: boolean }> {
  const resolved = await resolveBranch(exec, repoRoot, branch)
  if (resolved === undefined) throw new GitError(['worktree', 'add'], 1, `branch "${branch}" not found`)
  let worktrees = await listWorktrees(exec, repoRoot)
  const existing = worktrees.find(w => w.branch === resolved.local)
  if (existing !== undefined && dirExists(existing.path)) return { path: existing.path, created: false }
  if (existing !== undefined) {
    // Stale registration: the directory is gone but git's administrative
    // record still claims the branch. Prune and re-read before creating.
    await git(exec, repoRoot, ['worktree', 'prune'])
    worktrees = await listWorktrees(exec, repoRoot)
    const afterPrune = worktrees.find(w => w.branch === resolved.local)
    if (afterPrune !== undefined && dirExists(afterPrune.path)) return { path: afterPrune.path, created: false }
  }
  if (resolved.remote === undefined) {
    await git(exec, repoRoot, ['worktree', 'add', targetPath, resolved.local])
  } else {
    await git(exec, repoRoot, ['worktree', 'add', targetPath, '-b', resolved.local, branch])
  }
  return { path: targetPath, created: true }
}

/**
 * Plan a new branch name to cut out of `base`: `<base>-wt`, or the first
 * `-wt<N>` suffix not already taken (`main` → `main-wt`; if that exists,
 * `main-wt2`, …). With `folderTaken` given, a name is only free when its
 * storage folder is free too.
 * @param exec - executor seam.
 * @param repoRoot - main worktree directory.
 * @param base - base branch local name (or `HEAD` when detached).
 * @param folderTaken - storage-folder occupancy probe (branch name → taken).
 * @returns the free cutout branch name.
 */
export async function cutoutBranchName(
  exec: Exec,
  repoRoot: string,
  base: string,
  folderTaken?: (branch: string) => boolean,
): Promise<string> {
  const out = await git(exec, repoRoot, ['for-each-ref', 'refs/heads', '--format=%(refname:short)'])
  const locals = new Set(out.split('\n').map(l => l.trim()).filter(l => l !== ''))
  const free = (candidate: string): boolean =>
    !locals.has(candidate) && !(folderTaken?.(candidate) ?? false)
  const stem = `${base}-wt`
  if (free(stem)) return stem
  for (let i = 2; ; i += 1) {
    const candidate = `${stem}${i}`
    if (free(candidate)) return candidate
  }
}

/**
 * Create a worktree on a brand-new branch cut out of `base`: the base is
 * checked out by another worktree (git forbids a second worktree on it),
 * so the new branch is created from it and checked out in the fresh worktree.
 * @param exec - executor seam.
 * @param repoRoot - main worktree directory.
 * @param base - base branch local name (`main` or `HEAD`).
 * @param newBranch - the cutout branch name.
 * @param targetPath - absolute directory to create.
 */
export async function addWorktreeCutout(
  exec: Exec,
  repoRoot: string,
  base: string,
  newBranch: string,
  targetPath: string,
): Promise<void> {
  await git(exec, repoRoot, ['worktree', 'add', targetPath, '-b', newBranch, base])
}

/** Pre-delete facts of one worktree directory, for the remove-confirm dialog. */
export interface WorktreeInspect {
  /** Uncommitted-change file rows (`git status --porcelain` line count). */
  dirty: number
  /** Commits ahead of the branch's upstream; undefined when no upstream. */
  ahead: number | undefined
}

/**
 * Inspect one worktree directory for removal: how many files carry
 * uncommitted changes (those ARE lost with the folder), and how many commits
 * the checked-out branch leads its upstream by (informational only — the
 * branch ref survives `worktree remove`).
 * @param exec - executor seam.
 * @param worktreePath - the worktree directory (absolute).
 */
export async function inspectWorktree(exec: Exec, worktreePath: string): Promise<WorktreeInspect> {
  const status = await git(exec, worktreePath, ['status', '--porcelain'])
  const dirty = status.split('\n').filter(line => line.trim() !== '').length
  const aheadOut = await gitMaybe(exec, worktreePath, ['rev-list', '--count', '@{u}..HEAD'])
  const parsed = aheadOut === undefined ? Number.NaN : Number(aheadOut.trim())
  return { dirty, ahead: Number.isFinite(parsed) ? parsed : undefined }
}

/**
 * Remove one linked worktree: `git worktree remove` deletes the folder and
 * the registration in one stroke. A stale registration (folder already gone
 * behind git's back) resolves through `worktree prune` instead.
 * @param exec - executor seam.
 * @param repoRoot - main worktree directory.
 * @param worktreePath - the linked worktree directory to delete (absolute).
 * @param force - pass `--force` past uncommitted changes.
 * @param dirExists - existence seam for the stale-registration branch.
 * @param sweepDir - leftover rmdir after git unregisters but the OS holds the
 * folder (Windows Permission denied on the empty directory).
 * @returns the path plus whether only a stale registration was pruned.
 */
export async function removeWorktree(
  exec: Exec,
  repoRoot: string,
  worktreePath: string,
  force: boolean,
  dirExists: DirExists = fsDirExists,
  sweepDir: SweepDir = fsSweepDir,
): Promise<{ path: string; pruned: boolean }> {
  const target = normalize(worktreePath)
  const worktrees = await listWorktrees(exec, repoRoot)
  const registered = worktrees.find(w => w.path === target)
  if (registered === undefined) {
    throw new GitError(['worktree', 'remove'], 1, `"${target}" is not a registered worktree of this repository`)
  }
  if (registered.main) {
    throw new GitError(['worktree', 'remove'], 1, 'cannot remove the main worktree')
  }
  if (!dirExists(target)) {
    await git(exec, repoRoot, ['worktree', 'prune'])
    return { path: target, pruned: true }
  }
  try {
    await git(exec, repoRoot, force ? ['worktree', 'remove', '--force', target] : ['worktree', 'remove', target])
    return { path: target, pruned: false }
  } catch (error) {
    // Windows: git may unregister the worktree and empty the tree, then fail
    // the last rmdir because some process still holds the folder as cwd.
    if (!(error instanceof GitError) || !isDirBusyGitError(error)) throw error
    const remaining = (await listWorktrees(exec, repoRoot)).find(w => w.path === target)
    if (remaining !== undefined) throw error
    if (!dirExists(target)) return { path: target, pruned: false }
    const leftover = await sweepDir(target)
    if (leftover === 'occupied') throw error
    return { path: target, pruned: false }
  }
}

/** The one local-ignore rule the project-internal worktree layout needs. */
export const WORKTREE_EXCLUDE_RULE = '/.dsh/gitworktree/'

/** fs seams for {@link appendWorktreeExclude}; tests substitute. */
export interface ExcludeSeams {
  readFile: (path: string) => Promise<string>
  appendFile: (path: string, text: string) => Promise<void>
  mkdir: (path: string) => Promise<void>
}

/** Real fs-backed seams. */
export const fsExcludeSeams: ExcludeSeams = {
  readFile: async (path) => {
    try {
      return await readFile(path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''
      throw error
    }
  },
  appendFile: async (path, text) => {
    await appendFile(path, text, 'utf8')
  },
  mkdir: async (path) => {
    await mkdir(path, { recursive: true })
  },
}

/**
 * Idempotently add {@link WORKTREE_EXCLUDE_RULE} to the repository's local
 * ignore file (`<repo>/.git/info/exclude`). A failure is returned as text
 * for the response to carry, not thrown.
 * @param seams - fs seams (tests substitute).
 * @param repoRoot - the repository's main worktree directory.
 * @returns undefined on success; the failure text otherwise.
 */
export async function appendWorktreeExclude(seams: ExcludeSeams, repoRoot: string): Promise<string | undefined> {
  try {
    const infoDir = join(repoRoot, '.git', 'info')
    const excludePath = join(infoDir, 'exclude')
    const text = await seams.readFile(excludePath)
    if (!text.split(/\r?\n/).includes(WORKTREE_EXCLUDE_RULE)) {
      await seams.mkdir(infoDir)
      const prefix = text === '' || text.endsWith('\n') ? '' : '\n'
      await seams.appendFile(excludePath, `${prefix}${WORKTREE_EXCLUDE_RULE}\n`)
    }
    return undefined
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

/**
 * In-place branch switch of one checkout. A remote display name relies
 * on git's dwim: `git switch <local>` creates the tracking branch when
 * exactly one remote has it.
 * @param exec - executor seam.
 * @param checkoutDir - the directory whose OWN checkout moves: the queried
 * session's toplevel. `worktree prune` on a stale registration is repo-wide.
 * @param branch - branch display name.
 * @returns the local branch name now checked out.
 */
export async function switchBranch(exec: Exec, checkoutDir: string, branch: string): Promise<string> {
  const resolved = await resolveBranch(exec, checkoutDir, branch)
  if (resolved === undefined) throw new GitError(['switch'], 1, `branch "${branch}" not found`)
  try {
    await git(exec, checkoutDir, ['switch', resolved.local])
  } catch (error) {
    // A stale worktree registration claims the branch; prune (no-op on a
    // healthy repo) and retry once — a live worktree still refuses, as it must.
    const stale = error instanceof GitError && error.stderr.includes('already used by worktree')
    if (!stale) throw error
    await git(exec, checkoutDir, ['worktree', 'prune'])
    await git(exec, checkoutDir, ['switch', resolved.local])
  }
  return resolved.local
}

/**
 * Create a NEW branch. Three shapes:
 *
 *   - no `from`: cut from the current checkout and check it out in place
 *     (`git switch -c`).
 *   - `from` without `checkout`: create AT that start point WITHOUT touching
 *     any checkout (`git branch`).
 *   - `from` with `checkout`: create at the start point AND check it out
 *     here in one stroke (`git switch -c <name> <from>`).
 * @param exec - executor seam.
 * @param cwd - directory whose HEAD the branch is cut from (worktree toplevel).
 * @param name - new branch name (git validates; failures raise GitError).
 * @param from - optional start point; absent keeps the in-place semantics.
 * @param checkout - with `from`, also check the new branch out here.
 * @returns the branch name now created.
 */
export async function createBranch(exec: Exec, cwd: string, name: string, from?: string, checkout = false): Promise<string> {
  if (from === undefined || checkout) {
    const startPoint = from === undefined ? [] : [from]
    await git(exec, cwd, ['switch', '-c', name, ...startPoint])
    return name
  }
  await git(exec, cwd, ['branch', name, from])
  return name
}

/**
 * Rename a LOCAL branch (`git branch -m`): branch refs are repository-wide,
 * so the command runs at the repository root. Git validates the new name and
 * refuses a target that already exists; remote branches are not renameable.
 * @returns the new name.
 */
export async function renameBranch(exec: Exec, repoRoot: string, name: string, newName: string): Promise<string> {
  await git(exec, repoRoot, ['branch', '-m', name, newName])
  return newName
}

/**
 * Delete a LOCAL branch (`git branch -d`, the SAFE form): git refuses a
 * branch with unmerged commits and one checked out in any worktree. No `-D`
 * force variant on purpose: a menu click must never discard commits.
 * @returns the name of the branch that was deleted.
 */
export async function deleteBranch(exec: Exec, repoRoot: string, name: string): Promise<string> {
  await git(exec, repoRoot, ['branch', '-d', name])
  return name
}

/**
 * Sync remote-tracking refs: fetch every remote and prune tracking branches
 * the remotes no longer carry. Pure metadata — the working tree, local
 * branches, and the current checkout are untouched.
 * @param exec - executor seam.
 * @param repoRoot - any directory inside the repository (fetch is repository-wide).
 */
export async function fetchAll(exec: Exec, repoRoot: string): Promise<void> {
  await git(exec, repoRoot, ['fetch', '--all', '--prune'], FETCH_TIMEOUT_MS)
}

/** Outcome of {@link updateBranch}: the branch touched and whether it moved. */
export interface UpdateOutcome {
  branch: string
  updated: boolean
}

/**
 * Update the CURRENT checkout: fetch every remote, then fast-forward the
 * branch checked out by `cwd` to its upstream (`@{u}`). Deliberately
 * `--ff-only`: a diverged local branch refuses rather than silently
 * rebase/merge, and uncommitted working-tree changes are git's own call to
 * reject. Runs at the queried directory's own toplevel.
 * @param exec - executor seam.
 * @param cwd - directory whose checked-out branch is updated.
 * @returns the branch name and whether HEAD actually moved.
 */
export async function updateBranch(exec: Exec, cwd: string): Promise<UpdateOutcome> {
  await fetchAll(exec, cwd)
  const before = (await git(exec, cwd, ['rev-parse', 'HEAD'])).trim()
  await git(exec, cwd, ['merge', '--ff-only', '@{u}'])
  const after = (await git(exec, cwd, ['rev-parse', 'HEAD'])).trim()
  const branch = (await gitMaybe(exec, cwd, ['branch', '--show-current']))?.trim() ?? ''
  return { branch, updated: before !== after }
}

/** Outcome of {@link pushBranch}: the branch touched and whether it moved. */
export interface PushOutcome {
  branch: string
  pushed: boolean
}

/**
 * Push the branch checked out by `cwd` to its upstream (`@{u}`) — the
 * counterpart of {@link updateBranch}. Deliberately a bare `git push`: the
 * branch must already have an upstream (git's own message when it has none),
 * and `--force` is never passed — a diverged remote refuses rather than
 * losing commits. Runs at the queried directory's own toplevel.
 * @param exec - executor seam.
 * @param cwd - directory whose checked-out branch is pushed.
 * @returns the branch and whether the remote-tracking ref changed.
 */
export async function pushBranch(exec: Exec, cwd: string): Promise<PushOutcome> {
  const branch = (await gitMaybe(exec, cwd, ['branch', '--show-current']))?.trim() ?? ''
  const before = await gitMaybe(exec, cwd, ['rev-parse', '@{u}'])
  await git(exec, cwd, ['push'], PUSH_TIMEOUT_MS)
  if (before === undefined) return { branch, pushed: false }
  const after = await gitMaybe(exec, cwd, ['rev-parse', '@{u}'])
  return { branch, pushed: after !== undefined && before.trim() !== after.trim() }
}

/** Guard for route inputs: a non-empty absolute directory path. */
export function isAbsoluteDir(value: string): boolean {
  return value.trim() !== '' && isAbsolute(value)
}
