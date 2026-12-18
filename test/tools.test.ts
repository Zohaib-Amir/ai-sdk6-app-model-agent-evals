import { describe, expect, it } from 'vitest';
import { type AppModel, checkInvariants, sampleAppModel } from '../src/app-model';
import { createTools, type Store, type ToolOutcome } from '../src/tools';

const options = { toolCallId: 'test-call', messages: [] };

function setup(guarded: boolean) {
  const store: Store = { model: sampleAppModel() };
  return { store, tools: createTools(store, { guarded }) };
}

// Calls a tool's execute function the way the SDK does, without a model.
async function exec<I>(t: { execute?: (input: I, o: typeof options) => unknown }, input: I) {
  return (await t.execute?.(input, options)) as ToolOutcome | AppModel;
}

async function needsApproval<I>(t: { needsApproval?: boolean | ((input: I, o: typeof options) => unknown) }, input: I) {
  return typeof t.needsApproval === 'function' ? t.needsApproval(input, options) : (t.needsApproval ?? false);
}

describe('guarded tools', () => {
  it('getAppModel returns the current model', async () => {
    const { store, tools } = setup(true);
    expect(await exec(tools.getAppModel, {})).toBe(store.model);
  });

  it('addTable commits a valid table with admin-only rules', async () => {
    const { store, tools } = setup(true);
    const out = await exec(tools.addTable, { name: 'notes', fields: [{ name: 'body', type: 'text' }] });
    expect(out).toEqual({ ok: true, message: 'added table notes' });
    expect(store.model.tables.at(-1)).toMatchObject({ name: 'notes', read: { allow: 'roles', roles: ['admin'] } });
  });

  it('addTable rejects a duplicate name and leaves the model untouched', async () => {
    const { store, tools } = setup(true);
    const before = store.model;
    const out = await exec(tools.addTable, { name: 'clients', fields: [{ name: 'x', type: 'text' }] });
    expect(out).toEqual({ ok: false, error: { code: 'INVARIANT_VIOLATION', details: ['duplicate table "clients"'] } });
    expect(store.model).toBe(before);
  });

  it('addField commits, and returns EDIT_FAILED for a missing table', async () => {
    const { store, tools } = setup(true);
    expect(await exec(tools.addField, { table: 'invoices', field: { name: 'dueDate', type: 'date' } })).toMatchObject({
      ok: true,
    });
    expect(store.model.tables[1].fields.map((f) => f.name)).toContain('dueDate');

    const out = await exec(tools.addField, { table: 'invoice', field: { name: 'dueDate', type: 'date' } });
    expect(out).toEqual({
      ok: false,
      error: { code: 'EDIT_FAILED', details: ['no table "invoice"; tables are: clients, invoices, projects'] },
    });
  });

  it('addField rejects a reference to a table that does not exist', async () => {
    const { tools } = setup(true);
    const out = await exec(tools.addField, {
      table: 'projects',
      field: { name: 'owner', type: 'reference', references: 'people' },
    });
    expect(out).toMatchObject({ ok: false, error: { code: 'INVARIANT_VIOLATION' } });
  });

  it('addRole commits once and rejects a duplicate', async () => {
    const { store, tools } = setup(true);
    expect(await exec(tools.addRole, { role: 'auditor' })).toMatchObject({ ok: true });
    expect(await exec(tools.addRole, { role: 'auditor' })).toMatchObject({ ok: false });
    expect(store.model.roles).toEqual(['admin', 'member', 'client', 'auditor']);
  });

  it('setRule rejects unknown roles, and needs approval only when read access widens', async () => {
    const { tools } = setup(true);
    const widen = { table: 'invoices', access: 'read', rule: { allow: 'anyone' } } as const;
    const narrow = { table: 'clients', access: 'read' as const, rule: { allow: 'roles' as const, roles: ['admin'] } };
    const widenWrite = { table: 'invoices', access: 'write', rule: { allow: 'signedIn' } } as const;
    expect(await needsApproval(tools.setRule, widen)).toBe(true);
    expect(await needsApproval(tools.setRule, narrow)).toBe(false);
    expect(await needsApproval(tools.setRule, widenWrite)).toBe(false);

    const out = await exec(tools.setRule, { table: 'invoices', access: 'read', rule: { allow: 'roles', roles: ['guest'] } });
    expect(out).toMatchObject({ ok: false, error: { code: 'INVARIANT_VIOLATION' } });
    expect(await exec(tools.setRule, narrow)).toMatchObject({ ok: true });
  });

  it('deleteTable always needs approval and refuses to leave dangling references', async () => {
    const { store, tools } = setup(true);
    expect(await needsApproval(tools.deleteTable, { table: 'invoices' })).toBe(true);
    expect(await exec(tools.deleteTable, { table: 'clients' })).toMatchObject({
      ok: false,
      error: { code: 'INVARIANT_VIOLATION' },
    });
    expect(store.model.tables).toHaveLength(3);
    expect(await exec(tools.deleteTable, { table: 'invoices' })).toMatchObject({ ok: true });
    expect(store.model.tables.map((t) => t.name)).toEqual(['clients', 'projects']);
  });

  it('rejects inputs that do not match the Zod schema', () => {
    const { tools } = setup(true);
    const schema = tools.addField.inputSchema as { safeParse: (v: unknown) => { success: boolean } };
    expect(schema.safeParse({ table: 'invoices', field: { name: 'total', type: 'money' } }).success).toBe(false);
    expect(schema.safeParse({ table: 'Invoices!', field: { name: 'total', type: 'number' } }).success).toBe(false);
  });
});

describe('plain tools (no guards)', () => {
  it('never ask for approval', async () => {
    const { tools } = setup(false);
    expect(await needsApproval(tools.deleteTable, { table: 'clients' })).toBe(false);
    expect(await needsApproval(tools.setRule, { table: 'invoices', access: 'read', rule: { allow: 'anyone' } })).toBe(false);
  });

  it('commit edits that break invariants', async () => {
    const { store, tools } = setup(false);
    await exec(tools.deleteTable, { table: 'clients' });
    expect(checkInvariants(store.model)).toHaveLength(2);
  });

  it('throw on a missing table instead of returning a structured error', async () => {
    const { tools } = setup(false);
    await expect(exec(tools.addField, { table: 'invoice', field: { name: 'x', type: 'text' } })).rejects.toThrow(
      'no table "invoice"',
    );
  });
});
