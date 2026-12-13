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

      return tools.usage.handler(call);
    },
  },
  {
    ...templates.requests,
    handler: async (call: RequestCall) => {
      const tools = await readReports(call.db, call.input);

      return tools.requests.handler(call);
    },
  },
];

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

  const origins = await requests.union(turns).execute();

  const entries = origins.map((origin) => {
    const issuer = origin.origin_issuer;
    const subject = origin.origin_subject;
    const name = `${encodeURIComponent(issuer)}/${encodeURIComponent(subject)}`;

    return [name, { issuer, subject }] as const;
  });

  if (input.sender === undefined && entries.map(([name]) => name).join(', ').length > 900)
    throw new ToolInputError(
      `Found ${entries.length} senders. Select one session or a narrower period, or pass sender such as ${entries[0]?.[0].slice(0, 200)}.`,
    );

  return buildTelemetryTools(Object.fromEntries(entries));
}
