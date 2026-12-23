import { expect, test } from 'bun:test';
import { buildCreateRefusal } from './build-create-refusal.ts';

test.each([
  {
    label: "the operation's own error",
    state: 'failed',
    error: { code: 'RAM_BUDGET_EXCEEDED', message: 'not enough RAM' },
    refusal: { code: 'RAM_BUDGET_EXCEEDED', message: 'not enough RAM' },
  },
  {
    label: 'the end state of an operation with no error',
    state: 'cancelled',
    error: null,
    refusal: { code: 'cancelled', message: 'operation op-1 ended cancelled' },
  },
])('it refuses with $label', async (row) => {
  const refusal = buildCreateRefusal({
    id: 'op-1',
    kind: 'imp.create',
    impId: null,
    state: row.state,
    error: row.error,
  });

  const body = await refusal.json();

  expect({ status: refusal.status, body }).toStrictEqual({
    status: 500,
    body: { json: { defined: false, ...row.refusal } },
  });
});
