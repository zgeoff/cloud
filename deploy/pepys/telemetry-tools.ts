import { ToolInputError, isEntityID } from '@pepys/kit';
import { buildTelemetryTools } from '@pepys/source-telemetry';

const templates = buildTelemetryTools({});

type UsageCall = Parameters<typeof templates.usage.handler>[0];

type RequestCall = Parameters<typeof templates.requests.handler>[0];

export const telemetryTools = [
  {
    ...templates.usage,
    handler: async (call: UsageCall) => {
      const tools = await readReports(call.db, call.input);

      return tools.usage.handler(call).catch(limitSenderError);
    },
  },
  {
    ...templates.requests,
    handler: async (call: RequestCall) => {
      const tools = await readReports(call.db, call.input);

      return tools.requests.handler(call).catch(limitSenderError);
    },
  },
] as const;

// Each imp has its own subject. Use only the verified origin columns from ingest.
async function readReports(db: UsageCall['db'], input: UsageCall['input'] | RequestCall['input']) {
  if (input.session === undefined && (input.from === undefined || input.until === undefined))
    throw new ToolInputError('Specify a session or a UTC period.');

  let requests = db
    .selectFrom('telemetry_model_request')
    .select(['origin_issuer', 'origin_subject'])
    .distinct();

  let turns = db
    .selectFrom('telemetry_turn_cost')
    .select(['origin_issuer', 'origin_subject'])
    .distinct();

  if (input.session !== undefined) {
    if (!isEntityID(input.session)) throw new ToolInputError('Supply a telemetry session ID.');

    requests = requests.where('session_id', '=', input.session);
    turns = turns.where('session_id', '=', input.session);
  }

  if (input.from !== undefined) {
    const first = input.from.slice(0, 19);

    requests = requests.where('at', '>=', first);
    turns = turns.where('at', '>=', first);
  }

  if (input.until !== undefined) {
    const end = `${input.until.slice(0, 19)}~`;

    requests = requests.where('at', '<', end);
    turns = turns.where('at', '<', end);
  }

  // Pepys prefixes each query with its shared views. Joining the builders emits UNION WITH.
  const origins = [...(await requests.execute()), ...(await turns.execute())];

  const entries = origins.map((origin) => {
    const issuer = origin.origin_issuer;
    const subject = origin.origin_subject;
    const name = `${encodeURIComponent(issuer)}/${encodeURIComponent(subject)}`;

    return [name, { issuer, subject }] as const;
  });

  return buildTelemetryTools(Object.fromEntries(entries));
}

// Only the report knows which senders match the exact timestamps and request filters.
function limitSenderError(error: unknown): never {
  const prompt = 'Choose a sender: ';

  if (
    error instanceof ToolInputError &&
    error.message.startsWith(prompt) &&
    error.message.length - prompt.length > 900
  ) {
    throw new ToolInputError(
      'Too many senders to list. Select one session, a shorter period or a sender.',
    );
  }

  throw error;
}
