# hermes-avatar — agent notes

## Two-agent coordination (Hermes + Claude Code)

One agent per repo at a time. Take `.agent-lock`, drop it when done:

- If `.agent-lock` exists → STOP, edit nothing, do not overwrite; report "blocked by <name>". Timestamp >6 h old = stale (confirm with the human, then remove).
- If absent → write `agent=<name> time=<iso>`, do the work, then `rm .agent-lock`.
- Never commit straight to `main` — branch `hermes/<slug>` or `claude/<slug>`, merge after review.
- Merge conflict you can't resolve cleanly → hand to `agent-merge-conflict-arbiter`; never `push --force`.
- Cross-agent notes → shared Obsidian vault `Agents/<agent>/YYYY-MM-DD.md`, not chat.
