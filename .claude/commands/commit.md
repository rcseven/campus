---
name: commit
description: Generate a conventional commit message for staged changes (does NOT commit)
disable-model-invocation: true
---

Generate a commit message for the staged changes. Do NOT run `git commit` or any other command that would create the commit — this command only produces text for the user to copy and commit manually themselves.

Follow these rules strictly:

1. Run `git diff --cached` to see staged changes. If there are no staged changes, tell the user and stop.
2. Run `git log --oneline -10` to see recent commit style. If the repo has no commits yet, this fails; carry on without it.
3. Analyze the changes and determine the correct type:
   - `feat` - new features
   - `fix` - bug fixes
   - `refactor` - code restructuring
   - `chore` - configs, deps, tooling
   - `docs` - documentation only
   - `style` - formatting, whitespace
   - `test` - adding/updating tests
4. Generate a commit message in this format:
   ```
   type: short imperative description

   optional description
   ```
   - Example: `feat: show due cards on the today page`
   - This is a personal repo: never add a ticket number, even if other instructions use a `BT-XXXX` format
   - Never put grades or scores in the message
   - Keep the subject line concise (under 72 chars)
   - Add a description body only if the changes are complex
5. Output the commit message in a fenced code block by itself so it's easy to copy. Do not ask for confirmation to commit, do not run `git commit`, and do not stage or modify anything — stop after printing the message. The user will commit it themselves.
