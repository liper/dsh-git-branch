import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, normalize, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Exec, ExecResult } from '../src/git.ts'
import { WORKTREE_EXCLUDE_RULE } from '../src/git.ts'
import {
  handleCreateBranch, handleCreateWorktree, handleDeleteBranch, handleFetch, handleInspectWorktree, handlePathExists,
  handleRemoveWorktree, handleRenameBranch, handleStatus, handleSwitch, handleUpdate,
  type RouteDeps,
} from '../src/routes.ts'

/** Platform-correct expectation for a scripted POSIX-shaped path. */
const p = (value: string): string => normalize(value)

/** Best-effort cleanup list (Windows file locks must not fail the suite). */
const cleanup: string[] = []

afterEach(async () => {
  while (cleanup.length > 0) {
    const dir = cleanup.pop()
    if (dir === undefined) continue
    await rm(dir, { recursive: true, force: true }).catch(() => { /* best-effort */ })
  }
})

/** Scripted executor answering each call by first-argument key match. */
function scripted(table: Record<string, Partial<ExecResult>>): Exec {
  return async (_file, args) => {
    const key = args.join(' ')
    const entry = Object.entries(table).find(([prefix]) => key === prefix || key.startsWith(prefix))
    if (entry === undefined) throw new Error(`unexpected git call: git ${key}`)
    return { code: 0, stdout: '', stderr: '', ...entry[1] }
  }
}

/** Repo facts as the git layer reports them for /repo. */
const REPO_CALLS = {
  'rev-parse --show-toplevel': { stdout: '/repo\n' },
  'rev-parse --git-common-dir': { stdout: '/repo/.git\n' },
  'branch --show-current': { stdout: 'main\n' },
  'for-each-ref refs/heads': { stdout: 'main\nfeat/x\n' },
  'for-each-ref refs/remotes': { stdout: 'origin/HEAD\norigin/main\norigin/dev\n' },
  'worktree list --porcelain': {
    stdout: 'worktree /repo\nHEAD 1\nbranch refs/heads/main\n\nworktree /root/repo/feat-x\nHEAD 2\nbranch refs/heads/feat/x\n',
  },
} satisfies Record<string, Partial<ExecResult>>

/** The same repository, but asked about from INSIDE the linked worktree: the
 * queried toplevel is the linked folder while the shared `.git` still lives
 * in the main checkout. */
const LINKED_CALLS = {
  ...REPO_CALLS,
  'rev-parse --show-toplevel': { stdout: '/root/repo/feat-x\n' },
  'branch --show-current': { stdout: 'feat/x\n' },
} satisfies Record<string, Partial<ExecResult>>

function deps(over: Partial<RouteDeps> = {}): RouteDeps {
  return {
    exec: scripted(REPO_CALLS),
    dirExists: () => true,
    // The create path's side effects default to no-ops: the scripted repo
    // lives at a fictional /repo, and a real mkdir/exclude write would
    // materialize directories on the test machine's drive root.
    mkdirRecursive: async () => {},
    excludeSeams: { readFile: async () => '', appendFile: async () => {}, mkdir: async () => {} },
    ...over,
  }
}

describe('handleStatus', () => {
  it('rejects a missing or relative path', async () => {
    expect((await handleStatus(deps(), undefined)).status).toBe(400)
    expect((await handleStatus(deps(), 'repo/sub')).status).toBe(400)
  })

  it('answers repo:false outside a repository', async () => {
    const exec = scripted({ 'rev-parse --show-toplevel': { code: 128, stderr: 'fatal: not a git repository' } })
    const outcome = await handleStatus(deps({ exec }), '/plain')
    expect(outcome).toEqual({ status: 200, body: { repo: false } })
  })

  it('answers repo facts for the main checkout', async () => {
    const outcome = await handleStatus(deps(), '/repo')
    expect(outcome.status).toBe(200)
    if (!('repo' in outcome.body) || !outcome.body.repo) throw new Error('expected repo facts')
    expect(outcome.body.repoName).toBe('repo')
    expect(outcome.body.branches.map(b => b.name)).toEqual(['main', 'feat/x', 'origin/dev'])
    expect(outcome.body.main).toBe(true)
    expect(outcome.body.worktrees.map(w => w.path)).toEqual([p('/repo'), p('/root/repo/feat-x')])
  })

  it('reports main:false when the queried directory is a linked worktree', async () => {
    const outcome = await handleStatus(deps({ exec: scripted(LINKED_CALLS) }), '/root/repo/feat-x')
    if (!('repo' in outcome.body) || !outcome.body.repo) throw new Error('expected repo facts')
    expect(outcome.body.repoRoot).toBe(resolve('/repo'))
    expect(outcome.body.main).toBe(false)
    expect(outcome.body.currentBranch).toBe('feat/x')
  })
})

describe('handleCreateWorktree', () => {
  it('rejects bodies with unknown or mistyped keys', async () => {
    expect((await handleCreateWorktree(deps(), { repoPath: '/repo', branch: 'main', extra: 1 })).status).toBe(400)
    expect((await handleCreateWorktree(deps(), { repoPath: '/repo' })).status).toBe(400)
    expect((await handleCreateWorktree(deps(), null)).status).toBe(400)
  })

  it('rejects a non-absolute repoPath or empty branch', async () => {
    expect((await handleCreateWorktree(deps(), { repoPath: 'repo', branch: 'main' })).status).toBe(400)
    expect((await handleCreateWorktree(deps(), { repoPath: '/repo', branch: '  ' })).status).toBe(400)
  })

  it('creates under the repository and reports the sanitized target', async () => {
    const calls = { ...REPO_CALLS } as Record<string, Partial<ExecResult>>
    calls['worktree add'] = {}
    const outcome = await handleCreateWorktree(
      deps({ exec: scripted(calls) }),
      { repoPath: '/repo', branch: 'origin/dev' },
    )
    expect(outcome).toEqual({ status: 200, body: { path: join(resolve('/repo'), '.dsh', 'gitworktree', 'origin-dev'), created: true } })
  })

  it('reports reuse when the worktree already exists', async () => {
    const outcome = await handleCreateWorktree(deps(), { repoPath: '/repo', branch: 'feat/x' })
    expect(outcome).toEqual({ status: 200, body: { path: p('/root/repo/feat-x'), created: false } })
  })

  it('maps a git failure to an error envelope', async () => {
    const calls = { ...REPO_CALLS } as Record<string, Partial<ExecResult>>
    calls['worktree add'] = { code: 128, stderr: 'fatal: invalid reference' }
    // The branch must exist locally AND hold no worktree for the failure to
    // land IN `worktree add` (occupied branches take the reuse path, an
    // unknown name is refused earlier inside resolveBranch).
    calls['worktree list --porcelain'] = { stdout: 'worktree /repo\nHEAD 1\nbranch refs/heads/main\n' }
    const outcome = await handleCreateWorktree(deps({ exec: scripted(calls) }), { repoPath: '/repo', branch: 'feat/x' })
    expect(outcome.status).toBe(400)
    if (!('error' in outcome.body)) throw new Error('expected error body')
    expect(outcome.body.error).toContain('fatal')
  })

  it('maps an unresolvable branch name to a 400 envelope', async () => {
    // 'dev' exists in no namespace here: resolveBranch refuses it before any
    // `worktree add`, and the synthetic `branch "dev" not found` stderr (the
    // `branch "` shape gitFailure matches) is caller misuse (400).
    const outcome = await handleCreateWorktree(deps(), { repoPath: '/repo', branch: 'dev' })
    expect(outcome.status).toBe(400)
    if (!('error' in outcome.body)) throw new Error('expected error body')
    expect(outcome.body.error).toContain('not found')
  })

  it('cuts a new branch out of the current one into the sanitized target', async () => {
    const calls = { ...REPO_CALLS } as Record<string, Partial<ExecResult>>
    calls['worktree add'] = {}
    const outcome = await handleCreateWorktree(
      deps({ exec: scripted(calls), dirExists: () => false }),
      { repoPath: '/repo', branch: 'main', cutout: true },
    )
    expect(outcome).toEqual({ status: 200, body: { path: join(resolve('/repo'), '.dsh', 'gitworktree', 'main-wt'), created: true } })
  })

  it('suffixes the cutout branch past an existing -wt name', async () => {
    const calls = { ...REPO_CALLS } as Record<string, Partial<ExecResult>>
    calls['for-each-ref refs/heads'] = { stdout: 'main\nmain-wt\nfeat/x\n' }
    calls['worktree add'] = {}
    const outcome = await handleCreateWorktree(
      deps({ exec: scripted(calls), dirExists: () => false }),
      { repoPath: '/repo', branch: 'main', cutout: true },
    )
    expect(outcome).toEqual({ status: 200, body: { path: join(resolve('/repo'), '.dsh', 'gitworktree', 'main-wt2'), created: true } })
  })

  it('skips a cutout name whose storage folder lingers on disk', async () => {
    const calls = { ...REPO_CALLS } as Record<string, Partial<ExecResult>>
    calls['worktree add'] = {}
    const stale = join(resolve('/repo'), '.dsh', 'gitworktree', 'main-wt')
    const outcome = await handleCreateWorktree(
      deps({
        exec: scripted(calls),
        // `main-wt` is branch-free, but its folder survived a manual branch
        // deletion — the cutout must move past it instead of failing add.
        dirExists: path => path === stale,
      }),
      { repoPath: '/repo', branch: 'main', cutout: true },
    )
    expect(outcome).toEqual({ status: 200, body: { path: join(resolve('/repo'), '.dsh', 'gitworktree', 'main-wt2'), created: true } })
  })

  it('cuts out with an explicit custom branch name', async () => {
    const calls = { ...REPO_CALLS } as Record<string, Partial<ExecResult>>
    calls['worktree add'] = {}
    const outcome = await handleCreateWorktree(
      deps({ exec: scripted(calls) }),
      { repoPath: '/repo', branch: 'main', cutout: true, name: 'feat-x' },
    )
    expect(outcome).toEqual({ status: 200, body: { path: join(resolve('/repo'), '.dsh', 'gitworktree', 'feat-x'), created: true } })
  })

  it('writes the ignore rule before the creation, idempotently', async () => {
    const order: string[] = []
    const calls = { ...REPO_CALLS, 'worktree add': {} } as Record<string, Partial<ExecResult>>
    const outcome = await handleCreateWorktree(
      deps({
        exec: async (file, args, options) => {
          if (args.join(' ').startsWith('worktree add')) order.push('add')
          return scripted(calls)(file, args, options)
        },
        excludeSeams: {
          // The rule is already there: no append, the creation proceeds.
          readFile: async () => `# my rules\n${WORKTREE_EXCLUDE_RULE}\n`,
          appendFile: async () => { order.push('exclude') },
          mkdir: async () => {},
        },
      }),
      { repoPath: '/repo', branch: 'origin/dev' },
    )
    expect(outcome.status).toBe(200)
    if (outcome.status !== 200 || !('path' in outcome.body)) throw new Error('expected a creation body')
    if ('excludeWarning' in outcome.body && outcome.body.excludeWarning !== undefined) throw new Error('expected no excludeWarning')
    expect(order).toEqual(['add'])
  })

  it('rides a failed exclude write on the response without blocking the creation', async () => {
    const calls = { ...REPO_CALLS, 'worktree add': {} } as Record<string, Partial<ExecResult>>
    const outcome = await handleCreateWorktree(
      deps({
        exec: scripted(calls),
        excludeSeams: {
          readFile: async () => { throw new Error('EACCES: permission denied') },
          appendFile: async () => {},
          mkdir: async () => {},
        },
      }),
      { repoPath: '/repo', branch: 'origin/dev' },
    )
    expect(outcome.status).toBe(200)
    if (outcome.status !== 200 || !('path' in outcome.body)) throw new Error('expected a creation body')
    expect(outcome.body.created).toBe(true)
    if (!('excludeWarning' in outcome.body) || outcome.body.excludeWarning === undefined) throw new Error('expected an excludeWarning')
    expect(outcome.body.excludeWarning).toContain('EACCES')
  })

  it('rejects a cutout name riding the command line as a flag', async () => {
    const outcome = await handleCreateWorktree(
      deps(),
      { repoPath: '/repo', branch: 'main', cutout: true, name: '-feat' },
    )
    expect(outcome.status).toBe(400)
    if (!('error' in outcome.body)) throw new Error('expected error body')
    expect(outcome.body.error).toContain('-')
  })

  it('rejects a non-string cutout name', async () => {
    const outcome = await handleCreateWorktree(
      deps(),
      { repoPath: '/repo', branch: 'main', cutout: true, name: 7 },
    )
    expect(outcome.status).toBe(400)
    if (!('error' in outcome.body)) throw new Error('expected error body')
    expect(outcome.body.error).toContain('string')
  })

  it('maps an explicit cutout name colliding with an existing branch to a 400 envelope', async () => {
    const calls = {
      ...REPO_CALLS,
      'worktree add': { code: 128, stderr: "fatal: a branch named 'feat-x' already exists\n" },
    } as Record<string, Partial<ExecResult>>
    const outcome = await handleCreateWorktree(
      deps({ exec: scripted(calls) }),
      { repoPath: '/repo', branch: 'main', cutout: true, name: 'feat-x' },
    )
    expect(outcome.status).toBe(400)
    if (!('error' in outcome.body)) throw new Error('expected error body')
    expect(outcome.body.error).toContain('already exists')
  })

  it('rejects a non-boolean cutout key', async () => {
    const outcome = await handleCreateWorktree(deps(), { repoPath: '/repo', branch: 'main', cutout: 1 })
    expect(outcome.status).toBe(400)
    if (!('error' in outcome.body)) throw new Error('expected error body')
    expect(outcome.body.error).toContain('boolean')
  })
})

describe('handleSwitch', () => {
  it('switches and reports the resolved local branch', async () => {
    const calls = { ...REPO_CALLS, 'switch dev': {} } as Record<string, Partial<ExecResult>>
    const outcome = await handleSwitch(deps({ exec: scripted(calls) }), { repoPath: '/repo', branch: 'origin/dev' })
    expect(outcome).toEqual({ status: 200, body: { branch: 'dev' } })
  })

  it('rejects unknown body keys', async () => {
    expect((await handleSwitch(deps(), { repoPath: '/repo', branch: 'main', why: true })).status).toBe(400)
  })

  it('switches the session\u2019s own worktree, not the main checkout', async () => {
    // The probe and `git switch` must both run inside the linked worktree;
    // the old repoRoot target would have switched /repo instead. Every
    // call is recorded, so the assertion can name the cwd it ran in.
    const calls: Array<{ args: string[]; cwd: string }> = []
    // `dev` must exist in the branch list the linked worktree's probe reads:
    // resolveBranch refuses an unknown name before any `git switch` runs.
    const table = {
      ...LINKED_CALLS,
      'for-each-ref refs/heads': { stdout: 'main\nfeat/x\ndev\n' },
      'switch dev': {},
    } as Record<string, Partial<ExecResult>>
    const exec: Exec = async (_file, args, options) => {
      calls.push({ args, cwd: options.cwd })
      const key = args.join(' ')
      const entry = Object.entries(table).find(([prefix]) => key === prefix || key.startsWith(prefix))
      if (entry === undefined) throw new Error(`unexpected git call: git ${key}`)
      return { code: 0, stdout: '', stderr: '', ...entry[1] }
    }
    const outcome = await handleSwitch(deps({ exec }), { repoPath: '/root/repo/feat-x', branch: 'dev' })
    expect(outcome).toEqual({ status: 200, body: { branch: 'dev' } })
    const switching = calls.filter(call => call.args.join(' ') === 'switch dev')
    // Compare the tail segments only: the git layer hands git a
    // platform-native path (drive letter and all on Windows), while what
    // the test must pin is WHICH checkout moved — feat-x, never /repo.
    expect(switching).toHaveLength(1)
    expect(normalize(switching[0]?.cwd ?? '').replace(/\\/g, '/').endsWith('root/repo/feat-x')).toBe(true)
  })
})

describe('handleCreateBranch', () => {
  it('creates from the current checkout and reports the name', async () => {
    const calls = { ...REPO_CALLS, 'switch -c feat/x': {} } as Record<string, Partial<ExecResult>>
    const outcome = await handleCreateBranch(deps({ exec: scripted(calls) }), { repoPath: '/repo', name: 'feat/x' })
    expect(outcome).toEqual({ status: 200, body: { branch: 'feat/x' } })
  })

  it('creates at an explicit start point without touching the checkout', async () => {
    const calls = { ...REPO_CALLS, 'branch dev origin/main': {} } as Record<string, Partial<ExecResult>>
    const outcome = await handleCreateBranch(deps({ exec: scripted(calls) }), { repoPath: '/repo', name: 'dev', from: 'origin/main' })
    expect(outcome).toEqual({ status: 200, body: { branch: 'dev' } })
  })

  it('creates at a start point and checks it out when checkout is set', async () => {
    const calls = { ...REPO_CALLS, 'switch -c dev origin/main': {} } as Record<string, Partial<ExecResult>>
    const outcome = await handleCreateBranch(deps({ exec: scripted(calls) }), { repoPath: '/repo', name: 'dev', from: 'origin/main', checkout: true })
    expect(outcome).toEqual({ status: 200, body: { branch: 'dev' } })
  })

  it('rejects unknown body keys', async () => {
    expect((await handleCreateBranch(deps(), { repoPath: '/repo', name: 'dev', bases: 'main' })).status).toBe(400)
    expect((await handleCreateBranch(deps(), null)).status).toBe(400)
  })

  it('rejects a leading-dash or empty start point before it can ride the command line', async () => {
    expect((await handleCreateBranch(deps(), { repoPath: '/repo', name: 'dev', from: '-main' })).status).toBe(400)
    expect((await handleCreateBranch(deps(), { repoPath: '/repo', name: 'dev', from: '  ' })).status).toBe(400)
  })

  it('rejects a non-absolute repoPath or empty name', async () => {
    expect((await handleCreateBranch(deps(), { repoPath: 'repo', name: 'dev' })).status).toBe(400)
    expect((await handleCreateBranch(deps(), { repoPath: '/repo', name: '  ' })).status).toBe(400)
  })

  it('rejects a leading dash before it can ride the command line as a flag', async () => {
    const outcome = await handleCreateBranch(deps(), { repoPath: '/repo', name: '-feat' })
    expect(outcome.status).toBe(400)
    if (!('error' in outcome.body)) throw new Error('expected error body')
    expect(outcome.body.error).toContain('-')
  })

  it('rejects a directory outside any repository', async () => {
    const exec = scripted({ 'rev-parse --show-toplevel': { code: 128, stderr: 'fatal: not a git repository' } })
    const outcome = await handleCreateBranch(deps({ exec }), { repoPath: '/plain', name: 'dev' })
    expect(outcome.status).toBe(400)
    if (!('error' in outcome.body)) throw new Error('expected error body')
    expect(outcome.body.error).toContain('not inside a git repository')
  })

  it('maps a git refusal of the name to a 400 envelope', async () => {
    const calls = {
      ...REPO_CALLS,
      'switch -c bad..name': { code: 128, stderr: "fatal: 'bad..name' is not a valid branch name\n" },
    } as Record<string, Partial<ExecResult>>
    const outcome = await handleCreateBranch(deps({ exec: scripted(calls) }), { repoPath: '/repo', name: 'bad..name' })
    expect(outcome.status).toBe(400)
    if (!('error' in outcome.body)) throw new Error('expected error body')
    expect(outcome.body.error).toContain('not a valid branch name')
  })

  it('maps a duplicate branch name to a 400 envelope', async () => {
    const calls = {
      ...REPO_CALLS,
      'switch -c main': { code: 128, stderr: "fatal: a branch named 'main' already exists\n" },
    } as Record<string, Partial<ExecResult>>
    const outcome = await handleCreateBranch(deps({ exec: scripted(calls) }), { repoPath: '/repo', name: 'main' })
    expect(outcome.status).toBe(400)
    if (!('error' in outcome.body)) throw new Error('expected error body')
    expect(outcome.body.error).toContain('already exists')
  })
})

describe('handleRenameBranch', () => {
  it('renames at the repository root and reports the new name', async () => {
    const calls = { ...REPO_CALLS, 'branch -m feat/x feat/y': {} } as Record<string, Partial<ExecResult>>
    const outcome = await handleRenameBranch(deps({ exec: scripted(calls) }), { repoPath: '/repo', name: 'feat/x', newName: 'feat/y' })
    expect(outcome).toEqual({ status: 200, body: { branch: 'feat/y' } })
  })

  it('rejects unknown body keys, a non-absolute repoPath, and an empty name', async () => {
    expect((await handleRenameBranch(deps(), { repoPath: '/repo', name: 'feat/x', newName: 'feat/y', force: true })).status).toBe(400)
    expect((await handleRenameBranch(deps(), { repoPath: 'repo', name: 'feat/x', newName: 'feat/y' })).status).toBe(400)
    expect((await handleRenameBranch(deps(), { repoPath: '/repo', name: 'feat/x', newName: '  ' })).status).toBe(400)
  })

  it('rejects a leading dash in the new name before it can ride the command line', async () => {
    const outcome = await handleRenameBranch(deps(), { repoPath: '/repo', name: 'feat/x', newName: '-feat' })
    expect(outcome.status).toBe(400)
  })

  it('maps a duplicate target to a 400 envelope', async () => {
    const calls = {
      ...REPO_CALLS,
      'branch -m feat/x main': { code: 128, stderr: "fatal: a branch named 'main' already exists\n" },
    } as Record<string, Partial<ExecResult>>
    const outcome = await handleRenameBranch(deps({ exec: scripted(calls) }), { repoPath: '/repo', name: 'feat/x', newName: 'main' })
    expect(outcome.status).toBe(400)
    if (!('error' in outcome.body)) throw new Error('expected error body')
    expect(outcome.body.error).toContain('already exists')
  })
})

describe('handleDeleteBranch', () => {
  it('deletes with the safe -d form and reports the name', async () => {
    const calls = { ...REPO_CALLS, 'branch -d feat/x': {} } as Record<string, Partial<ExecResult>>
    const outcome = await handleDeleteBranch(deps({ exec: scripted(calls) }), { repoPath: '/repo', name: 'feat/x' })
    expect(outcome).toEqual({ status: 200, body: { branch: 'feat/x' } })
  })

  it('rejects unknown body keys, a non-absolute repoPath, and an empty name', async () => {
    expect((await handleDeleteBranch(deps(), { repoPath: '/repo', name: 'feat/x', force: true })).status).toBe(400)
    expect((await handleDeleteBranch(deps(), { repoPath: 'repo', name: 'feat/x' })).status).toBe(400)
    expect((await handleDeleteBranch(deps(), { repoPath: '/repo', name: '  ' })).status).toBe(400)
  })

  it('rejects a leading dash before it can ride the command line as a flag', async () => {
    const outcome = await handleDeleteBranch(deps(), { repoPath: '/repo', name: '-feat' })
    expect(outcome.status).toBe(400)
  })

  it('maps deletion refusals (unmerged, checked out) to a 400 envelope', async () => {
    const unmerged = {
      ...REPO_CALLS,
      'branch -d feat/x': { code: 1, stderr: "error: the branch 'feat/x' is not fully merged.\n" },
    } as Record<string, Partial<ExecResult>>
    const occupied = {
      ...REPO_CALLS,
      'branch -d main': { code: 1, stderr: "error: Cannot delete branch 'main' checked out at '/repo'\n" },
    } as Record<string, Partial<ExecResult>>
    const first = await handleDeleteBranch(deps({ exec: scripted(unmerged) }), { repoPath: '/repo', name: 'feat/x' })
    const second = await handleDeleteBranch(deps({ exec: scripted(occupied) }), { repoPath: '/repo', name: 'main' })
    expect(first.status).toBe(400)
    expect(second.status).toBe(400)
    if (!('error' in first.body) || !('error' in second.body)) throw new Error('expected error bodies')
    expect(first.body.error).toContain('not fully merged')
    expect(second.body.error).toContain('Cannot delete branch')
  })
})

describe('handleFetch', () => {
  it('fetches every remote and reports the coverage', async () => {
    const calls = { ...REPO_CALLS, 'fetch --all --prune': {} } as Record<string, Partial<ExecResult>>
    const outcome = await handleFetch(deps({ exec: scripted(calls) }), { repoPath: '/repo' })
    expect(outcome).toEqual({ status: 200, body: { remote: 'all' } })
  })

  it('rejects unknown body keys and a non-absolute repoPath', async () => {
    expect((await handleFetch(deps(), { repoPath: '/repo', branch: 'main' })).status).toBe(400)
    expect((await handleFetch(deps(), { repoPath: 'repo' })).status).toBe(400)
  })

  it('rejects a directory outside any repository', async () => {
    const exec = scripted({ 'rev-parse --show-toplevel': { code: 128, stderr: 'fatal: not a git repository' } })
    const outcome = await handleFetch(deps({ exec }), { repoPath: '/plain' })
    expect(outcome.status).toBe(400)
    if (!('error' in outcome.body)) throw new Error('expected error body')
    expect(outcome.body.error).toContain('not inside a git repository')
  })

  it('maps a network failure to an error envelope', async () => {
    const calls = {
      ...REPO_CALLS,
      'fetch --all --prune': { code: 128, stderr: 'fatal: unable to access: Could not resolve host\n' },
    } as Record<string, Partial<ExecResult>>
    const outcome = await handleFetch(deps({ exec: scripted(calls) }), { repoPath: '/repo' })
    expect(outcome.status).toBe(400)
    if (!('error' in outcome.body)) throw new Error('expected error body')
    expect(outcome.body.error).toContain('Could not resolve host')
  })

  it('maps a vanished remote to the error envelope', async () => {
    const calls = {
      ...REPO_CALLS,
      'fetch --all --prune': { code: 128, stderr: "fatal: unable to access 'https://x/': Repository 'gone' not found\n" },
    } as Record<string, Partial<ExecResult>>
    const outcome = await handleFetch(deps({ exec: scripted(calls) }), { repoPath: '/repo' })
    expect(outcome.status).toBe(400)
    if (!('error' in outcome.body)) throw new Error('expected error body')
    expect(outcome.body.error).toContain("Repository 'gone' not found")
  })
})

describe('handleUpdate', () => {
  it('fetches and fast-forwards the checked-out branch', async () => {
    const calls = {
      ...REPO_CALLS,
      'fetch --all --prune': {},
      'rev-parse HEAD': { stdout: 'aaa111\n' },
      'merge --ff-only @{u}': { stdout: 'Updating aaa111..bbb222\nFast-forward\n' },
      'branch --show-current': { stdout: 'main\n' },
    } as Record<string, Partial<ExecResult>>
    // rev-parse HEAD runs twice (before/after); the prefix matcher answers
    // both with the LAST scripted entry for the key — evolve it per call.
    let at = 0
    const evolving = scripted(calls)
    const exec: typeof evolving = async (file, args, options) => {
      if (args.join(' ') === 'rev-parse HEAD') {
        at += 1
        calls['rev-parse HEAD'] = { stdout: at === 1 ? 'aaa111\n' : 'bbb222\n' }
      }
      return evolving(file, args, options)
    }
    const outcome = await handleUpdate(deps({ exec }), { repoPath: '/repo' })
    expect(outcome).toEqual({ status: 200, body: { branch: 'main', updated: true } })
  })

  it('updates the worktree the session sits in, not the main checkout', async () => {
    const calls = {
      ...LINKED_CALLS,
      'fetch --all --prune': {},
      'rev-parse HEAD': { stdout: 'aaa111\n' },
      'merge --ff-only @{u}': { stdout: 'Already up to date.\n' },
    } as Record<string, Partial<ExecResult>>
    const base = scripted(calls)
    const seen: { args: string; cwd: string }[] = []
    const exec: Exec = async (file, args, options) => {
      seen.push({ args: args.join(' '), cwd: options.cwd })
      return base(file, args, options)
    }
    const outcome = await handleUpdate(deps({ exec }), { repoPath: '/root/repo/feat-x' })
    expect(outcome).toEqual({ status: 200, body: { branch: 'feat/x', updated: false } })
    /** Every cwd the one command ran with. */
    const cwdsOf = (args: string): string[] =>
      seen.filter(entry => entry.args === args).map(entry => entry.cwd)
    // The checkout-level commands run in the session's OWN worktree — the
    // same directory a session-level `git merge --ff-only` would run in by
    // hand. Rooting them at `repoRoot` fast-forwards the main checkout
    // instead, behind the user's back (regression: the repoRoot field stopped
    // naming the queried directory and nothing here noticed).
    expect(cwdsOf('fetch --all --prune')).toEqual([p('/root/repo/feat-x')])
    expect(cwdsOf('merge --ff-only @{u}')).toEqual([p('/root/repo/feat-x')])
    expect(cwdsOf('rev-parse HEAD')).toEqual([p('/root/repo/feat-x'), p('/root/repo/feat-x')])
    // Repository-wide reads keep the shared checkout (the branch list and the
    // worktree list belong to the repository, not to one worktree).
    expect(cwdsOf('worktree list --porcelain')).toEqual([resolve('/repo')])
  })

  it('maps a diverged branch to a 400 envelope', async () => {
    const calls = {
      ...REPO_CALLS,
      'fetch --all --prune': {},
      'rev-parse HEAD': { stdout: 'aaa111\n' },
      'merge --ff-only @{u}': { code: 128, stderr: 'fatal: Not possible to fast-forward, aborting.\n' },
    } as Record<string, Partial<ExecResult>>
    const outcome = await handleUpdate(deps({ exec: scripted(calls) }), { repoPath: '/repo' })
    expect(outcome.status).toBe(400)
    if (!('error' in outcome.body)) throw new Error('expected error body')
    expect(outcome.body.error).toContain('Not possible to fast-forward')
  })

  it('rejects unknown body keys and a non-absolute repoPath', async () => {
    expect((await handleUpdate(deps(), { repoPath: '/repo', branch: 'main' })).status).toBe(400)
    expect((await handleUpdate(deps(), { repoPath: 'repo' })).status).toBe(400)
  })
})

describe('handleInspectWorktree', () => {
  it('rejects a malformed body, unknown keys, and a relative path', async () => {
    expect((await handleInspectWorktree(deps(), undefined)).status).toBe(400)
    expect((await handleInspectWorktree(deps(), { path: '/repo', extra: 1 })).status).toBe(400)
    expect((await handleInspectWorktree(deps(), { path: 'repo/sub' })).status).toBe(400)
    expect((await handleInspectWorktree(deps(), { path: '  ' })).status).toBe(400)
  })

  it('answers the dirty and ahead counts inside a repository', async () => {
    const exec = scripted({
      ...REPO_CALLS,
      'status --porcelain': { stdout: ' M a.ts\n?? b.ts\n' },
      'rev-list --count': { stdout: '4\n' },
    })
    const outcome = await handleInspectWorktree(deps({ exec }), { path: '/repo' })
    expect(outcome).toEqual({ status: 200, body: { dirty: 2, ahead: 4 } })
  })

  it('omits ahead when the branch has no upstream', async () => {
    const exec = scripted({
      ...REPO_CALLS,
      'status --porcelain': { stdout: '' },
      'rev-list --count': { code: 128, stderr: "fatal: no upstream configured for branch 'main'\n" },
    })
    const outcome = await handleInspectWorktree(deps({ exec }), { path: '/repo' })
    expect(outcome).toEqual({ status: 200, body: { dirty: 0 } })
  })

  it('answers 400 outside a repository', async () => {
    const exec = scripted({ 'rev-parse --show-toplevel': { code: 128, stderr: 'fatal: not a git repository\n' } })
    expect((await handleInspectWorktree(deps({ exec }), { path: '/plain' })).status).toBe(400)
  })
})

describe('handleRemoveWorktree', () => {
  /** The linked worktree of REPO_CALLS' porcelain, platform-normalized. */
  const LINKED = p('/root/repo/feat-x')

  it('rejects a malformed body, unknown keys, a mistyped force, and a relative path', async () => {
    expect((await handleRemoveWorktree(deps(), undefined)).status).toBe(400)
    expect((await handleRemoveWorktree(deps(), { path: '/repo', extra: 1 })).status).toBe(400)
    expect((await handleRemoveWorktree(deps(), { path: '/repo', force: 'yes' })).status).toBe(400)
    expect((await handleRemoveWorktree(deps(), { path: 'repo' })).status).toBe(400)
  })

  it('removes a live linked worktree with or without force', async () => {
    const plain = scripted({ ...REPO_CALLS, 'worktree remove': {} })
    const outcome = await handleRemoveWorktree(deps({ exec: plain }), { path: LINKED })
    expect(outcome).toEqual({ status: 200, body: { path: LINKED, pruned: false } })

    const forced = scripted({ ...REPO_CALLS, 'worktree remove': {} })
    expect((await handleRemoveWorktree(deps({ exec: forced }), { path: LINKED, force: true })).status).toBe(200)
  })

  it('prunes a stale registration and reports pruned', async () => {
    const exec = scripted({ ...REPO_CALLS, 'worktree prune': {} })
    const outcome = await handleRemoveWorktree(deps({ exec, dirExists: () => false }), { path: LINKED })
    expect(outcome).toEqual({ status: 200, body: { path: LINKED, pruned: true } })
  })

  it('refuses the main worktree with 400, not a spawned git failure', async () => {
    const outcome = await handleRemoveWorktree(deps(), { path: '/repo' })
    expect(outcome.status).toBe(400)
    if (!('error' in outcome.body)) throw new Error('expected error body')
    expect(outcome.body.error).toContain('main worktree')
  })

  it('refuses a path the repository never registered with 400', async () => {
    const outcome = await handleRemoveWorktree(deps(), { path: '/repo/sub' })
    expect(outcome.status).toBe(400)
    if (!('error' in outcome.body)) throw new Error('expected error body')
    expect(outcome.body.error).toContain('not a registered worktree')
  })

  it('answers 400 outside a repository', async () => {
    const exec = scripted({ 'rev-parse --show-toplevel': { code: 128, stderr: 'fatal: not a git repository\n' } })
    expect((await handleRemoveWorktree(deps({ exec }), { path: '/plain' })).status).toBe(400)
  })

  it('surfaces a refused removal as the error envelope', async () => {
    const exec = scripted({
      ...REPO_CALLS,
      'worktree remove': { code: 128, stderr: 'fatal: unable to remove: file(s) locked\n' },
    })
    const outcome = await handleRemoveWorktree(deps({ exec }), { path: LINKED })
    expect(outcome.status).toBe(400)
    if (!('error' in outcome.body)) throw new Error('expected error body')
    expect(outcome.body.error).toContain('locked')
  })
})

describe('handlePathExists', () => {
  it('rejects a malformed body, unknown keys, and non-absolute paths', async () => {
    expect((await handlePathExists(deps(), undefined)).status).toBe(400)
    expect((await handlePathExists(deps(), { paths: '/repo' })).status).toBe(400)
    expect((await handlePathExists(deps(), { paths: ['/repo'], extra: 1 })).status).toBe(400)
    expect((await handlePathExists(deps(), { paths: ['repo'] })).status).toBe(400)
  })

  it('probes each distinct path and answers true only for real directories', async () => {
    const statDirectory = vi.fn(async (path: string) => path === p('/repo'))
    const outcome = await handlePathExists(deps({ statDirectory }), { paths: [p('/repo'), p('/gone'), p('/repo')] })
    expect(outcome).toEqual({ status: 200, body: { exists: { [p('/repo')]: true, [p('/gone')]: false } } })
    // Deduped server-side: one stat per distinct path.
    expect(statDirectory).toHaveBeenCalledTimes(2)
  })

  it('reads a throwing probe as not-a-directory instead of failing the batch', async () => {
    const statDirectory = vi.fn(async (path: string) => {
      if (path === p('/boom')) throw new Error('EACCES')
      return true
    })
    const outcome = await handlePathExists(deps({ statDirectory }), { paths: [p('/boom'), p('/ok')] })
    expect(outcome).toEqual({ status: 200, body: { exists: { [p('/boom')]: false, [p('/ok')]: true } } })
  })

  it('caps distinct paths at 256', async () => {
    const paths = Array.from({ length: 257 }, (_v, i) => resolve(`/p/${String(i)}`))
    expect((await handlePathExists(deps(), { paths })).status).toBe(400)
  })

})
