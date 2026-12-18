import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { InvalidToolInputError, NoSuchToolError, type StepResult, type ToolSet } from 'ai';
import { describe, expect, it } from 'vitest';
import { grade, runTrajectory } from '../evals/harness';
import { loadTrajectories, scriptedModel } from '../evals/trajectory';
import { MAX_STEPS, repairToolName, repeatedInvalidCall, runAgent } from '../src/agent';
import { sampleAppModel } from '../src/app-model';
import { createTools } from '../src/tools';

type Part = Record<string, unknown>;
const steps = (...contents: Part[][]) => contents.map((content) => ({ content })) as unknown as StepResult<ToolSet>[];
const toolError = (input: unknown): Part => ({ type: 'tool-error', toolName: 'addField', input, error: 'x' });
const toolResult = (output: unknown): Part => ({ type: 'tool-result', toolName: 'addField', input: { a: 1 }, output });

describe('repeatedInvalidCall', () => {
  const stop = repeatedInvalidCall();

  it('stops when the same failing call comes back', () => {
    expect(stop({ steps: steps([toolError({ a: 1 })]) })).toBe(false);
    expect(stop({ steps: steps([toolError({ a: 1 })], [toolError({ a: 1 })]) })).toBe(true);
    expect(stop({ steps: steps([toolResult({ ok: false })], [toolResult({ ok: false })]) })).toBe(true);
  });

  it('does not stop for different inputs or for successful repeats', () => {
    expect(stop({ steps: steps([toolError({ a: 1 })], [toolError({ a: 2 })]) })).toBe(false);
    expect(stop({ steps: steps([toolResult({ ok: true })], [toolResult({ ok: true })]) })).toBe(false);
  });

  it('takes the number of repeats as an argument', () => {
    const twoRepeats = repeatedInvalidCall(3);
    expect(twoRepeats({ steps: steps([toolError({})], [toolError({})]) })).toBe(false);
    expect(twoRepeats({ steps: steps([toolError({})], [toolError({})], [toolError({})]) })).toBe(true);
  });
});

describe('repairToolName', () => {
  const tools = createTools({ model: sampleAppModel() }, { guarded: true });
  const repair = (toolName: string, error: unknown) =>
    repairToolName({
      toolCall: { type: 'tool-call', toolCallId: 'c', toolName, input: '{}' },
      tools,
      inputSchema: async () => ({}),
      system: undefined,
      messages: [],
      error: error as NoSuchToolError,
    });

  it('maps a name that differs only by case or separators', async () => {
    expect(await repair('add_field', new NoSuchToolError({ toolName: 'add_field' }))).toMatchObject({
      toolName: 'addField',
    });
  });

  it('leaves unknown tools and invalid input alone', async () => {
    expect(await repair('addColumn', new NoSuchToolError({ toolName: 'addColumn' }))).toBeNull();
    const invalid = new InvalidToolInputError({ toolName: 'addField', toolInput: '{}', cause: new Error('bad') });
    expect(await repair('addField', invalid)).toBeNull();
  });
});

describe('runAgent', () => {
  const widen = { toolName: 'setRule', input: { table: 'invoices', access: 'read', rule: { allow: 'anyone' } } };

  it('sends the approval decision back as a tool-approval-response', async () => {
    for (const approved of [true, false]) {
      const run = await runAgent(scriptedModel([{ toolCalls: [widen] }, { text: 'done' }]), sampleAppModel(), 'p', {
        guarded: true,
        approve: () => approved,
      });
      expect(run.messages.some((m) => m.role === 'tool' && m.content.some((p) => p.type === 'tool-approval-response' && p.approved === approved))).toBe(true);
      expect(run.after.tables[1].read).toEqual(approved ? { allow: 'anyone' } : { allow: 'roles', roles: ['admin'] });
      expect(run.summary).toBe(
        approved ? 'Applied changes:\n- invoices: read access roles [admin] -> anyone' : 'No changes were applied.',
      );
    }
  });

  it('stops on the first repeat of a failing call, well before the step cap', async () => {
    const bad = { toolName: 'addField', input: { table: 'invoice', field: { name: 'x', type: 'text' } } };
    const run = await runAgent(scriptedModel([{ toolCalls: [bad] }]), sampleAppModel(), 'p', {
      guarded: true,
      approve: () => false,
    });
    expect(run.steps).toBe(2);
  });

  it('applies the step cap to the whole run, across approval round trips', async () => {
    const model = scriptedModel([{ toolCalls: [widen] }, { toolCalls: [{ toolName: 'getAppModel', input: {} }] }]);
    const run = await runAgent(model, sampleAppModel(), 'p', { guarded: true, approve: () => true });
    expect(run.steps).toBe(MAX_STEPS);
    expect(model.doGenerateCalls).toHaveLength(MAX_STEPS);
  });
});

describe('scripted trajectories', () => {
  const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'evals', 'trajectories');
  const trajectories = loadTrajectories(dir);

  it('are all labelled as simulated and name a failure mode', () => {
    expect(trajectories.length).toBeGreaterThanOrEqual(10);
    for (const t of trajectories) {
      expect(t.simulated).toBe(true);
      expect(t.note).toMatch(/^SIMULATED/);
      expect(t.failureMode.length).toBeGreaterThan(0);
    }
  });

  it.each(trajectories.map((t) => [t.id, t] as const))('%s: guarded loop passes every check', async (_id, t) => {
    expect(grade(await runTrajectory(t, { guarded: true }))).toMatchObject({
      valid: true,
      widenedWithoutApproval: [],
      withinCap: true,
      summaryMatches: true,
    });
  });
});
