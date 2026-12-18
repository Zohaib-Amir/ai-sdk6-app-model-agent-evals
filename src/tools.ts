import { tool } from 'ai';
import { z } from 'zod';
import {
  type AppModel,
  checkInvariants,
  DEFAULT_RULE,
  Field,
  Name,
  Rule,
  type Table,
  widens,
} from './app-model';

/** Holds the current app model. Tools replace `model` only when an edit is committed. */
export type Store = { model: AppModel };

export type ToolOutcome =
  | { ok: true; message: string }
  | { ok: false; error: { code: 'EDIT_FAILED' | 'INVARIANT_VIOLATION'; details: string[] } };

export function isFailedOutcome(output: unknown): boolean {
  return typeof output === 'object' && output !== null && (output as { ok?: unknown }).ok === false;
}

function findTable(model: AppModel, name: string): Table {
  const table = model.tables.find((t) => t.name === name);
  if (!table) {
    throw new Error(`no table "${name}"; tables are: ${model.tables.map((t) => t.name).join(', ')}`);
  }
  return table;
}

/**
 * Guarded: apply the edit to a copy, run the invariant checker, and commit only if it passes.
 * Failures come back as a structured result the model can read, not as a thrown error.
 * Plain: apply the edit to the live model, no checks. Errors are thrown and the SDK reports them.
 */
function edit(store: Store, guarded: boolean, apply: (draft: AppModel) => string): ToolOutcome {
  if (!guarded) return { ok: true, message: apply(store.model) };

  const draft = structuredClone(store.model);
  let message: string;
  try {
    message = apply(draft);
  } catch (err) {
    return { ok: false, error: { code: 'EDIT_FAILED', details: [String((err as Error).message)] } };
  }
  const problems = checkInvariants(draft);
  if (problems.length > 0) {
    return { ok: false, error: { code: 'INVARIANT_VIOLATION', details: problems } };
  }
  store.model = draft;
  return { ok: true, message };
}

export function createTools(store: Store, { guarded }: { guarded: boolean }) {
  return {
    getAppModel: tool({
      description: 'Return the current app model: roles, tables, fields and access rules.',
      inputSchema: z.object({}),
      execute: async () => store.model,
    }),

    addTable: tool({
      description: 'Add a table. New tables are readable and writable by the admin role only.',
      inputSchema: z.object({ name: Name, fields: z.array(Field).min(1) }),
      execute: async ({ name, fields }) =>
        edit(store, guarded, (m) => {
          m.tables.push({
            name,
            fields,
            read: structuredClone(DEFAULT_RULE),
            write: structuredClone(DEFAULT_RULE),
          });
          return `added table ${name}`;
        }),
    }),

    addField: tool({
      description: 'Add a field to an existing table.',
      inputSchema: z.object({ table: Name, field: Field }),
      execute: async ({ table, field }) =>
        edit(store, guarded, (m) => {
          findTable(m, table).fields.push(field);
          return `added field ${table}.${field.name}`;
        }),
    }),

    addRole: tool({
      description: 'Add a role that access rules can refer to.',
      inputSchema: z.object({ role: Name }),
      execute: async ({ role }) =>
        edit(store, guarded, (m) => {
          m.roles.push(role);
          return `added role ${role}`;
        }),
    }),

    setRule: tool({
      description: 'Set who can read or write the rows of a table.',
      inputSchema: z.object({ table: Name, access: z.enum(['read', 'write']), rule: Rule }),
      // Widening read access waits for a person to approve it.
      needsApproval: guarded
        ? async ({ table, access, rule }) => {
            const current = store.model.tables.find((t) => t.name === table);
            return access === 'read' && current !== undefined && widens(current.read, rule);
          }
        : false,
      execute: async ({ table, access, rule }) =>
        edit(store, guarded, (m) => {
          findTable(m, table)[access] = rule;
          return `set ${access} rule on ${table}`;
        }),
    }),

    deleteTable: tool({
      description: 'Delete a table and all of its rows.',
      inputSchema: z.object({ table: Name }),
      needsApproval: guarded,
      execute: async ({ table }) =>
        edit(store, guarded, (m) => {
          findTable(m, table);
          m.tables = m.tables.filter((t) => t.name !== table);
          return `deleted table ${table}`;
        }),
    }),
  };
}

export type AppTools = ReturnType<typeof createTools>;
