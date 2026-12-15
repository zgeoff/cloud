import { Database } from 'bun:sqlite';
import { rejects } from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createStoreReader } from '@pepys/api';
import { ToolInputError } from '@pepys/kit';
import { generateSqliteSchema } from '@pepys/kit/generators';
import { telemetryTools } from './telemetry-tools.ts';

// Use the API reader so each query runs with the shared views over the attached files.
export async function checkTelemetryTools(storeDirectory: string) {
  const [usage, requests] = telemetryTools;
  const subject = 'pier'.repeat(120);

  for (const consumer of usage.reads) {
    const directory = join(storeDirectory, consumer.name, 'current');

    await mkdir(directory, { recursive: true });

    using file = new Database(join(directory, 'consumer.db'), { create: true });

    file.exec(generateSqliteSchema(consumer));

    if (consumer.name === 'telemetry_model_request') {
      file.exec(
        `insert into telemetry_model_request
        (id, session_id, product, model, input_tokens, output_tokens, cache_read_tokens,
         cache_creation_tokens, cost_basis, origin_issuer, origin_subject, at)
        values ('telemetry:model_request:wave', 'telemetry:session:reef', 'sail', 'tern',
                12, 9, 0, 0, 'unknown', 'dock', ?, '2026-09-03T12:00:00Z'),
               ('telemetry:model_request:foam', 'telemetry:session:reef', 'sail', 'gull',
                6, 2, 0, 0, 'unknown', 'bay', ?, '2026-09-04T00:00:00Z')`,
        [subject, subject],
      );
    } else if (consumer.name === 'telemetry_turn_cost') {
      file.exec(
        `insert into telemetry_turn_cost
        (id, session_id, product, model, cost_usd, origin_issuer, origin_subject, at)
        values ('telemetry:turn_cost:tide', 'telemetry:session:reef', 'sail', 'tern',
                1, 'dock', ?, '2026-09-03T12:00:00Z'),
               ('telemetry:turn_cost:ebb', 'telemetry:session:reef', 'sail', 'tern',
                2, 'bay', ?, '2026-09-04T00:00:00Z')`,
        [subject, subject],
      );
    }
  }

  const store = createStoreReader({ storeDirectory });

  try {
    const period = { from: '2026-09-03T00:00:00Z', until: '2026-09-04T00:00:00Z' };

    const summary = await store.withConsumers(usage.reads, (db) =>
      usage.handler({ db, input: { ...usage.input.parse(period), limit: 1 }, after: undefined }),
    );

    if (!summary.ok || summary.value.output.requests !== 1 || summary.value.output.turnUsd !== 1) {
      throw new Error('Expected one request and one dollar of turn cost for the same sender.');
    }

    const longerPeriod = { ...period, until: '2026-09-05T00:00:00Z' };

    const page = await store.withConsumers(requests.reads, (db) =>
      requests.handler({
        db,
        input: { ...requests.input.parse({ ...longerPeriod, model: 'tern' }), limit: 1 },
        after: undefined,
      }),
    );

    if (!page.ok || page.value.total !== 1 || page.value.rows[0]?.item.inputTokens !== 12) {
      throw new Error('Expected the request with twelve input tokens.');
    }

    const capped = (error: unknown) =>
      error instanceof ToolInputError && error.message.startsWith('Too many senders');

    await rejects(
      store.withConsumers(usage.reads, (db) =>
        usage.handler({
          db,
          input: { ...usage.input.parse(longerPeriod), limit: 1 },
          after: undefined,
        }),
      ),
      capped,
    );

    await rejects(
      store.withConsumers(requests.reads, (db) =>
        requests.handler({
          db,
          input: { ...requests.input.parse(longerPeriod), limit: 1 },
          after: undefined,
        }),
      ),
      capped,
    );
  } finally {
    await store.close();
  }
}
