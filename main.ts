// Nonogram solver for make.fun's "Build the best nonogram solver, 2 December 2026".
// One program answers every instance of a set in one run:
//   reads  /input/<id>/puzzle.txt  (or $MAKEFUN_INPUT_DIR/<id>/puzzle.txt)
//   writes /output/<id>/solution.txt (or $MAKEFUN_OUTPUT_DIR/<id>/solution.txt)
// A solution is one line a row of '#' (filled) and '.' (empty).
//
// Method (written from first principles, no copied solver code):
//   1. Exact line solving. For every row and column, a forward/backward dynamic
//      program over the clue blocks decides, for each cell, whether it can be
//      filled and whether it can be empty in some completion of that line.
//      Cells forced one way are fixed; a line with no completion is a
//      contradiction. Lines are re-solved from a work queue until a fixed point.
//   2. Cell probing. For each unknown cell, try it filled and empty with
//      propagation; a value that contradicts is ruled out (the surviving
//      trial's whole grid is adopted), and cells both trials agree on are
//      forced. Passes repeat while they move anything.
//   3. Deterministic backtracking search. At every node the grid is settled by
//      probing; then branch on the first unknown cell of the line (row or
//      column) with the fewest unknown cells, filled first, then empty. The
//      search is bounded by fixed work budgets counted in nodes and trials,
//      never by the wall clock, so two runs write byte-identical output.
// No network, no clock reads, no randomness. Node 22, standard library only.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// Fixed work budgets per puzzle (search nodes, probe trials). Deterministic:
// they depend only on the puzzle, never on timing, so repeated runs agree.
const NODE_BUDGET = 1000;
const TRIAL_BUDGET = 30000;

interface Puzzle {
  width: number;
  height: number;
  rows: number[][];
  cols: number[][];
}

function parsePuzzle(text: string): Puzzle {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0]!.trim().split(/\s+/).map(Number);
  const clue = (l: string): number[] => {
    const t = l.trim();
    if (t === '0' || t === '') return [];
    return t.split(/\s+/).map(Number);
  };
  const rows: number[][] = lines.slice(1, 1 + height).map(clue);
  const cols: number[][] = lines.slice(1 + height, 1 + height + width).map(clue);
  return { width: width!, height: height!, rows, cols };
}

// ---- scratch buffers, reused (single-threaded, calls never interleave) ----
const MAX_N = 72;
const MAX_K = 72;
const pref = new Uint8Array((MAX_N + 1) * (MAX_K + 1));
const suff = new Uint8Array((MAX_N + 1) * (MAX_K + 1));
const emptyPref = new Int32Array(MAX_N + 1);
const lineBuf = new Int8Array(MAX_N);
const forcedBuf = new Int8Array(MAX_N);
const canFillBuf = new Uint8Array(MAX_N);
const canEmptyBuf = new Uint8Array(MAX_N);

/**
 * Solve one line exactly.
 * `line` holds UNKNOWN/FILLED/EMPTY per cell, `clue` the block lengths.
 * Writes the forced value per cell into `forced` (UNKNOWN where not forced).
 * Returns 'ok', or 'bad' when no completion of the line matches the known cells.
 * Also fills canFillBuf/canEmptyBuf: whether each cell can be filled / empty
 * in some completion.
 */
function lineSolve(line: Int8Array, clue: number[], forced: Int8Array, n: number): 'ok' | 'bad' {
  const k = clue.length;
  const W = k + 1;
  // prefix sums of known-empty cells, for O(1) "block has no known-empty" tests
  emptyPref[0] = 0;
  for (let i = 0; i < n; i++) emptyPref[i + 1] = emptyPref[i] + (line[i] === EMPTY ? 1 : 0);

  // pref[i][j]: first i cells can hold the first j blocks.
  for (let j = 0; j <= k; j++) pref[j] = j === 0 ? 1 : 0;
  for (let i = 1; i <= n; i++) {
    pref[i * W + 0] = pref[(i - 1) * W + 0] && line[i - 1] !== FILLED ? 1 : 0;
    for (let j = 1; j <= k; j++) {
      let v = line[i - 1] !== FILLED && pref[(i - 1) * W + j] ? 1 : 0;
      if (!v) {
        const s = i - clue[j - 1]!;
        if (s >= 0 && emptyPref[i] - emptyPref[s] === 0) {
          if (s === 0) {
            if (j === 1) v = 1;
          } else if (line[s - 1] !== FILLED && pref[(s - 1) * W + j - 1]) {
            v = 1;
          }
        }
      }
      pref[i * W + j] = v;
    }
  }
  if (!pref[n * W + k]) return 'bad';

  // suff[i][j]: cells i..n-1 can hold blocks j..k-1.
  for (let j = 0; j <= k; j++) suff[n * W + j] = j === k ? 1 : 0;
  for (let i = n - 1; i >= 0; i--) {
    suff[i * W + k] = suff[(i + 1) * W + k] && line[i] !== FILLED ? 1 : 0;
    for (let j = k - 1; j >= 0; j--) {
      let v = line[i] !== FILLED && suff[(i + 1) * W + j] ? 1 : 0;
      if (!v) {
        const e = i + clue[j]! - 1;
        if (e < n && emptyPref[e + 1] - emptyPref[i] === 0) {
          if (e === n - 1) {
            if (j === k - 1) v = 1;
          } else if (line[e + 1] !== FILLED && suff[(e + 2) * W + j + 1]) {
            v = 1;
          }
        }
      }
      suff[i * W + j] = v;
    }
  }

  // Whether each cell can be empty: a split of the blocks around it.
  for (let p = 0; p < n; p++) {
    let ok = 0;
    if (line[p] !== FILLED) {
      for (let j = 0; j <= k; j++) {
        if (pref[p * W + j] && suff[(p + 1) * W + j]) {
          ok = 1;
          break;
        }
      }
    }
    canEmptyBuf[p] = ok;
  }
  // Whether each cell can be filled: some block covering it fits.
  for (let p = 0; p < n; p++) canFillBuf[p] = 0;
  for (let j = 0; j < k; j++) {
    const b = clue[j]!;
    for (let s = 0; s + b <= n; s++) {
      if (emptyPref[s + b] - emptyPref[s] !== 0) continue;
      const leftOk = s === 0 ? j === 0 : line[s - 1] !== FILLED && pref[(s - 1) * W + j];
      if (!leftOk) continue;
      const e = s + b;
      const rightOk = e === n ? j + 1 === k : line[e] !== FILLED && suff[(e + 1) * W + j + 1];
      if (!rightOk) continue;
      for (let p = s; p < e; p++) canFillBuf[p] = 1;
    }
  }

  for (let p = 0; p < n; p++) {
    const f = canFillBuf[p];
    const e = canEmptyBuf[p];
    if (!f && !e) return 'bad';
    forced[p] = f && !e ? FILLED : e && !f ? EMPTY : UNKNOWN;
  }
  return 'ok';
}

/** Copy one line's cells out of the grid into `buf`. */
function readLine(grid: Int8Array, W: number, isRow: boolean, idx: number, n: number, buf: Int8Array): void {
  for (let p = 0; p < n; p++) buf[p] = isRow ? grid[idx * W + p]! : grid[p * W + idx]!;
}

/**
 * Propagate exact line deductions to a fixed point, starting from `seed`
 * line ids (rows 0..H-1, columns H..H+W-1); null seeds every line.
 * Returns 'solved' | 'stuck' | 'bad'.
 */
function propagate(
  grid: Int8Array,
  W: number,
  H: number,
  rows: number[][],
  cols: number[][],
  seed: number[] | null,
): 'solved' | 'stuck' | 'bad' {
  const total = H + W;
  const inQueue = new Uint8Array(total);
  const queue: number[] = [];
  if (seed === null) {
    for (let i = 0; i < total; i++) {
      queue.push(i);
      inQueue[i] = 1;
    }
  } else {
    for (const i of seed) {
      if (!inQueue[i]) {
        queue.push(i);
        inQueue[i] = 1;
      }
    }
  }
  let head = 0;
  while (head < queue.length) {
    const id = queue[head++]!;
    inQueue[id] = 0;
    const isRow = id < H;
    const idx = isRow ? id : id - H;
    const clue = isRow ? rows[idx]! : cols[idx]!;
    const n = isRow ? W : H;
    readLine(grid, W, isRow, idx, n, lineBuf);
    if (lineSolve(lineBuf, clue, forcedBuf, n) === 'bad') return 'bad';
    for (let p = 0; p < n; p++) {
      const f = forcedBuf[p]!;
      if (f !== UNKNOWN && lineBuf[p] === UNKNOWN) {
        if (isRow) grid[idx * W + p] = f;
        else grid[p * W + idx] = f;
        const cross = isRow ? H + p : p;
        if (!inQueue[cross]) {
          queue.push(cross);
          inQueue[cross] = 1;
        }
      }
    }
  }
  for (let i = 0; i < W * H; i++) {
    if (grid[i] === UNKNOWN) return 'stuck';
  }
  return 'solved';
}

let nodesUsed = 0;
let trialsUsed = 0;

/**
 * Cell probing: propagate, then try every unknown cell filled and empty with
 * propagation. A value that contradicts is ruled out and the surviving
 * trial's whole grid is adopted; cells both trials agree on are forced.
 * Passes repeat while they move anything, within the trial budget.
 * Returns 'solved' | 'stuck' | 'bad'.
 */
function probe(
  grid: Int8Array,
  W: number,
  H: number,
  rows: number[][],
  cols: number[][],
  seed: number[] | null,
): 'solved' | 'stuck' | 'bad' {
  let r = propagate(grid, W, H, rows, cols, seed);
  if (r !== 'stuck') return r;
  let moved = true;
  while (moved) {
    moved = false;
    for (let cell = 0; cell < W * H; cell++) {
      if (grid[cell] !== UNKNOWN) continue;
      if (trialsUsed >= TRIAL_BUDGET) return 'stuck';
      const y = (cell / W) | 0;
      const x = cell % W;
      const cellSeed = [y, H + x];
      trialsUsed++;
      const gF = grid.slice();
      gF[cell] = FILLED;
      const rF = propagate(gF, W, H, rows, cols, cellSeed);
      if (rF === 'solved') {
        grid.set(gF);
        return 'solved';
      }
      if (rF === 'bad') {
        // The cell must be empty: adopt the empty trial's grid.
        if (trialsUsed >= TRIAL_BUDGET) {
          grid[cell] = EMPTY;
          const r2 = propagate(grid, W, H, rows, cols, cellSeed);
          if (r2 !== 'stuck') return r2;
          moved = true;
          continue;
        }
        trialsUsed++;
        const gE = grid.slice();
        gE[cell] = EMPTY;
        const rE = propagate(gE, W, H, rows, cols, cellSeed);
        if (rE === 'solved') {
          grid.set(gE);
          return 'solved';
        }
        if (rE === 'bad') return 'bad';
        grid.set(gE);
        moved = true;
        continue;
      }
      if (trialsUsed >= TRIAL_BUDGET) return 'stuck';
      trialsUsed++;
      const gE = grid.slice();
      gE[cell] = EMPTY;
      const rE = propagate(gE, W, H, rows, cols, cellSeed);
      if (rE === 'solved') {
        grid.set(gE);
        return 'solved';
      }
      if (rE === 'bad') {
        grid.set(gF);
        moved = true;
        continue;
      }
      let changed = false;
      for (let i = 0; i < W * H; i++) {
        if (grid[i] === UNKNOWN && gF[i] !== UNKNOWN && gF[i] === gE[i]) {
          grid[i] = gF[i];
          changed = true;
        }
      }
      if (changed) {
        moved = true;
        const r2 = propagate(grid, W, H, rows, cols, null);
        if (r2 !== 'stuck') return r2;
      }
    }
  }
  for (let i = 0; i < W * H; i++) {
    if (grid[i] === UNKNOWN) return 'stuck';
  }
  return 'solved';
}

/** The unknown cell to branch on: the first unknown cell of the line with the fewest unknown cells. */
function branchCell(grid: Int8Array, W: number, H: number): number {
  let best = -1;
  let bestCount = Infinity;
  for (let y = 0; y < H; y++) {
    let n = 0;
    let first = -1;
    for (let x = 0; x < W; x++) {
      if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestCount) {
      bestCount = n;
      best = first;
    }
  }
  for (let x = 0; x < W; x++) {
    let n = 0;
    let first = -1;
    for (let y = 0; y < H; y++) {
      if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestCount) {
      bestCount = n;
      best = first;
    }
  }
  return best;
}

function dfs(grid: Int8Array, W: number, H: number, rows: number[][], cols: number[][], seed: number[] | null): boolean {
  if (nodesUsed >= NODE_BUDGET) return false;
  nodesUsed++;
  const r = probe(grid, W, H, rows, cols, seed);
  if (r === 'solved') return true;
  if (r === 'bad') return false;
  const cell = branchCell(grid, W, H);
  if (cell < 0) return true; // no unknown cell left: solved
  const y = (cell / W) | 0;
  const x = cell % W;
  const copy = grid.slice();
  copy[cell] = FILLED;
  if (dfs(copy, W, H, rows, cols, [y, H + x])) {
    grid.set(copy);
    return true;
  }
  if (nodesUsed >= NODE_BUDGET) return false;
  grid[cell] = EMPTY;
  return dfs(grid, W, H, rows, cols, [y, H + x]);
}

function solvePuzzle(puzzle: Puzzle): Int8Array {
  const { width: W, height: H, rows, cols } = puzzle;
  const grid = new Int8Array(W * H);
  nodesUsed = 0;
  trialsUsed = 0;
  if (!dfs(grid, W, H, rows, cols, null)) {
    // Budget exhausted: keep a well-formed grid, unknowns as empty. A wrong
    // grid scores 0 for this puzzle, but the answer stays in the stated format.
    for (let i = 0; i < W * H; i++) {
      if (grid[i] === UNKNOWN) grid[i] = EMPTY;
    }
  }
  return grid;
}

function main(): void {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  for (const id of readdirSync(I).sort()) {
    let text: string;
    try {
      text = readFileSync(join(I, id, 'puzzle.txt'), 'utf8');
    } catch {
      continue;
    }
    const puzzle = parsePuzzle(text);
    const grid = solvePuzzle(puzzle);
    const rowsOut: string[] = [];
    for (let y = 0; y < puzzle.height; y++) {
      let line = '';
      for (let x = 0; x < puzzle.width; x++) {
        line += grid[y * puzzle.width + x] === FILLED ? '#' : '.';
      }
      rowsOut.push(line);
    }
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), rowsOut.join('\n') + '\n');
  }
}

main();
