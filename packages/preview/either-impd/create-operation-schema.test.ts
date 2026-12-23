import { expect, test } from 'bun:test';
import { createOperationSchema } from './create-operation-schema.ts';

test('it reads the operation that the next impd answers a create with', () => {
  const operation = {
    id: 'op-1',
    kind: 'imp.create',
    impId: 'imp-1',
    state: 'queued',
    error: null,
  } as const;

  const result = createOperationSchema.parse({ json: { ...operation, revision: 0 } });

  expect(result).toStrictEqual({ json: operation });
});

test("it refuses the imp that today's impd answers a create with", () => {
  const result = createOperationSchema.safeParse({
    json: { id: 'imp-1', name: 'pv-0a1b2c3d-7', kind: 'user', state: 'running' },
  });

  expect(result.success).toBeFalse();
});
