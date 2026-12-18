import {
  type LanguageModel,
  type ModelMessage,
  NoSuchToolError,
  type StopCondition,
  stepCountIs,
  type ToolApprovalResponse,
  type ToolCallRepairFunction,
  type ToolSet,
  ToolLoopAgent,
} from 'ai';
import { z } from 'zod';
import { type AppModel, diffModels, summarize } from './app-model';
import { type AppTools, createTools, isFailedOutcome, type Store } from './tools';

export const MAX_STEPS = 8;
// What ai@6 ToolLoopAgent uses when stopWhen is not set.
export const SDK_DEFAULT_STEPS = 20;

const INSTRUCTIONS = `You edit an app model made of roles and tables. Each table has fields and
separate read and write rules. Call getAppModel before editing. Make only the change the user asked
for. If a tool returns ok: false, read the details and fix the call instead of repeating it.`;

function callKey(toolName: string, input: unknown): string {
  return `${toolName} ${JSON.stringify(input)}`;
}

/**
 * Stop when the model sends the same tool call (same name, same input) that already failed,
 * either as an SDK tool-error (unknown tool, bad input, thrown error) or as an ok: false result.
 */
export function repeatedInvalidCall<TOOLS extends ToolSet>(times = 2): StopCondition<TOOLS> {
  return ({ steps }) => {
    const failures = new Map<string, number>();
    for (const step of steps) {
      for (const part of step.content) {
        const failed =
          part.type === 'tool-error' || (part.type === 'tool-result' && isFailedOutcome(part.output));
        if (!failed) continue;
        const key = callKey(part.toolName, part.input);
        const count = (failures.get(key) ?? 0) + 1;
        if (count >= times) return true;
        failures.set(key, count);
      }
    }
    return false;
  };
}

const normalize = (name: string) => name.replace(/[_\-\s]/g, '').toLowerCase();

/**
 * Repairs only tool names that differ from a real tool by case or separators (add_field -> addField).
 * Unknown tools and bad inputs are left alone; the SDK turns them into tool-error parts.
 */
export const repairToolName: ToolCallRepairFunction<AppTools> = async ({ toolCall, tools, error }) => {
  if (!NoSuchToolError.isInstance(error)) return null;
  const match = Object.keys(tools).find((name) => normalize(name) === normalize(toolCall.toolName));
  return match ? { ...toolCall, toolName: match } : null;
};

export function createAgent(model: LanguageModel, store: Store, { guarded }: { guarded: boolean }) {
  return new ToolLoopAgent({
    model,
    instructions: INSTRUCTIONS,
    tools: createTools(store, { guarded }),
    // The step budget is passed per call so the cap covers the whole run, including the
    // extra generate() calls made after each approval.
    callOptionsSchema: z.object({ stepsLeft: z.number().int().positive() }),
    prepareCall: ({ options, ...rest }) => ({
      ...rest,
      stopWhen: guarded
        ? [stepCountIs(options.stepsLeft), repeatedInvalidCall()]
        : stepCountIs(SDK_DEFAULT_STEPS),
    }),
    experimental_repairToolCall: guarded ? repairToolName : undefined,
  });
}

export type ApprovalPolicy = (call: { toolName: string; input: unknown }) => boolean;

export type RunResult = {
  before: AppModel;
  after: AppModel;
  steps: number;
  messages: ModelMessage[];
  modelText: string;
  /** Guarded loop: built from the diff. Plain loop: the model's last text. */
  summary: string;
};

/**
 * Runs the agent until it stops without pending approvals, asking `approve` about each
 * approval request and sending the decision back as a tool-approval-response.
 */
export async function runAgent(
  model: LanguageModel,
  initial: AppModel,
  prompt: string,
  { guarded, approve }: { guarded: boolean; approve: ApprovalPolicy },
): Promise<RunResult> {
  const store: Store = { model: structuredClone(initial) };
  const agent = createAgent(model, store, { guarded });
  const messages: ModelMessage[] = [{ role: 'user', content: prompt }];
  let steps = 0;
  let modelText = '';

  for (;;) {
    const result = await agent.generate({ messages, options: { stepsLeft: MAX_STEPS - steps } });
    steps += result.steps.length;
    modelText = result.text;
    messages.push(...result.response.messages);

    const requests = result.content.filter((p) => p.type === 'tool-approval-request');
    if (requests.length === 0 || steps >= MAX_STEPS) break;
    const responses: ToolApprovalResponse[] = requests.map((r) => ({
      type: 'tool-approval-response',
      approvalId: r.approvalId,
      approved: approve({ toolName: r.toolCall.toolName, input: r.toolCall.input }),
    }));
    messages.push({ role: 'tool', content: responses });
  }

  const summary = guarded ? summarize(diffModels(initial, store.model)) : modelText;
  return { before: initial, after: store.model, steps, messages, modelText, summary };
}
