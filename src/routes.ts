/**
 * Route logic as pure functions: query/body in, status+body out. The HTTP
 * shell (index.ts) owns req/res mechanics; everything testable lives here.
 */

import { mkdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  addWorktree, addWorktreeCutout, appendWorktreeExclude, createBranch, cutoutBranchName, deleteBranch,
  fetchAll, fsDirExists, fsExcludeSeams, GitError, inspectWorktree, isAbsoluteDir, probeRepo, pushBranch,
  removeWorktree, renameBranch, switchBranch, updateBranch,
  type DirExists, type Exec, type ExcludeSeams,
} from './git.js'
import { sanitizeBranchDir } from './normalize.js'
import type {
  CreateBranchBody, CreateBranchResult, CreateWorktreeBody, CreateWorktreeResult, DeleteBranchBody,
  DeleteBranchResult, FetchBody, FetchResult, InspectWorktreeBody, InspectWorktreeResult, PathExistsResult,
  PushBody, PushResult, RemoveWorktreeBody, RemoveWorktreeResult, RenameBranchBody, RenameBranchResult,
  RepoStatus, RouteError, SwitchBody, SwitchResult, UpdateBody, UpdateResult,
} from './wire.js'

/** Everything the handlers need from the host half. */
export interface RouteDeps {
  exec: Exec
  /** Worktree-registration existence seam (tests substitute). */
  dirExists?: DirExists
  /** Local-ignore write seams (tests substitute). */
  excludeSeams?: ExcludeSeams
  /** Recursive mkdir seam (fs.mkdir recursive); tests substitute. */
  mkdirRecursive?: (path: string) => Promise<void>
  /** Directory probe seam over fs.stat (true = exists AND is a directory). */
  statDirectory?: (path: string) => Promise<boolean>
}

/** Real fs-backed directory probe: exists and is a directory. */
export async function fsStatDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

/** Real fs-backed recursive mkdir. */
export async function fsMkdirRecursive(path: string): Promise<void> {
  await mkdir(path, { recursive: true })
}

/** The project-internal layout directory name every repository uses. */
const PROJECT_LAYOUT_DIR = join('.dsh', 'gitworktree')

/** Upper bound on paths one /exists request accepts. */
const GROUP_PATHS_LIMIT = 256

/** Create the layout root through the deps seam (tests substitute a no-op). */
function mkdirSlot(deps: RouteDeps, layoutRoot: string): Promise<void> {
  const mkdirRecursive = deps.mkdirRecursive ?? fsMkdirRecursive
  return mkdirRecursive(layoutRoot)
}

/** One route outcome: HTTP status plus the JSON body. */
export interface RouteOutcome {
  status: number
  body: RepoStatus | CreateWorktreeResult | InspectWorktreeResult | RemoveWorktreeResult | PathExistsResult
    | SwitchResult | CreateBranchResult | RenameBranchResult | DeleteBranchResult | FetchResult | UpdateResult
    | PushResult | RouteError
}

/** Uniform failure envelope. */
function fail(status: number, error: string): RouteOutcome {
  return { status, body: { error } }
}

/** Validate a JSON body object with exactly the expected keys. */
function readBody<T>(
  body: unknown,
  keys: readonly (keyof T & string)[],
  booleanKeys: readonly (keyof T & string)[] = [],
  optionalKeys: readonly (keyof T & string)[] = [],
): T | RouteOutcome {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return fail(400, 'request body must be a JSON object')
  const record = body as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (!keys.includes(key as keyof T & string) && !booleanKeys.includes(key as keyof T & string) && !optionalKeys.includes(key as keyof T & string)) {
      return fail(400, `unknown body key "${key}"`)
    }
  }
  for (const key of keys) {
    if (typeof record[key] !== 'string') return fail(400, `body key "${key}" must be a string`)
  }
  for (const key of booleanKeys) {
    if (record[key] !== undefined && typeof record[key] !== 'boolean') {
      return fail(400, `body key "${key}" must be a boolean`)
    }
  }
  for (const key of optionalKeys) {
    if (record[key] !== undefined && typeof record[key] !== 'string') {
      return fail(400, `body key "${key}" must be a string`)
    }
  }
  return record as T
}

/** Discriminator: a RouteOutcome carries the `status`/`body` pair no request body has. */
function isOutcome(value: unknown): value is RouteOutcome {
  return typeof value === 'object' && value !== null && 'status' in value && 'body' in value
}

/** Map one git failure to a 400 envelope carrying git's own explanation. */
function gitFailure(error: GitError): RouteOutcome {
  return fail(400, error.stderr.trim() !== '' ? error.stderr.trim() : error.message)
}

/**
 * GET /status — repository facts for one directory: the checked-out branch
 * and the branch table (local branches with upstream divergence, plus
 * remote-only branches). Non-repositories answer `{ repo: false }`.
 * @param deps - host dependencies.
 * @param path - absolute workspace directory from the query string.
 */
export async function handleStatus(deps: RouteDeps, path: string | undefined): Promise<RouteOutcome> {
  if (path === undefined || !isAbsoluteDir(path)) return fail(400, 'query parameter "path" must be an absolute directory')
  const facts = await probeRepo(deps.exec, path, deps.dirExists)
  if (facts === undefined) return { status: 200, body: { repo: false } }
  return {
    status: 200,
    body: {
      repo: true,
      repoName: facts.repoName,
      repoRoot: facts.repoRoot,
      main: facts.main,
      currentBranch: facts.currentBranch,
      branches: facts.branches,
      worktrees: facts.worktrees,
    },
  }
}

/**
 * POST /worktree — create or reuse the worktree for a branch, then report the
 * directory so the client can register it as a workspace. The worktree lands
 * at `<repo>/.dsh/gitworktree/<branch>`; an existing registration for the
 * branch ANYWHERE is reused first. With `cutout: true` the branch is the
 * CURRENT checkout (occupied by its worktree, so git refuses to add it): a new
 * branch is cut out of it (`<branch>-wt`, first free `-wt<N>` suffix) and
 * isolated in the fresh worktree instead.
 * @param deps - host dependencies.
 * @param body - parsed request body.
 */
export async function handleCreateWorktree(deps: RouteDeps, body: unknown): Promise<RouteOutcome> {
  const parsed = readBody<CreateWorktreeBody>(body, ['repoPath', 'branch'], ['cutout'], ['name'])
  if (isOutcome(parsed)) return parsed
  const { repoPath, branch, cutout, name } = parsed
  if (!isAbsoluteDir(repoPath)) return fail(400, '"repoPath" must be an absolute directory')
  if (branch.trim() === '') return fail(400, '"branch" must be non-empty')
  try {
    const facts = await probeRepo(deps.exec, repoPath, deps.dirExists)
    if (facts === undefined) return fail(400, `"${repoPath}" is not inside a git repository`)
    // Local-ignore first, creation second: the rule is harmless when the
    // creation later fails, while the reverse order leaves a created worktree
    // visible as untracked when the write fails. A write failure never blocks
    // creation; it rides the successful response as `excludeWarning`.
    const excludeWarning = await appendWorktreeExclude(deps.excludeSeams ?? fsExcludeSeams, facts.repoRoot)
    const warnings = excludeWarning === undefined ? {} : { excludeWarning }
    const layoutRoot = join(facts.repoRoot, PROJECT_LAYOUT_DIR)
    if (cutout === true) {
      const custom = name?.trim()
      if (custom !== undefined && custom !== '') {
        if (custom.startsWith('-')) return fail(400, '"name" must not start with "-"')
        const target = join(layoutRoot, sanitizeBranchDir(custom))
        await mkdirSlot(deps, layoutRoot)
        await addWorktreeCutout(deps.exec, facts.repoRoot, branch, custom, target)
        return { status: 200, body: { path: target, created: true, ...warnings } }
      }
      // The new branch name must be known before the folder name can be
      // computed; it must be free in BOTH the branch table and the storage
      // folder. The suffix walk probes the folder too.
      const dirExists = deps.dirExists ?? fsDirExists
      const newBranch = await cutoutBranchName(deps.exec, facts.repoRoot, branch, (candidate) =>
        dirExists(join(layoutRoot, sanitizeBranchDir(candidate))),
      )
      const target = join(layoutRoot, sanitizeBranchDir(newBranch))
      await mkdirSlot(deps, layoutRoot)
      await addWorktreeCutout(deps.exec, facts.repoRoot, branch, newBranch, target)
      return { status: 200, body: { path: target, created: true, ...warnings } }
    }
    const target = join(layoutRoot, sanitizeBranchDir(branch))
    await mkdirSlot(deps, layoutRoot)
    const result = await addWorktree(deps.exec, facts.repoRoot, branch, target, deps.dirExists)
    return { status: 200, body: { ...result, ...warnings } }
  } catch (error) {
    if (error instanceof GitError) return gitFailure(error)
    return fail(500, error instanceof Error ? error.message : String(error))
  }
}

/**
 * POST /inspect — pre-delete facts for one worktree directory: uncommitted
 * file count and commits ahead of upstream (informational).
 * @param deps - host dependencies.
 * @param body - parsed request body: `{ path }`.
 */
export async function handleInspectWorktree(deps: RouteDeps, body: unknown): Promise<RouteOutcome> {
  const parsed = readBody<InspectWorktreeBody>(body, ['path'])
  if (isOutcome(parsed)) return parsed
  const { path } = parsed
  if (!isAbsoluteDir(path)) return fail(400, '"path" must be an absolute directory')
  try {
    const facts = await probeRepo(deps.exec, path, deps.dirExists)
    if (facts === undefined) return fail(400, `"${path}" is not inside a git repository`)
    const inspected = await inspectWorktree(deps.exec, path)
    const result: InspectWorktreeResult = { dirty: inspected.dirty, ...inspected.ahead === undefined ? {} : { ahead: inspected.ahead } }
    return { status: 200, body: result }
  } catch (error) {
    if (error instanceof GitError) return gitFailure(error)
    return fail(500, error instanceof Error ? error.message : String(error))
  }
}

/**
 * POST /remove — delete one linked worktree: git's registration plus the
 * folder in one stroke (`worktree remove`, `--force` past uncommitted changes
 * the confirm dialog already showed). DSH-side cleanup (archiving the
 * workspace's sessions, dropping the registration) is the browser's follow-up.
 * @param deps - host dependencies.
 * @param body - parsed request body: `{ path, force? }`.
 */
export async function handleRemoveWorktree(deps: RouteDeps, body: unknown): Promise<RouteOutcome> {
  const parsed = readBody<RemoveWorktreeBody>(body, ['path'], ['force'])
  if (isOutcome(parsed)) return parsed
  const { path, force } = parsed
  if (!isAbsoluteDir(path)) return fail(400, '"path" must be an absolute directory')
  try {
    const facts = await probeRepo(deps.exec, path, deps.dirExists)
    if (facts === undefined) return fail(400, `"${path}" is not inside a git repository`)
    const result = await removeWorktree(deps.exec, facts.repoRoot, path, force === true, deps.dirExists)
    return { status: 200, body: result }
  } catch (error) {
    if (error instanceof GitError) return gitFailure(error)
    return fail(500, error instanceof Error ? error.message : String(error))
  }
}

/**
 * POST /exists — batch directory-existence probe over plain fs (no git): true
 * per path that exists AND is a directory.
 * @param deps - host dependencies.
 * @param body - parsed request body: `{ paths }`.
 */
export async function handlePathExists(deps: RouteDeps, body: unknown): Promise<RouteOutcome> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return fail(400, 'request body must be a JSON object')
  const paths = (body as Record<string, unknown>).paths
  if (!Array.isArray(paths)) return fail(400, 'body key "paths" must be an array of absolute directories')
  const unknownKeys = Object.keys(body as Record<string, unknown>).filter(key => key !== 'paths')
  if (unknownKeys.length > 0) return fail(400, `unknown body key "${unknownKeys[0]}"`)
  const distinct: string[] = []
  for (const candidate of paths) {
    if (typeof candidate !== 'string' || !isAbsoluteDir(candidate)) return fail(400, 'body key "paths" must be an array of absolute directories')
    if (!distinct.includes(candidate)) distinct.push(candidate)
  }
  if (distinct.length > GROUP_PATHS_LIMIT) return fail(400, `body key "paths" accepts at most ${String(GROUP_PATHS_LIMIT)} distinct directories`)
  const statDirectory = deps.statDirectory ?? fsStatDirectory
  const exists: PathExistsResult['exists'] = {}
  await Promise.all(distinct.map(async (path) => {
    // One bad path must not sink the batch: a probe that throws reads as
    // "not a directory".
    exists[path] = await statDirectory(path).catch(() => false)
  }))
  return { status: 200, body: { exists } }
}

/**
 * POST /switch — in-place branch switch of the QUERIED directory's own
 * checkout. A remote display name relies on git's dwim tracking twin.
 * @param deps - host dependencies.
 * @param body - parsed request body.
 */
export async function handleSwitch(deps: RouteDeps, body: unknown): Promise<RouteOutcome> {
  const parsed = readBody<SwitchBody>(body, ['repoPath', 'branch'])
  if (isOutcome(parsed)) return parsed
  const { repoPath, branch } = parsed
  if (!isAbsoluteDir(repoPath)) return fail(400, '"repoPath" must be an absolute directory')
  if (branch.trim() === '') return fail(400, '"branch" must be non-empty')
  try {
    const facts = await probeRepo(deps.exec, repoPath)
    if (facts === undefined) return fail(400, `"${repoPath}" is not inside a git repository`)
    const switched = await switchBranch(deps.exec, facts.toplevel, branch)
    const result: SwitchResult = { branch: switched }
    return { status: 200, body: result }
  } catch (error) {
    if (error instanceof GitError) return gitFailure(error)
    return fail(500, error instanceof Error ? error.message : String(error))
  }
}

/**
 * POST /branch — create a NEW branch. Without `from`: cut from the queried
 * directory's current checkout and check out in place. With `from` (a local
 * branch or a remote tracking ref): checked out here too when `checkout` is
 * set, created with no checkout touched otherwise.
 * @param deps - host dependencies.
 * @param body - parsed request body.
 */
export async function handleCreateBranch(deps: RouteDeps, body: unknown): Promise<RouteOutcome> {
  const parsed = readBody<CreateBranchBody>(body, ['repoPath', 'name'], ['checkout'], ['from'])
  if (isOutcome(parsed)) return parsed
  const { repoPath, name, from, checkout } = parsed
  if (!isAbsoluteDir(repoPath)) return fail(400, '"repoPath" must be an absolute directory')
  if (name.trim() === '') return fail(400, '"name" must be non-empty')
  if (name.startsWith('-')) return fail(400, '"name" must not start with "-"')
  if (from !== undefined) {
    if (from.trim() === '') return fail(400, '"from" must be non-empty when present')
    if (from.startsWith('-')) return fail(400, '"from" must not start with "-"')
  }
  try {
    const facts = await probeRepo(deps.exec, repoPath)
    if (facts === undefined) return fail(400, `"${repoPath}" is not inside a git repository`)
    const created = await createBranch(deps.exec, facts.toplevel, name, from, checkout === true)
    const result: CreateBranchResult = { branch: created }
    return { status: 200, body: result }
  } catch (error) {
    if (error instanceof GitError) return gitFailure(error)
    return fail(500, error instanceof Error ? error.message : String(error))
  }
}

/**
 * POST /branch-rename — rename a LOCAL branch (`git branch -m`). Runs at the
 * repository root: branch refs are repository-wide. Git validates the new
 * name and refuses a target that already exists.
 * @param deps - host dependencies.
 * @param body - parsed request body.
 */
export async function handleRenameBranch(deps: RouteDeps, body: unknown): Promise<RouteOutcome> {
  const parsed = readBody<RenameBranchBody>(body, ['repoPath', 'name', 'newName'])
  if (isOutcome(parsed)) return parsed
  const { repoPath, name, newName } = parsed
  if (!isAbsoluteDir(repoPath)) return fail(400, '"repoPath" must be an absolute directory')
  if (name.trim() === '') return fail(400, '"name" must be non-empty')
  if (newName.trim() === '') return fail(400, '"newName" must be non-empty')
  if (newName.startsWith('-')) return fail(400, '"newName" must not start with "-"')
  try {
    const facts = await probeRepo(deps.exec, repoPath)
    if (facts === undefined) return fail(400, `"${repoPath}" is not inside a git repository`)
    const renamed = await renameBranch(deps.exec, facts.repoRoot, name, newName)
    const result: RenameBranchResult = { branch: renamed }
    return { status: 200, body: result }
  } catch (error) {
    if (error instanceof GitError) return gitFailure(error)
    return fail(500, error instanceof Error ? error.message : String(error))
  }
}

/**
 * POST /branch-delete — delete a LOCAL branch with the SAFE form
 * (`git branch -d`). No force variant — a menu click must never discard
 * commits.
 * @param deps - host dependencies.
 * @param body - parsed request body.
 */
export async function handleDeleteBranch(deps: RouteDeps, body: unknown): Promise<RouteOutcome> {
  const parsed = readBody<DeleteBranchBody>(body, ['repoPath', 'name'])
  if (isOutcome(parsed)) return parsed
  const { repoPath, name } = parsed
  if (!isAbsoluteDir(repoPath)) return fail(400, '"repoPath" must be an absolute directory')
  if (name.trim() === '') return fail(400, '"name" must be non-empty')
  if (name.startsWith('-')) return fail(400, '"name" must not start with "-"')
  try {
    const facts = await probeRepo(deps.exec, repoPath)
    if (facts === undefined) return fail(400, `"${repoPath}" is not inside a git repository`)
    const deleted = await deleteBranch(deps.exec, facts.repoRoot, name)
    const result: DeleteBranchResult = { branch: deleted }
    return { status: 200, body: result }
  } catch (error) {
    if (error instanceof GitError) return gitFailure(error)
    return fail(500, error instanceof Error ? error.message : String(error))
  }
}

/**
 * POST /fetch — sync remote-tracking refs: fetch every remote and prune
 * tracking branches the remotes no longer carry. Pure metadata — the working
 * tree and the current checkout are untouched.
 * @param deps - host dependencies.
 * @param body - parsed request body.
 */
export async function handleFetch(deps: RouteDeps, body: unknown): Promise<RouteOutcome> {
  const parsed = readBody<FetchBody>(body, ['repoPath'])
  if (isOutcome(parsed)) return parsed
  const { repoPath } = parsed
  if (!isAbsoluteDir(repoPath)) return fail(400, '"repoPath" must be an absolute directory')
  try {
    const facts = await probeRepo(deps.exec, repoPath)
    if (facts === undefined) return fail(400, `"${repoPath}" is not inside a git repository`)
    await fetchAll(deps.exec, facts.repoRoot)
    const result: FetchResult = { remote: 'all' }
    return { status: 200, body: result }
  } catch (error) {
    if (error instanceof GitError) return gitFailure(error)
    return fail(500, error instanceof Error ? error.message : String(error))
  }
}

/**
 * POST /update — update the CURRENT checkout: fetch every remote, then
 * fast-forward the branch checked out by the queried directory to its
 * upstream. Divergence, a missing upstream, and conflicting working-tree
 * changes all surface as 400 envelopes carrying git's own explanation.
 * @param deps - host dependencies.
 * @param body - parsed request body.
 */
export async function handleUpdate(deps: RouteDeps, body: unknown): Promise<RouteOutcome> {
  const parsed = readBody<UpdateBody>(body, ['repoPath'])
  if (isOutcome(parsed)) return parsed
  const { repoPath } = parsed
  if (!isAbsoluteDir(repoPath)) return fail(400, '"repoPath" must be an absolute directory')
  try {
    const facts = await probeRepo(deps.exec, repoPath)
    if (facts === undefined) return fail(400, `"${repoPath}" is not inside a git repository`)
    const outcome = await updateBranch(deps.exec, facts.toplevel)
    const result: UpdateResult = { branch: outcome.branch, updated: outcome.updated }
    return { status: 200, body: result }
  } catch (error) {
    if (error instanceof GitError) return gitFailure(error)
    return fail(500, error instanceof Error ? error.message : String(error))
  }
}

/**
 * POST /push — push the branch checked out by the queried directory to its
 * upstream. A missing upstream and a diverged remote surface as 400
 * envelopes carrying git's own explanation; `--force` is never passed.
 * @param deps - host dependencies.
 * @param body - parsed request body.
 */
export async function handlePush(deps: RouteDeps, body: unknown): Promise<RouteOutcome> {
  const parsed = readBody<PushBody>(body, ['repoPath'])
  if (isOutcome(parsed)) return parsed
  const { repoPath } = parsed
  if (!isAbsoluteDir(repoPath)) return fail(400, '"repoPath" must be an absolute directory')
  try {
    const facts = await probeRepo(deps.exec, repoPath)
    if (facts === undefined) return fail(400, `"${repoPath}" is not inside a git repository`)
    const outcome = await pushBranch(deps.exec, facts.toplevel)
    const result: PushResult = { branch: outcome.branch, pushed: outcome.pushed }
    return { status: 200, body: result }
  } catch (error) {
    if (error instanceof GitError) return gitFailure(error)
    return fail(500, error instanceof Error ? error.message : String(error))
  }
}
