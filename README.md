# Nonogram Solver — make.fun bounty

[![make.fun bounty](https://img.shields.io/badge/make.fun-bounty-blue)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

A fast, deterministic nonogram (paint-by-numbers) solver written in TypeScript
for Node 22, built for make.fun's **"Build the best nonogram solver, 2
December 2026"** bounty ($150 in USDC, 50 paid places).

## What it does

`main.ts` reads every instance of a set from `/input/<id>/puzzle.txt` and writes
its answer to `/output/<id>/solution.txt` — one line a row of `#` (filled) and
`.` (empty) — within a single 60-second wall budget for the whole set, with no
network and no clock reads, so two runs write byte-identical output.

## How it solves

Written from first principles (no copied solver code):

1. **Exact line solving.** For every row and column, a forward/backward dynamic
   program over the clue blocks decides, for each cell, whether it can be
   filled and whether it can be empty in some completion of that line. Cells
   forced one way are fixed; a line with no completion is a contradiction.
   Lines are re-solved from a work queue until a fixed point.
2. **Cell probing.** For each unknown cell, try it filled and empty with
   propagation; a value that contradicts is ruled out (the surviving trial's
   whole grid is adopted), and cells both trials agree on are forced. Passes
   repeat while they move anything.
3. **Deterministic backtracking search.** At every node the grid is settled by
   probing, then it branches on the first unknown cell of the line (row or
   column) with the fewest unknown cells, filled first, then empty. The search
   is bounded by fixed work budgets counted in nodes and trials, never by the
   wall clock.

## Local verification

On the kit's practice set (10 puzzles, mixed sizes up to 70×70) it solves 6 of
10 for a score of 600,000 / 1,000,000 — three times the house baseline
(line-guess 1.0.0, 200,000) — in about 24 seconds on this machine, inside the
60-second budget:

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## Entry

- Competition: [nonogram-solver-01-run-20261202](https://make.fun/bounty/nonogram-solver-01-run-20261202)
- License: MIT
