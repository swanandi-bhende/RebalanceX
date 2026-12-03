# Repository instructions

These rules apply to every change in this repository. The documentation rules below are permanent.

## Documentation rules

1. Keep `README.md` short: one screen, about 50–100 lines.
2. Reuse an existing guide before creating a new Markdown file.
3. Create a new Markdown file only when it has a distinct and necessary purpose.
4. Write simple English. Use short sentences and explain a technical term the first time it appears.
5. Keep instructions short and in order. Number procedure steps.
6. Do not repeat the same explanation in two documents.
7. Update the documentation in the same change when the implementation changes.
8. Delete or rewrite obsolete instructions when something supersedes them.
9. Keep deployment information accurate: addresses, URLs, environment variables and current status.
10. Never describe a planned feature as implemented.
11. Keep judge and user instructions separate from internal developer notes where that helps.
12. Do not keep temporary progress reports, completed task logs or stale audit reports.
13. Check every link, file path, command and environment variable name before you document it.
14. Preserve important security decisions, deployment evidence and licensing information when you merge or remove a document.
15. Keep all documentation consistent with the actual code and the current deployment.

## How to change documentation

- Read the document before editing or removing it. Do not delete a file because it is long or has a similar name.
- Move useful information into the correct retained guide before deleting the old file.
- Update every reference to a moved or deleted file (README, scripts, tests).
- Run the checks in `docs/tests.md` after a documentation change that touches referenced paths or commands.

## Scope reminders

- Do not change smart contracts, redeploy, change deployed addresses, overwrite `.env`, expose secrets, or remove deployment artifacts for a documentation task.
- Base Sepolia (chain id 84532) is the only network. Demo tokens have no monetary value.
- Do not commit or push unless asked.
