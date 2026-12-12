/** What a PostToolUse hook receives on stdin (the fields this skill uses). */
export interface HookInput {
  tool_name: string
  tool_input: { command?: string }
  tool_response?: { stdout?: string; stderr?: string; interrupted?: boolean }
  cwd: string
}

export type TriggerEvent = { event: 'created'; pr?: number } | { event: 'pushed' }

const PR_CREATE = /(^|[;&|(]\s*|\s)gh\s+pr\s+create\b/
const PUSH = /(^|[;&|(]\s*|\s)git\s+push\b/

/**
 * Whether a finished Bash call should start a review. `gh pr create` starts the first review;
 * `git push` may start a re-run if the branch's PR was already reviewed (the caller checks that).
 * Never fires inside the reviewer's own process.
 */
export function triggerFor(
  input: HookInput,
  env: Record<string, string | undefined>,
): TriggerEvent | null {
  if (env.PR_REVIEW_RUNNING) return null
  if (input.tool_name !== 'Bash' || input.tool_response?.interrupted) return null
  const command = stripQuoted(input.tool_input.command ?? '')
  if (PR_CREATE.test(command)) {
    const match = /\/pull\/(\d+)/.exec(input.tool_response?.stdout ?? '')
    return match ? { event: 'created', pr: Number(match[1]) } : { event: 'created' }
  }
  if (PUSH.test(command)) return { event: 'pushed' }
  return null
}

/** Drop quoted strings so `echo "gh pr create"` or a commit message mentioning it doesn't count. */
function stripQuoted(command: string): string {
  return command.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, "''")
}
