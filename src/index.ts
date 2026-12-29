/**
 * dsh-git-branch host half: branch operations exposed as HTTP routes the
 * composer branch chip fetches. The browser half owns the picker UI; every
 * git command runs here in the session's own checkout.
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
// Type-only: pulls the webServer Context declaration merge into this program.
import type {} from '@deepseek-ai/dsh-host-webserver'
import { childProcessExec } from './git.js'
import {
  handleCreateBranch, handleCreateWorktree, handleDeleteBranch, handleFetch, handleInspectWorktree,
  handlePathExists, handlePush, handleRemoveWorktree, handleRenameBranch, handleStatus, handleSwitch,
  handleUpdate,
  type RouteDeps, type RouteOutcome,
} from './routes.js'
import {
  ROUTE_BRANCH, ROUTE_BRANCH_DELETE, ROUTE_BRANCH_RENAME, ROUTE_EXISTS, ROUTE_FETCH, ROUTE_INSPECT, ROUTE_PUSH,
  ROUTE_REMOVE, ROUTE_STATUS, ROUTE_SWITCH, ROUTE_UPDATE, ROUTE_WORKTREE,
} from './wire.js'

export const name = 'dsh-git-branch'

export const inject = []

/** Largest accepted request body (bytes) — these payloads are a few strings. */
const BODY_LIMIT = 64 * 1024

/**
 * Plugin apply: mount the branch HTTP routes on any webServer that comes and goes.
 * @param ctx - host cordis context.
 */
export function apply(ctx: Context): void {
  const deps = (): RouteDeps => ({ exec: childProcessExec })

  ctx.inject(['webServer'], (webCtx) => {
    /** Send one outcome as JSON; no-store because repo facts are point-in-time. */
    const send = (res: ServerResponse, outcome: RouteOutcome): void => {
      res.writeHead(outcome.status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(JSON.stringify(outcome.body))
    }

    /** Read and JSON-parse one bounded request body. */
    const readJson = (req: IncomingMessage): Promise<unknown> => new Promise((resolvePromise, rejectPromise) => {
      const chunks: Buffer[] = []
      let size = 0
      req.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > BODY_LIMIT) {
          req.destroy()
          rejectPromise(new Error('request body too large'))
          return
        }
        chunks.push(chunk)
      })
      req.on('end', () => {
        if (chunks.length === 0) {
          resolvePromise({})
          return
        }
        try {
          resolvePromise(JSON.parse(Buffer.concat(chunks).toString('utf8')))
        } catch (error) {
          rejectPromise(new Error(`invalid JSON body: ${error instanceof Error ? error.message : String(error)}`))
        }
      })
      req.on('error', rejectPromise)
    })

    /** One exact POST route: bounded JSON body in, one RouteOutcome out. */
    const postRoute = (path: string, label: string, handle: (deps: RouteDeps, body: unknown) => Promise<RouteOutcome>): void => {
      webCtx.effect(() => webCtx.webServer.register({ kind: 'exact', path, handler: async (req: IncomingMessage, res: ServerResponse) => {
        try {
          send(res, await handle(deps(), await readJson(req)))
        } catch (error) {
          send(res, { status: 400, body: { error: error instanceof Error ? error.message : String(error) } })
        }
      } }), `git-worktree: ${label} route`)
    }

    // The one query-driven route; every mutation is a POST body.
    webCtx.effect(() => webCtx.webServer.register({ kind: 'exact', path: ROUTE_STATUS, handler: async (req: IncomingMessage, res: ServerResponse) => {
      /* v8 ignore next -- node:http always sets url on server requests. */
      const query = new URL(req.url ?? '/', 'http://x').searchParams
      send(res, await handleStatus(deps(), query.get('path') ?? undefined))
    } }), 'git-worktree: status route')

    postRoute(ROUTE_SWITCH, 'switch', handleSwitch)
    postRoute(ROUTE_BRANCH, 'branch', handleCreateBranch)
    postRoute(ROUTE_BRANCH_RENAME, 'branch-rename', handleRenameBranch)
    postRoute(ROUTE_BRANCH_DELETE, 'branch-delete', handleDeleteBranch)
    postRoute(ROUTE_FETCH, 'fetch', handleFetch)
    postRoute(ROUTE_UPDATE, 'update', handleUpdate)
    postRoute(ROUTE_PUSH, 'push', handlePush)
    postRoute(ROUTE_WORKTREE, 'worktree', handleCreateWorktree)
    postRoute(ROUTE_INSPECT, 'inspect', handleInspectWorktree)
    postRoute(ROUTE_REMOVE, 'remove', handleRemoveWorktree)
    postRoute(ROUTE_EXISTS, 'exists', handlePathExists)
  })
}
