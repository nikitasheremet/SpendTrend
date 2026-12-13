import { spawn } from 'node:child_process'
import { createConnection } from 'node:net'
import path from 'node:path'
import { TIME_CEILING } from './limits'

export interface Check {
  id: string
  label: string
  /** working directory, relative to the scratch worktree root */
  cwd: string
  command: string[]
  env?: Record<string, string>
  /** v8 coverage goes here (relative to the review's output folder) when set */
  coverage?: string
  /** set when the check applies but can't run; a skipped check blocks clear */
  skip?: string
  /** something the report should say about how the check ran */
  note?: string
}

export interface CheckResult {
  id: string
  label: string
  status: 'passed' | 'failed' | 'skipped' | 'timed-out' | 'not-run'
  reason?: string
  durationMs: number
  outputTail?: string
}

/** `{coverageDir}` is replaced with an absolute path outside the worktree when the check runs. */
const COVERAGE_ARGS = [
  '--coverage.enabled',
  '--coverage.provider=v8',
  '--coverage.reporter=json',
  '--coverage.all=false',
  '--coverage.reportsDirectory={coverageDir}',
]

/** Changes here can break both packages, so they run everything (the CI path filter misses these, W-0099). */
const SHARED = [/^contracts\//, /^package\.json$/, /^package-lock\.json$/, /^tsconfig\.json$/]

/**
 * The checks a change needs, chosen by what depends on the changed files rather than by CI's path filter.
 * Commands never fix, watch or write outside ignored build output.
 */
export function selectChecks(
  changedFiles: string[],
  env: {
    postgresUp: boolean
    /** whether each package at the head has @vitest/coverage-v8; branches cut before it was added don't */
    coverage?: { frontend: boolean; backend: boolean }
  },
): Check[] {
  const hasCoverage = env.coverage ?? { frontend: true, backend: true }
  const shared = changedFiles.some((file) => SHARED.some((pattern) => pattern.test(file)))
  const frontend = shared || changedFiles.some((file) => file.startsWith('packages/frontend/'))
  const backend = shared || changedFiles.some((file) => file.startsWith('packages/backend/'))
  const skill = changedFiles.some((file) => file.startsWith('.claude/skills/pr-review/'))

  const checks: Check[] = []
  if (frontend || backend) {
    checks.push({
      id: 'contracts-build',
      label: 'contracts build',
      cwd: '.',
      command: ['npx', 'tsc', '-b', './contracts'],
    })
  }
  if (frontend) {
    const cwd = 'packages/frontend'
    checks.push(
      {
        id: 'frontend-type-check',
        label: 'frontend type-check',
        cwd,
        command: ['npx', 'vue-tsc', '--noEmit', '-p', 'tsconfig.json'],
      },
      {
        id: 'frontend-unit',
        label: 'frontend unit',
        cwd,
        ...measured(
          ['npx', 'vitest', 'run'],
          'coverage-frontend',
          hasCoverage.frontend,
          'packages/frontend',
          'frontend unit',
        ),
      },
      { id: 'frontend-lint', label: 'frontend lint', cwd, command: ['npx', 'eslint', '.'] },
      { id: 'frontend-build', label: 'frontend build', cwd, command: ['npx', 'vite', 'build'] },
    )
  }
  if (backend) {
    const cwd = 'packages/backend'
    checks.push(
      { id: 'backend-types', label: 'backend types', cwd, command: ['npx', 'tsc', '--noEmit'] },
      { id: 'backend-lint', label: 'backend lint', cwd, command: ['npx', 'eslint', '.'] },
      {
        id: 'backend-unit',
        label: 'backend unit',
        cwd,
        ...measured(
          ['npx', 'vitest', 'run', 'src', '--passWithNoTests'],
          'coverage-backend',
          hasCoverage.backend,
          'packages/backend',
          'backend unit',
        ),
      },
      {
        id: 'backend-build',
        label: 'backend build',
        cwd,
        command: ['npx', 'vite', 'build'],
        env: { DATABASE_URL: 'postgres://ci-mock-url' },
      },
      {
        id: 'backend-e2e',
        label: 'backend e2e',
        cwd,
        command: ['npx', 'playwright', 'test', 'e2e'],
        env: { NODE_ENV: 'test' },
        skip: env.postgresUp
          ? 'needs a backend server built from the head SHA on :3000, which the reviewer does not start yet'
          : 'Postgres is not up',
      },
    )
  }
  if (skill) {
    checks.push(
      {
        id: 'pr-review-skill-types',
        label: 'pr-review types',
        cwd: '.',
        command: ['npx', 'tsc', '-p', '.claude/skills/pr-review/tsconfig.json'],
      },
      {
        id: 'pr-review-skill-unit',
        label: 'pr-review unit',
        cwd: '.',
        ...measured(
          ['npx', 'vitest', 'run', '--config', '.claude/skills/pr-review/vitest.config.ts'],
          'coverage-skill',
          hasCoverage.frontend || hasCoverage.backend,
          'either package',
          'pr-review unit',
        ),
      },
    )
  }
  return checks
}

/** A unit run with v8 coverage, or without it (and a note why) when the head lacks the provider. */
function measured(
  command: string[],
  coverageDir: string,
  available: boolean,
  where: string,
  label: string,
): Pick<Check, 'command' | 'coverage' | 'note'> {
  if (available) return { command: [...command, ...COVERAGE_ARGS], coverage: coverageDir }
  return {
    command,
    note: `${label} ran without coverage: @vitest/coverage-v8 is not in ${where} at the head, so its changed lines have no coverage record`,
  }
}

/**
 * Run each check once, in order, in the scratch worktree. No retries: a check that needs one has failed.
 * Stops at the deadline; the running check is killed and the rest are marked not run.
 */
export async function runChecks(
  checks: Check[],
  options: {
    root: string
    outputDir: string
    deadline: number
    prefix?: string[]
    now?: () => number
  },
): Promise<CheckResult[]> {
  const now = options.now ?? Date.now
  const results: CheckResult[] = []
  for (const check of checks) {
    if (check.skip) {
      results.push({
        id: check.id,
        label: check.label,
        status: 'skipped',
        reason: check.skip,
        durationMs: 0,
      })
      continue
    }
    const remaining = options.deadline - now()
    if (remaining <= 0) {
      results.push({
        id: check.id,
        label: check.label,
        status: 'not-run',
        reason: TIME_CEILING,
        durationMs: 0,
      })
      continue
    }
    const coverageDir = check.coverage ? path.join(options.outputDir, check.coverage) : ''
    const command = [
      ...(options.prefix ?? []),
      ...check.command.map((part) => part.replace('{coverageDir}', coverageDir)),
    ]
    const started = now()
    const outcome = await runCommand(
      command,
      path.join(options.root, check.cwd),
      check.env ?? {},
      remaining,
    )
    results.push({
      id: check.id,
      label: check.label,
      status: outcome.timedOut ? 'timed-out' : outcome.code === 0 ? 'passed' : 'failed',
      reason: outcome.timedOut
        ? TIME_CEILING
        : outcome.code === 0
          ? undefined
          : `exit code ${outcome.code}`,
      durationMs: now() - started,
      outputTail: outcome.code === 0 ? undefined : outcome.output.split('\n').slice(-40).join('\n'),
    })
  }
  return results
}

/**
 * Run checks on the Node major CI uses (`node-version` in the workflow), through mise when the
 * local Node differs. A different Node can fail tests CI passes, or pass tests CI fails.
 */
export function nodePrefix(
  workflow: string,
  localVersion: string,
  hasMise: boolean,
): { prefix: string[]; ciNode?: string; warning?: string } {
  const ciNode = /node-version:\s*['"]?(\d+)/.exec(workflow)?.[1]
  if (!ciNode || localVersion.replace(/^v/, '').split('.')[0] === ciNode)
    return { prefix: [], ciNode }
  if (hasMise) return { prefix: ['mise', 'exec', `node@${ciNode}`, '--'], ciNode }
  return {
    prefix: [],
    ciNode,
    warning: `checks ran on Node ${localVersion}, but CI uses Node ${ciNode} and mise is not installed`,
  }
}

function runCommand(
  command: string[],
  cwd: string,
  env: Record<string, string>,
  timeoutMs: number,
): Promise<{ code: number | null; output: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    const child = spawn(command[0], command.slice(1), {
      cwd,
      env: { ...process.env, CI: 'true', FORCE_COLOR: '0', NO_COLOR: '1', ...env },
      detached: true, // own process group, so a timeout kills npx and everything it started
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = ''
    const collect = (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-200_000)
    }
    child.stdout.on('data', collect)
    child.stderr.on('data', collect)
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      try {
        process.kill(-child.pid!, 'SIGKILL')
      } catch {
        // already gone
      }
    }, timeoutMs)
    child.on('error', (error) => {
      clearTimeout(timer)
      resolve({ code: 127, output: String(error), timedOut })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code, output, timedOut })
    })
  })
}

export function isPostgresUp(port = 5432, host = '127.0.0.1'): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ port, host })
    const done = (up: boolean) => {
      socket.destroy()
      resolve(up)
    }
    socket.setTimeout(500, () => done(false))
    socket.on('connect', () => done(true))
    socket.on('error', () => done(false))
  })
}
