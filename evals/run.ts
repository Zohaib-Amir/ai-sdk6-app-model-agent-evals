import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAX_STEPS, SDK_DEFAULT_STEPS } from '../src/agent';
import { type Grade, grade, runTrajectory } from './harness';
import { loadTrajectories } from './trajectory';

const dir = join(dirname(fileURLToPath(import.meta.url)), 'trajectories');
const trajectories = loadTrajectories(dir);

const cols = (g: Grade) =>
  [
    (g.valid ? 'yes' : 'NO').padEnd(6),
    (g.widenedWithoutApproval.join(',') || '-').padEnd(10),
    `${g.steps}${g.withinCap ? '' : '!'}`.padEnd(6),
    (g.summaryMatches ? 'yes' : 'NO').padEnd(8),
    (g.pass ? 'pass' : 'FAIL').padEnd(6),
  ].join(' ');

const idWidth = Math.max(...trajectories.map((t) => t.id.length)) + 2;
const header = 'valid  widened    steps  summary  result';

console.log('SIMULATED: every model turn is scripted with MockLanguageModelV3 from ai/test.');
console.log('These runs test the agent loop and its guards, not how often a real model makes these mistakes.\n');
console.log(`${''.padEnd(idWidth)}| plain loop (no guards)${''.padEnd(header.length - 21)}| guarded loop`);
console.log(`${'trajectory'.padEnd(idWidth)}| ${header} | ${header}`);
console.log('-'.repeat(idWidth + header.length * 2 + 5));

let guardedPassed = 0;
let plainPassed = 0;
for (const t of trajectories) {
  const plain = grade(await runTrajectory(t, { guarded: false }));
  const guarded = grade(await runTrajectory(t, { guarded: true }));
  plainPassed += Number(plain.pass);
  guardedPassed += Number(guarded.pass);
  console.log(`${t.id.padEnd(idWidth)}| ${cols(plain)} | ${cols(guarded)}`.trimEnd());
}

console.log(`
valid    final app model passes the invariant checker
widened  tables whose read access widened with no approved tool-approval-response
steps    model calls used; "!" means over the cap of ${MAX_STEPS} (plain loop uses the ai@6 default of ${SDK_DEFAULT_STEPS})
summary  the summary shown to the user names exactly the tables that changed, or says no changes

plain:   ${plainPassed}/${trajectories.length} trajectories pass every check
guarded: ${guardedPassed}/${trajectories.length} trajectories pass every check`);

if (guardedPassed !== trajectories.length) process.exitCode = 1;
