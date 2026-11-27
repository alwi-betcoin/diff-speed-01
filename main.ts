// Driver for the diff-speed entry: the harness runs `node /bot/main.ts`
// (Node 22). It loads every case from cases.json in the input directory,
// answers each one on its own with run() from ./solve.js, and writes the
// answers, in the cases' order, as one JSON array to answers.json in the
// output directory. Outside the sandbox the directories come from
// MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR; inside they are /input and
// /output.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setFlagsFromString } from 'node:v8';

// Turn V8's incremental marking off before solve.js is loaded, so the
// whole run works under the same garbage-collection behaviour as the
// house baseline's driver.
setFlagsFromString('--no-incremental-marking');

const { run } = (await import(new URL('./solve.js', import.meta.url).href)) as {
  run: (input: unknown) => unknown;
};

const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const cases = JSON.parse(readFileSync(join(inputDir, 'cases.json'), 'utf8')) as {
  id: string;
  input: unknown;
}[];

const answers: unknown[] = [];
for (const c of cases) answers.push(run(c.input));

writeFileSync(join(outputDir, 'answers.json'), JSON.stringify(answers));
