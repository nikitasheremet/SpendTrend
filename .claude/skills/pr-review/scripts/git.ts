import { execFileSync } from 'node:child_process'
import path from 'node:path'

export function run(
  command: string,
  args: string[],
  cwd: string,
  env: Record<string, string> = {},
): string {
  return execFileSync(command, args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

export function git(args: string[], cwd: string): string {
  return run('git', args, cwd)
}

/** The main checkout, even when called from a linked worktree, so reviews outlive agent worktrees. */
export function mainCheckout(cwd: string): string {
  const commonDir = git(['rev-parse', '--path-format=absolute', '--git-common-dir'], cwd).trim()
  return path.dirname(commonDir)
}

/** Reports, logs, metrics, locks and scratch worktrees live here. It is git-ignored. */
export function reviewsDir(cwd: string): string {
  return path.join(mainCheckout(cwd), '.claude', 'reviews')
}

export function reportPath(cwd: string, id: string, headSha: string): string {
  return path.join(reviewsDir(cwd), `${id}-${headSha}.md`)
}
