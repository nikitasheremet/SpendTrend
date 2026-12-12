/**
 * Run one test file on CI's Node, the way the verifier and the evidence re-check both do.
 *
 *   npx tsx <skill>/scripts/runTest.ts <test file from the repo root> [test name]
 *
 * Run it from the repo root of the scratch worktree. Prints each test's status and exits non-zero
 * when a test failed or the file did not run.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { nodePrefix } from './checks'

export type TestStatus = 'passed' | 'failed' | 'missing'

export interface TestRun {
  /** every test in the file, by full name */
  tests: { name: string; status: string }[]
  /** the status of the named test, or of the whole file when no name is given */
  status: TestStatus
  output: string
}

/** The package a test file belongs to decides where vitest runs and with which config. */
export function vitestCommand(file: string): { cwd: string; args: string[] } | undefined {
  const pkg = /^(packages\/(?:frontend|backend))\/(.+)$/.exec(file)
  if (pkg) return { cwd: pkg[1], args: [pkg[2]] }
  if (file.startsWith('.claude/skills/pr-review/'))
    return { cwd: '.', args: ['--config', '.claude/skills/pr-review/vitest.config.ts', file] }
  return undefined
}

export function runTestFile(
  root: string,
  file: string,
  testName?: string,
  timeoutMs = 10 * 60_000,
): TestRun {
  const command = vitestCommand(file)
  if (!command) return { tests: [], status: 'missing', output: `no vitest config covers ${file}` }
  const out = mkdtempSync(path.join(tmpdir(), 'pr-review-test-'))
  try {
    const report = path.join(out, 'report.json')
    const workflow = readOr(path.join(root, '.github', 'workflows', 'pr_checks.yml'))
    const prefix = nodePrefix(workflow, process.version, hasMise()).prefix
    const argv = [
      ...prefix,
      'npx',
      'vitest',
      'run',
      ...command.args,
      '--reporter=json',
      `--outputFile=${report}`,
      ...(testName ? ['-t', escapeRegExp(testName)] : []),
    ]
    const result = spawnSync(argv[0], argv.slice(1), {
      cwd: path.join(root, command.cwd),
      encoding: 'utf8',
      env: { ...process.env, CI: 'true', FORCE_COLOR: '0', NO_COLOR: '1' },
      timeout: timeoutMs,
    })
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.split('\n').slice(-60).join('\n')
    const tests = readTests(report)
    return { tests, status: statusOf(tests, testName), output }
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
}

function readTests(report: string): TestRun['tests'] {
  try {
    const json = JSON.parse(readFileSync(report, 'utf8')) as {
      testResults: { assertionResults: { fullName: string; status: string }[] }[]
    }
    return json.testResults.flatMap((file) =>
      file.assertionResults.map((t) => ({ name: t.fullName, status: t.status })),
    )
  } catch {
    return []
  }
}

/** A test name matches its full name exactly, or as the end of it (`describe` blocks prefix it). */
function statusOf(tests: TestRun['tests'], testName?: string): TestStatus {
  const ran = tests.filter((t) => t.status === 'passed' || t.status === 'failed')
  const named = testName
    ? ran.filter((t) => t.name === testName || t.name.endsWith(` ${testName}`))
    : ran
  if (named.length === 0) return 'missing'
  return named.some((t) => t.status === 'failed') ? 'failed' : 'passed'
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function readOr(file: string): string {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

function hasMise(): boolean {
  return spawnSync('mise', ['--version']).status === 0
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [file, testName] = process.argv.slice(2)
  if (!file) {
    console.error('usage: runTest.ts <test file from the repo root> [test name]')
    process.exit(2)
  }
  const run = runTestFile(process.cwd(), file, testName)
  console.log(run.output)
  for (const test of run.tests) console.log(`${test.status}: ${test.name}`)
  console.log(`\nresult: ${run.status}${testName ? ` (${testName})` : ''}`)
  process.exit(run.status === 'passed' ? 0 : 1)
}
