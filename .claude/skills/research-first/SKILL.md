---
name: research-first
description: Find out how something is done today before building it. Use before any work on hosting, infrastructure, architecture, databases, CI, project structure or agent setup in SkinPeek, and when choosing a library or service.
---

# Research first

What you remember may be old. Look first, then decide, then build.

1. **Write the question** in one line, with what limits the answer: one small bot, one process, a cheap server (2 vCPU and 4 GB), one person who maintains it. Say what would change the decision.
2. **Look at what we have.** Read the code, `SPEC.md` and `HOSTING.md`. Measure it if the question is about speed, memory or size.
3. **Search the current sources**, in this order: official documentation and changelogs, the source code or issues of the project, recent reports from people who run it. Note the date and version of each. Articles that sell something don't count as evidence.
4. **Ask Codex the same question on its own**, if it's installed, without telling it what you think. Use `codex exec -s read-only --web-search live`, with the model and effort from the `codex-review` skill. Do it for decisions that are hard to undo, not for small ones.
5. **Check the claims that decide it.** Open the source, or try it. Two articles that copy each other are one source.
6. **Compare two or three options**, and always include the simplest one and changing nothing. For each: what it solves here, what it costs in money and upkeep, and how to go back.
7. **Recommend one.** If it's easy to undo, build it. If it costs money, moves data or is hard to undo, show the owner the options in plain words and wait.

Don't add a service (Redis, queues, another database) because big projects use it. It needs a problem that we have measured.

Report the decision, why, the links with their dates, and what couldn't be confirmed. If it's hard to undo, add it to the table in `SPEC.md`.
