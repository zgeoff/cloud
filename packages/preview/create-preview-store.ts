import { Database } from 'bun:sqlite';
import { z } from 'zod';

const previewPhaseSchema = z.enum(['waiting', 'booting', 'ready', 'failed', 'ended']);

type PreviewPhase = z.infer<typeof previewPhaseSchema>;

export interface PreviewKey {
  readonly repo: string;
  readonly number: number;
}

export interface Preview extends PreviewKey {
  readonly imp: string;
  readonly headSHA: string;

  readonly builtSHA: string | null;
  readonly phase: PreviewPhase;
  readonly detail: string | null;
}

export interface PhaseChange {
  readonly phase: PreviewPhase;
  readonly builtSHA?: string;
  readonly detail?: string;
}

interface PreviewHead extends PreviewKey {
  readonly imp: string;
  readonly headSHA: string;
}

export interface PreviewStore {
  readonly findPreview: (key: PreviewKey) => Preview | null;
  readonly findPreviewByImp: (imp: string) => Preview | null;

  readonly upsertHead: (head: PreviewHead) => void;

  // Moves only from a phase in `from`, so a boot that ends after its pull request closed never
  // revives it
  readonly updatePhase: (
    key: PreviewKey,
    from: readonly PreviewPhase[],
    to: PhaseChange,
  ) => boolean;

  readonly updateInterruptedBoots: () => number;

  readonly close: () => void;
}

export function createPreviewStore(path: string): PreviewStore {
  const db = new Database(path, { create: true, strict: true });

  createPreviewsTable(db);
  dropContractRunsTable(db);

  return {
    ...bindPreviewMethods(db),
    close: () => {
      db.close();
    },
  };
}

function createPreviewsTable(db: Database): void {
  db.run('PRAGMA journal_mode = WAL');

  db.run(`CREATE TABLE IF NOT EXISTS previews (
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    imp TEXT NOT NULL,
    head_sha TEXT NOT NULL,
    built_sha TEXT,
    phase TEXT NOT NULL,
    detail TEXT,
    PRIMARY KEY (repo, number)
  ) STRICT`);
}

// The service once ran an SDK contract suite and kept its runs here. A store written then still
// holds the table, which nothing reads now.
function dropContractRunsTable(db: Database): void {
  db.run('DROP TABLE IF EXISTS contract_runs');
}

type PreviewMethods = Pick<
  PreviewStore,
  'findPreview' | 'findPreviewByImp' | 'upsertHead' | 'updatePhase' | 'updateInterruptedBoots'
>;

const firstPhase: PreviewPhase = 'waiting';

const previewRowSchema = z.object({
  repo: z.string(),
  number: z.number(),
  imp: z.string(),
  head_sha: z.string(),
  built_sha: z.string().nullable(),
  phase: previewPhaseSchema,
  detail: z.string().nullable(),
});

type PreviewRow = z.infer<typeof previewRowSchema>;

function bindPreviewMethods(db: Database): PreviewMethods {
  const select = db.query('SELECT * FROM previews WHERE repo = ?1 AND number = ?2');
  const selectBooting = db.query(`SELECT * FROM previews WHERE phase = 'booting'`);
  const selectByImp = db.query('SELECT * FROM previews WHERE imp = ?1');

  const findRow = (key: PreviewKey): PreviewRow | null =>
    previewRowSchema.nullable().parse(select.get(key.repo, key.number));

  const upsert = db.query(`INSERT INTO previews (repo, number, imp, head_sha, phase)
    VALUES (?1, ?2, ?3, ?4, ?5)
    ON CONFLICT (repo, number) DO UPDATE SET head_sha = excluded.head_sha`);

  const update = db.query(`UPDATE previews
    SET phase = ?3, built_sha = coalesce(?4, built_sha), detail = ?5
    WHERE repo = ?1 AND number = ?2 AND phase IN (SELECT value FROM json_each(?6))`);

  const updatePhase: PreviewStore['updatePhase'] = (key, from, to) => {
    assertPhaseMoves(from, to.phase);

    const builtSHA = to.builtSHA ?? null;
    const detail = to.detail ?? null;

    const result = update.run(
      key.repo,
      key.number,
      to.phase,
      builtSHA,
      detail,
      JSON.stringify(from),
    );

    return result.changes === 1;
  };

  const upsertHead = db.transaction((head: PreviewHead) => {
    const before = findRow(head);

    upsert.run(head.repo, head.number, head.imp, head.headSHA, firstPhase);

    if (before !== null && shouldRestart(before, head.headSHA)) {
      updatePhase(head, [before.phase], { phase: 'waiting' });
    }
  });

  const updateInterruptedBoots = db.transaction(() => {
    const detail = 'the service stopped during the boot';

    return z
      .array(previewRowSchema)
      .parse(selectBooting.all())
      .filter((row) => updatePhase(toPreview(row), ['booting'], { phase: 'failed', detail }))
      .length;
  });

  return {
    findPreview: (key) => {
      const row = findRow(key);

      return row === null ? null : toPreview(row);
    },
    findPreviewByImp: (imp) => {
      const row = previewRowSchema.nullable().parse(selectByImp.get(imp));

      return row === null ? null : toPreview(row);
    },
    upsertHead: (head) => {
      upsertHead(head);
    },
    updatePhase,
    updateInterruptedBoots: () => updateInterruptedBoots(),
  };
}

const phaseMoves: Readonly<Record<PreviewPhase, readonly PreviewPhase[]>> = {
  waiting: ['booting', 'ended'],

  booting: ['ready', 'failed', 'waiting', 'ended'],

  ready: ['booting', 'ended'],

  failed: ['booting', 'waiting', 'ended'],

  ended: ['waiting'],
};

function assertPhaseMoves(from: readonly PreviewPhase[], to: PreviewPhase): void {
  const refused = from.find((phase) => !phaseMoves[phase].includes(to));

  if (refused !== undefined) {
    throw new Error(`a preview cannot move from ${refused} to ${to}`);
  }
}

function shouldRestart(row: PreviewRow, headSHA: string): boolean {
  return row.phase === 'ended' || (row.phase === 'failed' && row.head_sha !== headSHA);
}

function toPreview(row: PreviewRow): Preview {
  return {
    repo: row.repo,
    number: row.number,
    imp: row.imp,
    headSHA: row.head_sha,
    builtSHA: row.built_sha,
    phase: row.phase,
    detail: row.detail,
  };
}
