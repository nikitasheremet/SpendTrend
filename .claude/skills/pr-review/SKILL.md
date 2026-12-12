---
name: pr-review
description: Review a SpendTrend PR or branch with the risk-tiered PR review agent. Tiers every hunk, runs the checks the change needs on the head SHA, collects changed-line coverage, and writes a report with the tier 1 summary and what the owner should look at. Use when asked to run /pr-review, review a PR before merge, or when an automatic review is triggered after `gh pr create`.
argument-hint: <PR number | branch>
---

# PR review (phase P0)

Spec: the vault's `PRD - PR review agent` (W-0100). This is phase P0 (W-0101): the deterministic stage only. Scripts tier, check and measure. There is no model verdict yet, so the report **never** says `clear`.

## Run it

From the repo root (any checkout or worktree):

```sh
npx tsx .claude/skills/pr-review/scripts/review.ts <PR number | branch> --post
```

- Pass `--post` only for a PR number: it posts the report as the PR's single review comment, or updates it.
- For a branch, leave `--post` off. The base is `origin/dev`.
- It writes the report to `.claude/reviews/<PR or branch>-<head SHA>.md` in the main checkout and prints it.
- It can take several minutes (it runs `npm ci` and the checks in a scratch worktree). The time ceiling is 30 minutes.

Then show the user the report's verdict line and its "For you to look at" list, and stop. Do not add a verdict, findings or opinions of your own in P0: the report is the output.

## What the script does

1. Checks out the exact head SHA in a scratch worktree under `.claude/reviews/worktrees/`.
2. Tiers every hunk with `risk-map.json` (paths) and its content triggers (`scripts/tiering.ts`).
3. Adds one-hop callers: unchanged non-test code that imports a changed export (`scripts/callers.ts`).
4. Picks checks by dependency, not CI's path filter (`scripts/checks.ts`), and runs each once with no `--fix` or watch mode.
5. Collects changed-line coverage from `vitest --coverage` (v8) (`scripts/coverage.ts`).
6. Fails the "tree unchanged" check if `git status --porcelain` shows anything afterwards.
7. Checks the risk map covers every tracked file (`scripts/checkMap.ts` runs the same check alone).
8. Renders `report-template.md` (`scripts/report.ts`) and records time per check in `.claude/reviews/metrics.jsonl`.

## Automatic trigger

`.claude/settings.json` has a `PostToolUse` hook on Bash (`scripts/hook.ts`). After `gh pr create`, or a `git push` to a PR that was already reviewed, it starts `scripts/runReview.ts` in the background. That runs a fresh `claude -p "/pr-review <PR>"` with only the tools this skill needs, one review per head SHA, at most 3 automatic runs per PR. It records time and tokens in `metrics.jsonl`. Logs are in `.claude/reviews/logs/`.

## Changing the risk map

Edit `risk-map.json` and `risk-map.md` together, in the same PR as the code they describe. Then run the skill's tests, which include the map-completeness check:

```sh
npx vitest run --config .claude/skills/pr-review/vitest.config.ts
npx tsc -p .claude/skills/pr-review/tsconfig.json
```
