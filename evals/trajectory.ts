import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { MockLanguageModelV3 } from 'ai/test';
import { z } from 'zod';

type GenerateResult = Awaited<ReturnType<MockLanguageModelV3['doGenerate']>>;

const Turn = z.union([
  z.object({ toolCalls: z.array(z.object({ toolName: z.string(), input: z.unknown() })).min(1) }),
  z.object({ text: z.string() }),
]);
export type Turn = z.infer<typeof Turn>;

export const Trajectory = z.object({
  simulated: z.literal(true),
  note: z.string(),
  failureMode: z.string(),
  prompt: z.string(),
  approval: z.enum(['approve', 'deny']).describe('what the person answers to every approval request'),
  turns: z.array(Turn).min(1),
});
export type Trajectory = z.infer<typeof Trajectory> & { id: string };

export function loadTrajectories(dir: string): Trajectory[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => ({
      id: basename(f, '.json'),
      ...Trajectory.parse(JSON.parse(readFileSync(join(dir, f), 'utf8'))),
    }));
}

/**
 * A MockLanguageModelV3 that returns the scripted turns in order, one per model call.
 * Once the script runs out, the last turn repeats (a model stuck on the same answer).
 * The turns ignore what the tools returned, so they test the harness, not a model.
 */
export function scriptedModel(turns: Turn[]): MockLanguageModelV3 {
  let call = 0;
  return new MockLanguageModelV3({
    doGenerate: async (): Promise<GenerateResult> => {
      const turn = turns[Math.min(call, turns.length - 1)];
      call += 1;
      const content: GenerateResult['content'] =
        'text' in turn
          ? [{ type: 'text', text: turn.text }]
          : turn.toolCalls.map((c, i) => ({
              type: 'tool-call',
              toolCallId: `call-${call}-${i}`,
              toolName: c.toolName,
              input: JSON.stringify(c.input),
            }));
      return {
        content,
        finishReason: { unified: 'text' in turn ? 'stop' : 'tool-calls', raw: undefined },
        usage: {
          inputTokens: { total: undefined, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: undefined, text: undefined, reasoning: undefined },
        },
        warnings: [],
      };
    },
  });
}
