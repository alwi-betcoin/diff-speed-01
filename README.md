# diff-speed-01
[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/alwi-betcoin/diff-speed-01/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/alwi-betcoin/diff-speed-01/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

A faster drop-in replacement for makefun-diff 1.0.0: `solve.js` exports
`run({ old, new })` and returns exactly the patch string makefun-diff
1.0.0 returns for the same input — same line tokenisation, same Myers
edit script (including its deletion-wins tie-break), same hunks and
context — while `main.ts` is the program/v1 driver that reads
`/input/cases.json` and writes `/output/answers.json`.

How it gets its speed:

- Lines are interned to integer ids through a `Map`, so every equality
  test inside the diff is an integer comparison, not a string compare.
- The common prefix and suffix are peeled off over the id arrays, and
  Myers's greedy search runs only on the slice between them.
- The search keeps its furthest-x table in flat `Int32Array` snapshots,
  one per edit count, with no per-step object allocation; the winning
  path is recovered by walking the snapshots backwards and replaying
  the exact same candidate choices, so the script — and therefore the
  patch — matches the reference bit for bit.
