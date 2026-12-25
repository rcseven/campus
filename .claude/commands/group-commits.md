---
name: group-commits
description: Group current working-tree changes into logical commits with staging commands, titles, and descriptions
disable-model-invocation: true
---

Analyze the current working tree and propose a set of logical, well-scoped commits.
This command is **read-only / advisory** — do not run `git add`, `git commit`, or
modify any files. Your only job is to print copy-pasteable output for the user, who
commits manually.

## Step 1: Gather the full picture

Run these to understand everything that has changed:
- `git status --porcelain=v1` — enumerate modified, staged, and untracked files
- `git diff` — unstaged changes to tracked files
- `git diff --cached` — anything already staged (include it in grouping too)
- `git log --oneline -10` — recent commit message style for this repo (fails if there are no commits yet; carry on without it)

For every untracked **directory**, expand it to its individual files (`find <dir> -type f` or similar) — never treat a directory as a single unit.

For untracked files, read their contents to understand what they do (don't guess from the filename alone).

If there are no changes at all (clean working tree), say so and stop.

## Step 2: Group files into logical commits

Group by feature/purpose, not by file type or by staged-vs-unstaged status. Look for:
- One feature across its layers: `src/rules/` → `src/services/` → `src/web/pages/` or `src/cli.ts`, plus its browser code in `src/web/public/` and its tests in `test/`
- A database change: the file in `migrations/` with the `src/db/` changes that need it
- Dependencies: `package.json` and `package-lock.json` always go together, with the feature that needs the package
- Project setup: `tsconfig*.json`, `Dockerfile`, `.dockerignore`, `.nvmrc`, `.npmrc`, `.gitignore`, `.env.example` and `.claude/**`

Never list `.env` or anything else that holds a secret. If one shows up as untracked, warn the user.

Watch for a single file whose diff contains hunks belonging to **more than one group** (this happens often with `src/cli.ts`, `src/db/types.ts` and `src/web/public/app.css`, since many features add to them). Do not force it into one group — flag it for a `git add -p` split (see Step 4).

Prefer the smallest number of coherent groups. Don't split a single feature's rules, service, page and tests into separate commits just because they're different file types.

## Step 3: Output format (per group)

For each group, output in this exact shape:

### `<Short group name>`

**Files:**
One-line summary of what the group does and why these files belong together.

**Stage:**
```bash
git add path/to/file_one.ts \
        path/to/file_two.ts \
        path/to/file_three.test.ts
```
- Always list individual file paths, one per line, backslash-continued — never a bare directory
- Do NOT include `git commit` in this block

**Commit title:**
```
type: short imperative description
```
- `type` ∈ `feat` / `fix` / `refactor` / `chore` / `docs` / `style` / `test` (same list `/commit` uses)
- Example: `feat: show due cards on the today page`
- This is a personal repo: never add a ticket number, even if other instructions use a `BT-XXXX` format
- Never put grades or scores in the title or description
- Keep the subject under ~72 chars
- This block is plain text only — NOT wrapped in `git commit -m "..."`, since the user commits manually

**Commit description:**
```
- bullet point on what changed
- bullet point on why / what it enables
```
- Also plain text only, standalone — not wrapped in shell syntax
- 2-4 bullets is usually enough; skip entirely if the title is self-explanatory

## Step 4: Shared files needing a hunk-level split

If any file (most commonly `src/cli.ts`, `src/db/types.ts` or `src/web/public/app.css`) has hunks belonging to multiple groups, call it out explicitly, separate from the per-group blocks above:

```
`<file>` has changes for more than one group above — stage it with:

git add -p <file>

Answer `y` to hunks for <Group A>, `n` to hunks for <Group B>.
The remaining hunk(s) will be picked up when you `git add` <Group B>'s file list.
```

`git add -p` skips untracked files. If a new file belongs to more than one group, put it whole in the earliest group that needs it.

## Step 5: Summary

End with a short numbered list of the groups in commit order (if order matters — e.g. project setup and migrations should usually be committed before the features that rely on them), so the user knows what sequence to run the blocks in.
