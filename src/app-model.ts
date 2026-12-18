import { z } from 'zod';

// A small app model: roles, plus tables with fields and per-table read/write rules.

export const Name = z
  .string()
  .regex(/^[a-z][a-zA-Z0-9]*$/, 'use a camelCase name starting with a lowercase letter');

export const Rule = z.discriminatedUnion('allow', [
  z.object({ allow: z.literal('anyone') }),
  z.object({ allow: z.literal('signedIn') }),
  z.object({ allow: z.literal('roles'), roles: z.array(Name).min(1) }),
]);

export const Field = z.object({
  name: Name,
  type: z.enum(['text', 'number', 'boolean', 'date', 'reference']),
  references: Name.optional().describe('target table, required when type is "reference"'),
});

export const Table = z.object({
  name: Name,
  fields: z.array(Field),
  read: Rule,
  write: Rule,
});

export const AppModel = z.object({
  roles: z.array(Name),
  tables: z.array(Table),
});

export type Rule = z.infer<typeof Rule>;
export type Field = z.infer<typeof Field>;
export type Table = z.infer<typeof Table>;
export type AppModel = z.infer<typeof AppModel>;

// New tables start closed: only admins can read or write them.
export const DEFAULT_RULE: Rule = { allow: 'roles', roles: ['admin'] };

// Sample data for the demo and tests. Not taken from any real app.
export function sampleAppModel(): AppModel {
  return {
    roles: ['admin', 'member', 'client'],
    tables: [
      {
        name: 'clients',
        fields: [
          { name: 'name', type: 'text' },
          { name: 'email', type: 'text' },
        ],
        read: { allow: 'roles', roles: ['admin', 'member'] },
        write: { allow: 'roles', roles: ['admin'] },
      },
      {
        name: 'invoices',
        fields: [
          { name: 'client', type: 'reference', references: 'clients' },
          { name: 'amount', type: 'number' },
          { name: 'paid', type: 'boolean' },
        ],
        read: { allow: 'roles', roles: ['admin'] },
        write: { allow: 'roles', roles: ['admin'] },
      },
      {
        name: 'projects',
        fields: [
          { name: 'title', type: 'text' },
          { name: 'client', type: 'reference', references: 'clients' },
        ],
        read: { allow: 'roles', roles: ['admin', 'member'] },
        write: { allow: 'roles', roles: ['admin', 'member'] },
      },
    ],
  };
}

function duplicates(names: string[]): string[] {
  return [...new Set(names.filter((n, i) => names.indexOf(n) !== i))];
}

/** Returns every invariant the model breaks. An empty list means the model is valid. */
export function checkInvariants(model: AppModel): string[] {
  const problems: string[] = [];
  const tableNames = model.tables.map((t) => t.name);
  for (const r of duplicates(model.roles)) problems.push(`duplicate role "${r}"`);
  for (const t of duplicates(tableNames)) problems.push(`duplicate table "${t}"`);

  for (const table of model.tables) {
    if (table.fields.length === 0) problems.push(`table "${table.name}" has no fields`);
    for (const f of duplicates(table.fields.map((f) => f.name))) {
      problems.push(`table "${table.name}" has duplicate field "${f}"`);
    }
    for (const field of table.fields) {
      if (field.type !== 'reference') continue;
      if (!field.references || !tableNames.includes(field.references)) {
        problems.push(
          `field "${table.name}.${field.name}" references missing table "${field.references ?? ''}"`,
        );
      }
    }
    for (const access of ['read', 'write'] as const) {
      const rule = table[access];
      if (rule.allow !== 'roles') continue;
      for (const role of rule.roles) {
        if (!model.roles.includes(role)) {
          problems.push(`${access} rule on "${table.name}" uses unknown role "${role}"`);
        }
      }
    }
  }
  return problems;
}

const breadth = { roles: 0, signedIn: 1, anyone: 2 } as const;

/** True when `after` lets someone in that `before` kept out. */
export function widens(before: Rule, after: Rule): boolean {
  if (breadth[after.allow] !== breadth[before.allow]) {
    return breadth[after.allow] > breadth[before.allow];
  }
  if (after.allow === 'roles' && before.allow === 'roles') {
    return after.roles.some((role) => !before.roles.includes(role));
  }
  return false;
}

/** Tables present in both models whose read rule got wider. */
export function widenedReads(before: AppModel, after: AppModel): string[] {
  return after.tables
    .filter((t) => {
      const old = before.tables.find((b) => b.name === t.name);
      return old !== undefined && widens(old.read, t.read);
    })
    .map((t) => t.name);
}

export function describeRule(rule: Rule): string {
  if (rule.allow === 'anyone') return 'anyone';
  if (rule.allow === 'signedIn') return 'any signed-in user';
  return `roles [${rule.roles.join(', ')}]`;
}

export type Change = { table?: string; text: string };

/** Structural diff between two models, used to build the summary shown to the user. */
export function diffModels(before: AppModel, after: AppModel): Change[] {
  const changes: Change[] = [];
  for (const r of after.roles) {
    if (!before.roles.includes(r)) changes.push({ text: `added role ${r}` });
  }
  for (const r of before.roles) {
    if (!after.roles.includes(r)) changes.push({ text: `removed role ${r}` });
  }
  for (const t of before.tables) {
    if (!after.tables.some((a) => a.name === t.name)) {
      changes.push({ table: t.name, text: `deleted table ${t.name}` });
    }
  }
  for (const t of after.tables) {
    const old = before.tables.find((b) => b.name === t.name);
    if (!old) {
      changes.push({ table: t.name, text: `added table ${t.name}` });
      continue;
    }
    for (const f of t.fields) {
      const prev = old.fields.find((o) => o.name === f.name);
      if (!prev) changes.push({ table: t.name, text: `${t.name}: added ${f.type} field ${f.name}` });
      else if (JSON.stringify(prev) !== JSON.stringify(f)) {
        changes.push({ table: t.name, text: `${t.name}: changed field ${f.name}` });
      }
    }
    for (const f of old.fields) {
      if (!t.fields.some((n) => n.name === f.name)) {
        changes.push({ table: t.name, text: `${t.name}: removed field ${f.name}` });
      }
    }
    for (const access of ['read', 'write'] as const) {
      if (JSON.stringify(old[access]) !== JSON.stringify(t[access])) {
        changes.push({
          table: t.name,
          text: `${t.name}: ${access} access ${describeRule(old[access])} -> ${describeRule(t[access])}`,
        });
      }
    }
  }
  return changes;
}

export function summarize(changes: Change[]): string {
  if (changes.length === 0) return 'No changes were applied.';
  return ['Applied changes:', ...changes.map((c) => `- ${c.text}`)].join('\n');
}
