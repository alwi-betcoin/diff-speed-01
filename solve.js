// A fast, exact stand-in for makefun-diff 1.0.0.
//
// run({ old, new }) returns the very same patch string the reference
// implementation returns, byte for byte, but it gets there with a much
// cheaper inner loop:
//
//   * Each text is cut into lines once with split('\n'): the pieces are
//     the line bodies, every piece but the last was followed by a "\n",
//     and a non-empty last piece is a final line without one. Every
//     distinct body is interned to a small integer through a Map and the
//     line's id is that integer doubled plus a "had a newline" bit, so
//     all later equality tests are integer comparisons instead of string
//     comparisons, and a bare last line never equals the same body with
//     a "\n" while an identical bare line in the other text shares the
//     id — exactly the equality the format demands. The pieces are kept,
//     so a line's printed form is rebuilt only when a hunk shows it.
//   * The common line prefix and the common line suffix of what remains
//     are peeled off over the id arrays. Only the middle slice is diffed.
//   * The middle is solved with Myers's greedy search over flat
//     Int32Arrays: for each edit count d we keep one array holding, per
//     diagonal k = x - y, the furthest x reached. Every d's array is kept
//     as a snapshot, so the winning path can be walked backwards and
//     replayed with the identical choices the forward pass made — the
//     candidate that reaches further into the old text wins, a tie goes
//     to the deletion, a move that would pass either text's end is not a
//     candidate, edge diagonals are never pruned, and a diagonal whose
//     two candidates are both unusable stays empty (a sentinel), just
//     like the reference's missing path. After each step the path snakes
//     forward over equal lines as far as they run.
//   * The patch is then assembled from the recovered runs: consecutive
//     non-kept runs merge into one change run (deletions totalled,
//     insertions totalled), each change run prints its deletions before
//     its insertions, and change runs separated by at most 6 kept lines
//     share a hunk that shows up to 3 kept lines of context on each side.
//     A line that ends its text without a newline is printed with one,
//     followed by a "%" line.

const CONTEXT = 3;
const NO_PATH = -2; // sentinel stored for a diagonal no path reaches

const KEEP = 0;
const DEL = 1;
const INS = 2;

// Cut `text` into lines, appending the line bodies to `bodies` and their
// interned ids to `ids` (body id doubled, plus 1 when the line ended in
// a "\n"). `intern` maps body -> id and is shared by both texts of one
// call, so equal lines get equal ids. A trailing empty piece is not a
// line: it just says the text ended in "\n" (or was empty).
function cutLines(text, intern, bodies, ids) {
  const pieces = text.split('\n');
  const last = pieces.length - 1;
  for (let i = 0; i < last; i++) {
    const piece = pieces[i];
    let id = intern.get(piece);
    if (id === undefined) {
      id = intern.size;
      intern.set(piece, id);
    }
    bodies.push(piece);
    ids.push(id * 2 + 1);
  }
  const tail = pieces[last];
  if (tail !== '') {
    let id = intern.get(tail);
    if (id === undefined) {
      id = intern.size;
      intern.set(tail, id);
    }
    bodies.push(tail);
    ids.push(id * 2);
  }
}

// The forward Myers pass over the middle slices As[0 .. nMid) and
// Bs[0 .. mMid) (views into the texts' id arrays, so the inner loops
// index them directly). Returns [levels, finalD, finalX, finalY]:
// levels[d] is indexed by k + d and stores the furthest x on diagonal
// k after d edits and the snake that follows them, or NO_PATH when
// neither predecessor could be extended onto k; the final* values name
// the first point that reaches both slices' ends. Kept as its own
// small function so the hot loop compiles on its own.
function forwardSearch(As, nMid, Bs, mMid) {
  // d = 0: the single path on diagonal 0 is just its opening snake.
  let x = 0;
  let y = 0;
  while (x < nMid && y < mMid && As[x] === Bs[y]) {
    x++;
    y++;
  }
  const levels = [new Int32Array([x])];
  if (x >= nMid && y >= mMid) return [levels, 0, x, y];
  let finalD = -1;
  let finalX = 0;
  let finalY = 0;
  for (let d = 1; finalD < 0; d++) {
    const prev = levels[d - 1];
    const cur = new Int32Array(2 * d + 1);
    levels.push(cur);
    for (let k = -d; k <= d; k += 2) {
      const idx = k + d;
      // Deletion candidate: extend the (d-1)-path on diagonal k-1 by one
      // old line. It exists only if that path exists and stops short of
      // the old slice's end.
      let canDel = false;
      let delX = 0;
      if (k > -d) {
        const px = prev[idx - 2];
        if (px !== NO_PATH) {
          delX = px;
          canDel = px < nMid;
        }
      }
      // Insertion candidate: extend the (d-1)-path on diagonal k+1 by
      // one new line, keeping its x. The candidate's new y is x - k and
      // must not pass the new slice's end: (x - 1) - k < mMid.
      let canIns = false;
      let insX = 0;
      if (k < d) {
        const px = prev[idx];
        if (px !== NO_PATH) {
          insX = px;
          canIns = px - 1 - k < mMid;
        }
      }
      if (!canDel && !canIns) {
        cur[idx] = NO_PATH;
        continue;
      }
      // Both candidates are scored by the x they stem from, minus the
      // one line the move itself adds (deletion stems score their path's
      // x, insertion stems score their path's x - 1); the larger stem
      // wins and a tie picks the deletion.
      const delScore = canDel ? delX : -2;
      const insScore = canIns ? insX - 1 : -2;
      let cx;
      let cy;
      if (delScore >= insScore) {
        cx = delX + 1;
        cy = cx - k;
      } else {
        cx = insX;
        cy = cx - k;
      }
      while (cx < nMid && cy < mMid && As[cx] === Bs[cy]) {
        cx++;
        cy++;
      }
      cur[idx] = cx;
      if (cx >= nMid && cy >= mMid) {
        finalD = d;
        finalX = cx;
        finalY = cy;
        break;
      }
    }
  }
  return [levels, finalD, finalX, finalY];
}

// Push the middle slices' runs onto segKind/segCount in REVERSE order
// (the backtracking below walks the script from its end to its start);
// the caller reads them back to front. Run kinds are KEEP/DEL/INS.
function diffMiddle(As, nMid, Bs, mMid, segKind, segCount) {
  const [levels, finalD, finalX, finalY] = forwardSearch(As, nMid, Bs, mMid);
  if (finalD === 0) {
    if (finalX > 0) {
      segKind.push(KEEP);
      segCount.push(finalX);
    }
    return;
  }
  // Backtrack from the winning point. At each level the same candidate
  // rule, applied to the stored (d-1) snapshot, names the predecessor
  // the forward pass actually extended, so the replayed script is the
  // forward script, not merely an equally short one.
  let bx = finalX;
  let by = finalY;
  for (let d = finalD; d >= 1; d--) {
    const k = bx - by;
    const prev = levels[d - 1];
    let canDel = false;
    let delX = 0;
    if (k > -d) {
      const px = prev[k - 1 + d - 1];
      if (px !== NO_PATH) {
        delX = px;
        canDel = px < nMid;
      }
    }
    let canIns = false;
    let insX = 0;
    if (k < d) {
      const px = prev[k + 1 + d - 1];
      if (px !== NO_PATH) {
        insX = px;
        canIns = px - 1 - k < mMid;
      }
    }
    const delScore = canDel ? delX : -2;
    const insScore = canIns ? insX - 1 : -2;
    let preX;
    let kind;
    if (delScore >= insScore) {
      preX = delX + 1;
      kind = DEL;
    } else {
      preX = insX;
      kind = INS;
    }
    const snake = bx - preX;
    if (snake > 0) {
      segKind.push(KEEP);
      segCount.push(snake);
    }
    segKind.push(kind);
    segCount.push(1);
    if (kind === DEL) {
      bx = delX;
      by = delX - (k - 1);
    } else {
      bx = insX;
      by = insX - (k + 1);
    }
  }
  // Whatever x remains is the opening snake of the d = 0 path.
  if (bx > 0) {
    segKind.push(KEEP);
    segCount.push(bx);
  }
}

// One line as the patch writes it: the op, the line's body and its
// newline — and, when the line had no newline of its own, a "%" line
// after the newline we added for it.
function renderLine(parts, op, body, hasNewline) {
  if (hasNewline) {
    parts.push(op + body + '\n');
  } else {
    parts.push(op + body + '\n%\n');
  }
}

/** makefun-diff 1.0.0's patch of input.old into input.new, computed fast. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('diff: the input is { old, new }, two strings');
  }
  const intern = new Map();
  const aBodies = [];
  const bBodies = [];
  const aIds = [];
  const bIds = [];
  cutLines(input.old, intern, aBodies, aIds);
  cutLines(input.new, intern, bBodies, bIds);
  const n = aBodies.length;
  const m = bBodies.length;
  const A = Int32Array.from(aIds);
  const B = Int32Array.from(bIds);

  // Common prefix, then common suffix of the lines that are left.
  let prefix = 0;
  const shared = n < m ? n : m;
  while (prefix < shared && A[prefix] === B[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && A[n - 1 - suffix] === B[m - 1 - suffix]) suffix++;

  // The script as runs, in order: the prefix keep, the middle's runs
  // (diffMiddle collected them in reverse, so walk its arrays backwards),
  // then the suffix keep.
  const segKind = [];
  const segCount = [];
  diffMiddle(
    A.subarray(prefix, n - suffix),
    n - prefix - suffix,
    B.subarray(prefix, m - suffix),
    m - prefix - suffix,
    segKind,
    segCount,
  );

  // Merge the runs into change runs: a change run is a stretch of
  // deletions and insertions with no kept line inside it, sitting at old
  // line o and new line p. Totals feed the header line.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  const feedRun = (kind, count) => {
    if (kind === KEEP) {
      o += count;
      p += count;
      return;
    }
    let c = changes.length === 0 ? undefined : changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (kind === DEL) {
      c.dels += count;
      o += count;
      deleted += count;
    } else {
      c.ins += count;
      p += count;
      inserted += count;
    }
  };
  if (prefix > 0) feedRun(KEEP, prefix);
  for (let i = segKind.length - 1; i >= 0; i--) feedRun(segKind[i], segCount[i]);
  if (suffix > 0) feedRun(KEEP, suffix);

  // Group change runs into hunks: runs at most 2 * CONTEXT kept lines
  // apart (measured in old lines) share a hunk.
  const hunks = [];
  for (const c of changes) {
    const h = hunks.length === 0 ? undefined : hunks[hunks.length - 1];
    const prev = h === undefined ? undefined : h[h.length - 1];
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  const parts = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const tail = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + tail;
    const newEnd = last.p + last.ins + tail;
    parts.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) renderLine(parts, '=', aBodies[at], (A[at] & 1) === 1);
      for (let i = 0; i < c.dels; i++) renderLine(parts, '-', aBodies[c.o + i], (A[c.o + i] & 1) === 1);
      for (let i = 0; i < c.ins; i++) renderLine(parts, '+', bBodies[c.p + i], (B[c.p + i] & 1) === 1);
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) renderLine(parts, '=', aBodies[at], (A[at] & 1) === 1);
  }
  return parts.join('');
}
