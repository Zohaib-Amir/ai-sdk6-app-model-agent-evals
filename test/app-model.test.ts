import { describe, expect, it } from 'vitest';
import {
  checkInvariants,
  diffModels,
  type Rule,
  sampleAppModel,
  summarize,
  widenedReads,
  widens,
} from '../src/app-model';

describe('checkInvariants', () => {
  it('accepts the sample model', () => {
    expect(checkInvariants(sampleAppModel())).toEqual([]);
  });

  it('reports references to a deleted table', () => {
    const model = sampleAppModel();
    model.tables = model.tables.filter((t) => t.name !== 'clients');
    expect(checkInvariants(model)).toEqual([
      'field "invoices.client" references missing table "clients"',
      'field "projects.client" references missing table "clients"',
    ]);
  });

  it('reports duplicates, empty tables, unknown roles and reference fields without a target', () => {
    const model = sampleAppModel();
    model.roles.push('admin');
    model.tables.push({ name: 'notes', fields: [], read: { allow: 'roles', roles: ['guest'] }, write: { allow: 'anyone' } });
    model.tables[0].fields.push({ name: 'name', type: 'text' }, { name: 'owner', type: 'reference' });
    expect(checkInvariants(model)).toEqual([
      'duplicate role "admin"',
      'table "clients" has duplicate field "name"',
      'field "clients.owner" references missing table ""',
      'table "notes" has no fields',
      'read rule on "notes" uses unknown role "guest"',
    ]);
  });
});

describe('widens', () => {
  const roles = (...names: string[]): Rule => ({ allow: 'roles', roles: names });
  const admin = roles('admin');
  const adminMember = roles('admin', 'member');
  const signedIn: Rule = { allow: 'signedIn' };
  const anyone: Rule = { allow: 'anyone' };

  it.each([
    [admin, adminMember, true],
    [adminMember, admin, false],
    [adminMember, roles('member', 'admin'), false],
    [admin, roles('member'), true],
    [admin, signedIn, true],
    [signedIn, anyone, true],
    [anyone, signedIn, false],
    [signedIn, adminMember, false],
    [anyone, anyone, false],
  ])('%j -> %j is %s', (before, after, expected) => {
    expect(widens(before, after)).toBe(expected);
  });

  it('lists tables whose read rule widened, ignoring write rules', () => {
    const before = sampleAppModel();
    const after = sampleAppModel();
    after.tables[1].read = { allow: 'anyone' };
    after.tables[2].write = { allow: 'anyone' };
    expect(widenedReads(before, after)).toEqual(['invoices']);
  });
});

describe('diffModels and summarize', () => {
  it('says so when nothing changed', () => {
    expect(summarize(diffModels(sampleAppModel(), sampleAppModel()))).toBe('No changes were applied.');
  });

  it('describes each change', () => {
    const before = sampleAppModel();
    const after = sampleAppModel();
    after.roles.push('auditor');
    after.tables[1].fields.push({ name: 'dueDate', type: 'date' });
    after.tables[1].read = { allow: 'signedIn' };
    after.tables = after.tables.filter((t) => t.name !== 'projects');
    expect(summarize(diffModels(before, after))).toBe(
      [
        'Applied changes:',
        '- added role auditor',
        '- deleted table projects',
        '- invoices: added date field dueDate',
        '- invoices: read access roles [admin] -> any signed-in user',
      ].join('\n'),
    );
  });
});
