---
name: choose-model
description: Choose the AI model and effort level for a task from current Artificial Analysis data. Use when the owner asks to use a model, or before handing work to Codex, a subagent or another session.
---

# Choose the model and effort

If the owner named a model or an effort, use that. This is for what they left open.

1. **Say what kind of task it is**, and which score matches it:

   | Task | Score |
   | --- | --- |
   | Writing or fixing code | FrontierCode-AA |
   | Commands, servers, long tool work | Terminal-Bench |
   | Reading and reviewing a codebase | SWE-Atlas-QnA |
   | Research, writing, planning | Intelligence Index |

2. **Get today's numbers** from https://artificialanalysis.ai. Scores change every few weeks, so don't answer from memory. The home page and the leaderboard draw their charts with code, so a text reader loses most names. These have the numbers as text, for each effort level:
   - `/agents/coding-agents/comparisons/claude-code-vs-codex` for the first three rows
   - `/models/comparisons` and `/models/<model>` for the last one
   - if they don't load either, open them in a browser
3. **Keep only what we can use**: models that are available in the plan, in the tool that will do the work.
4. **Take the best score for that task. Among those within 2 points of it, take the cheapest and fastest.** More effort often adds minutes and cost, but no points. Spend more only if a mistake would be expensive.
5. **Check the limits.** With a subscription, cost per task is a hint of how fast the weekly limit runs out. If one tool is nearly out, use the other.
6. **Say it in one line**: model, effort, the score, and the date you looked.

Set it with `claude --model <model> --effort <level>` or `codex exec -m <model> -c model_reasoning_effort="<level>"`.

Example, from January 1, 2027. Look again before using it:

| | FrontierCode | Terminal | SWE-Atlas | Cost per task | Time |
| --- | --- | --- | --- | --- | --- |
| Claude Opus 5.6, high | 54 | 65 | 58 | $2.06 | 18 min |
| Claude Opus 5.6, max | 53 | 69 | 58 | $10.92 | 66 min |
| GPT-6.3 Astra, high | 44 | 67 | 50 | $2.15 | 11 min |
| GPT-6.3 Astra, max | 45 | 66 | 55 | $6.20 | 23 min |

Here, `high` is the choice for code with either one: `max` costs three to five times more for about the same score.
