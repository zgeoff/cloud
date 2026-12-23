import { buildCreateRefusal } from './build-create-refusal.ts';
import { buildImpdCall } from './build-impd-call.ts';
import { createOperationSchema } from './create-operation-schema.ts';
import type { CreateOperation } from './create-operation-schema.ts';

const openStates: ReadonlySet<string> = new Set(['queued', 'running']);

export async function waitForCreatedImp(
  create: Request,
  started: Readonly<CreateOperation>,
): Promise<Response> {
  let operation = started;

  while (openStates.has(operation.state)) {
    const answer = await fetch(buildImpdCall(create, 'operations/wait', { id: operation.id }));

    if (!answer.ok) {
      return answer;
    }

    const body: unknown = await answer.json();

    operation = createOperationSchema.parse(body).json;
  }

  if (operation.state !== 'succeeded' || operation.impId === null) {
    return buildCreateRefusal(operation);
  }

  return fetch(buildImpdCall(create, 'imps/get', { name: operation.impId }));
}
