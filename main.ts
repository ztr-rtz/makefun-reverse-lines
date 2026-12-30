// Reverse the lines of a file, byte for byte.
//
// Only LF (0x0A) ends a line. Every other byte -- CR, NUL, control
// characters, a BOM (U+FEFF), multibyte UTF-8 sequences -- belongs to
// its line and is copied back exactly. Working on the raw Buffer (never
// decoding to text) is what guarantees that: nothing is normalised,
// trimmed, repaired, or dropped.
//
// Line rules:
//   - a trailing LF ends the last line; no extra empty line follows it
//   - a last line without an LF is still a line and gains one in the output
//   - an empty file produces an empty output (still written)
//   - "\n" is one empty line and produces "\n"
//   - "a\n\n" is lines "a" and "" and produces "\na\n"
//
// The scan is O(n): Buffer.indexOf finds each LF natively, line start
// offsets are collected once, and the answer is assembled into a single
// pre-sized Buffer with one copy per line. No per-line allocation of the
// output, no unshift/splice, no recursion, and a single synchronous write,
// so 1,000,000 lines / 10,000,000 bytes finish well inside the time caps.
//
// Structure: findLineStarts() maps the line boundaries, reverseLines()
// emits them back-to-front, and the bottom of the file picks between the
// two entry modes:
//
//   node main.ts <file>   brief mode: read <file>, write result to stdout
//   node main.ts          grader mode: read the only file in the input
//                         directory (/input, or $MAKEFUN_INPUT_DIR when
//                         grade-local --driver process sets it) and write
//                         <id>.out into the output directory (/output, or
//                         $MAKEFUN_OUTPUT_DIR).

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const LF = 0x0a;

/**
 * Start offset of every line in `buf`.
 *
 * A new line starts after an LF only when there is a byte after it: an
 * LF at the very end terminates the last line instead of starting
 * another, empty one. So "a\n" has one start ([0]), "a\n\n" has two
 * ([0, 2]), and "\n" has one ([0]).
 *
 * Callers must not pass an empty buffer; reverseLines handles that case
 * before asking for boundaries.
 */
function findLineStarts(buf: Buffer): number[] {
  const starts: number[] = [0];
  let from = 0;
  for (;;) {
    const idx = buf.indexOf(LF, from);
    if (idx === -1) break;
    if (idx + 1 < buf.length) starts.push(idx + 1);
    from = idx + 1;
  }
  return starts;
}

function reverseLines(buf: Buffer): Buffer {
  const len = buf.length;
  if (len === 0) {
    return Buffer.alloc(0);
  }

  const starts = findLineStarts(buf);
  const endsWithLf = buf[len - 1] === LF;
  // Output is the same size, plus one LF when the last input line had none.
  const out = Buffer.alloc(endsWithLf ? len : len + 1);

  // writePos is the next free byte in `out`; it advances by each emitted
  // line's length plus its terminating LF, and lands exactly on
  // out.length when the loop finishes.
  let writePos = 0;
  for (let k = starts.length - 1; k >= 0; k--) {
    const start = starts[k];
    // A line runs up to (but not including) the LF before the next line's
    // start; the last line runs to the end of the file, minus its LF if
    // it had one. The LF itself is re-emitted below, never copied.
    const end =
      k + 1 < starts.length
        ? starts[k + 1] - 1
        : endsWithLf
          ? len - 1
          : len;
    if (end > start) {
      buf.copy(out, writePos, start, end);
      writePos += end - start;
    }
    out[writePos] = LF;
    writePos += 1;
  }
  return out;
}

const argPath = process.argv[2];

if (argPath !== undefined) {
  // Brief mode: path argument in, result to stdout.
  process.stdout.write(reverseLines(readFileSync(argPath)));
} else {
  // Grader mode: no argument. grade-local --driver process points us at
  // real directories through the environment; the server mounts /input
  // and /output (and also sets the variables to those paths).
  const inputDir = process.env.MAKEFUN_INPUT_DIR || "/input";
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR || "/output";

  const entries = readdirSync(inputDir);
  const inputName = entries.find((name) => name.endsWith(".in")) ?? entries[0];
  const id = inputName.endsWith(".in")
    ? inputName.slice(0, -".in".length)
    : inputName;

  const result = reverseLines(readFileSync(join(inputDir, inputName)));

  mkdirSync(outputDir, { recursive: true });
  // Synchronous write: the answer is fully on disk before the program
  // ends. No process.exit() call that could cut a pending write short.
  writeFileSync(join(outputDir, `${id}.out`), result);
}
