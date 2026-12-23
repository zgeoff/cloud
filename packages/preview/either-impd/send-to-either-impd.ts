import { createOperationSchema } from './create-operation-schema.ts';
import { parseProcedure } from './parse-procedure.ts';
import { sendUnderEitherName } from './send-under-either-name.ts';
import { waitForCreatedImp } from './wait-for-created-imp.ts';

// The next impd renames procedures and answers a create before the imp is made, and it deploys
// before this repo can take the client that knows both. This goes once the repo has that client.
export async function sendToEitherImpd(request: Request): Promise<Response> {
  const response = await sendUnderEitherName(request);

  const isJSON = response.headers.get('content-type')?.startsWith('application/json') === true;

  if (parseProcedure(request.url) !== 'imps/create' || response.status !== 200 || !isJSON) {
    return response;
  }

  const body: unknown = await response.clone().json();

  const started = createOperationSchema.safeParse(body);

  if (!started.success) {
    return response;
  }

  await response.body?.cancel();

  return waitForCreatedImp(request, started.data.json);
}
