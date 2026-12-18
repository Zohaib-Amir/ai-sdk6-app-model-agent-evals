// Characterization test: records what the installed ai@6 does with invalid tool calls,
// rather than what any doc page says it should do. If an upgrade changes the behaviour,
// this file fails and the guards in src/agent.ts need another look.
import aiPackage from 'ai/package.json' with { type: 'json' };
import { InvalidToolInputError, NoSuchToolError, ToolLoopAgent, tool } from 'ai';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { scriptedModel } from '../evals/trajectory';

const tools = {
  addField: tool({
    inputSchema: z.object({ table: z.string(), type: z.enum(['text', 'number']) }),
    execute: async () => ({ ok: true }),
  }),
};

function runOneBadCall(call: { toolName: string; input: unknown }) {
  const agent = new ToolLoopAgent({
    model: scriptedModel([{ toolCalls: [call] }, { text: 'done' }]),
    tools,
  });
  return agent.generate({ prompt: 'add a field' });
}

describe(`ai@${aiPackage.version} invalid tool calls`, () => {
  it('is the version these observations were made on', () => {
    expect(aiPackage.version).toBe('6.0.350');
  });

  it('unknown tool name: no throw, tool-error part, loop continues', async () => {
    const result = await runOneBadCall({ toolName: 'addColumn', input: { table: 'invoices' } });

    const [call, error] = result.steps[0].content;
    expect(call).toMatchObject({ type: 'tool-call', toolName: 'addColumn', invalid: true, dynamic: true });
    expect(call.type === 'tool-call' && NoSuchToolError.isInstance(call.error)).toBe(true);
    expect(error).toEqual({
      type: 'tool-error',
      toolCallId: 'call-1-0',
      toolName: 'addColumn',
      input: { table: 'invoices' },
      error: "Model tried to call unavailable tool 'addColumn'. Available tools: addField.",
      dynamic: true,
    });

    // The error is sent back to the model as an error-text tool result, and the loop
    // makes a second model call.
    expect(result.steps).toHaveLength(2);
    expect(result.text).toBe('done');
    expect(result.response.messages[1]).toMatchObject({
      role: 'tool',
      content: [{ type: 'tool-result', toolName: 'addColumn', output: { type: 'error-text' } }],
    });
  });

  it('input that fails the Zod schema: no throw, tool-error part, tool not executed', async () => {
    const result = await runOneBadCall({ toolName: 'addField', input: { table: 'invoices', type: 'money' } });

    const [call, error] = result.steps[0].content;
    expect(call).toMatchObject({ type: 'tool-call', toolName: 'addField', invalid: true, dynamic: true });
    expect(call.type === 'tool-call' && InvalidToolInputError.isInstance(call.error)).toBe(true);
    expect(error).toMatchObject({ type: 'tool-error', toolName: 'addField', dynamic: true });
    expect(error.type === 'tool-error' && String(error.error)).toMatch(
      /^Invalid input for tool addField: Type validation failed/,
    );
    expect(result.steps[0].toolResults).toHaveLength(0);
    expect(result.steps).toHaveLength(2);
    expect(result.text).toBe('done');
  });
});
