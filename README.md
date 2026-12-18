# ai-sdk6-app-model-agent-evals

A [Vercel AI SDK v6](https://ai-sdk.dev/v6/docs/ai-sdk-core/tools-and-tool-calling) `ToolLoopAgent` (`ai@6.0.350`) that edits a sample app model: roles, and tables with fields and per-table read/write rules. [Scram's security page](https://www.scram.com/safety) describes built-in sign-in, access control and data protection; this sample is an independent, table-level take on access rules.

The guarded loop (`src/agent.ts`, `src/tools.ts`):

- six Zod-typed tools; each edit runs on a copy and commits only if the invariant checker passes, otherwise returns `{ ok: false, error }`
- `deleteTable` and any `setRule` that widens read access use `needsApproval`
- a custom `StopCondition` halts when a failing call repeats; `stepCountIs(8)` caps the whole run, approvals included
- `experimental_repairToolCall` fixes tool names that differ only by case or separators
- the user-facing summary is built from the diff, not the model's text

## Run

```sh
npm install
npm run eval   # offline, no API keys; exits 1 if any guarded check fails
npm test       # unit tests and an ai@6 characterization test
```

## Output

`npm run eval` replays 10 scripted `MockLanguageModelV3` trajectories (`evals/trajectories/`) through a plain loop (no guards, SDK defaults) and the guarded loop, printing: final model valid, read access widened without approval, steps used, summary matches diff. Current result: plain 3/10, guarded 10/10.

`test/ai-sdk-invalid-tool-calls.test.ts` pins what 6.0.350 does with an unknown tool or schema-invalid input: no throw, a `tool-error` part, the loop continues.

## What this does not show

- Trajectories are simulated and ignore tool results: they test the harness, not how often real models make these mistakes.
- `createAgent` accepts any `LanguageModel`, but no live model was run, so there are no live numbers.
- The summary check only matches table names in text.
- Widening write access needs no approval.
- Next: replay recorded real-model runs through the same checks.
