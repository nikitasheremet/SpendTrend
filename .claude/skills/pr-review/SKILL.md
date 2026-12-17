---
name: pr-review
description: Review a SpendTrend PR or branch with the risk-tiered PR review agent. Tiers every hunk, runs the checks the change needs on the head SHA, collects changed-line coverage, and writes a report with the tier 1 summary and what the owner should look at. Use when asked to run /pr-review, review a PR before merge, or when an automatic review is triggered after `gh pr create`.
argument-hint: <PR number | branch>
---

# PR review (phase P1)

Spec: the vault's `PRD - PR review agent` (W-0100). This is phase P1 (W-0102): the deterministic stage (W-0101), then model finders and a refuting verifier. Scripts decide the verdict (ADR-0005): `issues` when a finding is confirmed with evidence the script checked, else `clear-with-checks` (or `too-large`). The report **never** says `clear` in P1.

## Run it

From the repo root (any checkout or worktree):

```sh
npx tsx .claude/skills/pr-review/scripts/review.ts <PR number | branch> --post
```

- Pass `--post` only for a PR number: it posts the report as the PR's single review comment, or updates it.
- For a branch, leave `--post` off. The base is `origin/dev`.
- `--no-model` runs the deterministic stage only.
- It writes the report to `.claude/reviews/<PR or branch>-<head SHA>.md` in the main checkout and prints it.
- It takes up to 30 minutes (the time ceiling): `npm ci` and the checks, then the model passes. Run it in the background and wait for it to finish, rather than inside a Bash call's default timeout.

Then show the user the report's verdict line, its confirmed findings and its "For you to look at" list, and stop. Do not add a verdict, findings or opinions of your own: the report is the output.

## What the script does

1. Checks out the exact head SHA in a scratch worktree under `.claude/reviews/worktrees/`.
2. Tiers every hunk with `risk-map.json` (paths) and its content triggers (`scripts/tiering.ts`).
3. Adds one-hop callers: unchanged non-test code that imports a changed export (`scripts/callers.ts`).
4. Picks checks by dependency, not CI's path filter (`scripts/checks.ts`), and runs each once with no `--fix` or watch mode.
5. Collects changed-line coverage from `vitest --coverage` (v8) (`scripts/coverage.ts`).
6. Fails the "tree unchanged" check if `git status --porcelain` shows anything afterwards.
7. Checks the risk map covers every tracked file (`scripts/checkMap.ts` runs the same check alone).
8. **Finders** (`scripts/finders.ts`, prompts in `scripts/prompts.ts`): one combined pass over the PR (spec, correctness, data, tests), plus one deep pass per tier 1 area touched, given that area's invariants and its known violations. Each is a headless `claude -p` with read-only tools and a JSON schema for its candidates. Over the size limit, only the deep passes run.
9. **Verifier** (`scripts/modelStage.ts`): a fresh `claude -p` per candidate, told to refute it. It may only create test files named `*.pr-review-<candidate>.test.ts` and run them with `scripts/runTest.ts`.
10. **Evidence, judged by script** (`scripts/evidence.ts`). The script re-runs the verifier's named test itself:
    - confirmed: the test fails on the head, or a trace whose every step is a real file and line in the head;
    - refuted: the test passes, a trace (tier 2 and 3 only), or a known violation whose paths hold the file and none of whose lines the PR added;
    - anything else goes to "For you to look at" with the reason.
      Failing tests are attached as a patch. Then every file the verifiers wrote is removed and any tracked file they changed is restored and reported.
11. **`ack N`**: when the owner replies `ack N` on the PR (a line of its own, from the `gh` login), item N of the report that was up at the time is folded into "acknowledged items" on later reviews, until its lines change. Each posting saves its item keys in `<report>.items.json`.
12. Renders `report-template.md` (`scripts/report.ts`) and records time, checks and model cost in `.claude/reviews/metrics.jsonl`.

A dry run without a model: set `PR_REVIEW_CLAUDE_BIN` to a script that prints `claude -p --output-format json` output.

## Automatic trigger

`.claude/settings.json` has a `PostToolUse` hook on Bash (`scripts/hook.ts`). After `gh pr create`, or a `git push` to a PR that was already reviewed, it starts `scripts/runReview.ts` in the background. That runs a fresh `claude -p "/pr-review <PR>"` with only the tools this skill needs, one review per head SHA, at most 3 automatic runs per PR. It records time and tokens in `metrics.jsonl`. Logs are in `.claude/reviews/logs/`.

## Cloud sessions

Cloud sessions with more than one repository load no repo hooks, so nothing triggers the review automatically. The repo `AGENTS.md` tells the authoring agent to run it in a subagent when `CLAUDE_CODE_REMOTE` is `true`. To work there, the script reads and comments on the PR through `gh api` (REST), since the cloud GitHub proxy refuses the GraphQL calls `gh pr` makes. If `claude` isn't on the PATH, only the deterministic stage runs and the report says why.

## Changing the risk map

Edit `risk-map.json` and `risk-map.md` together, in the same PR as the code they describe. Then run the skill's tests, which include the map-completeness check:

```sh
npx vitest run --config .claude/skills/pr-review/vitest.config.ts
npx tsc -p .claude/skills/pr-review/tsconfig.json
```
