import path from 'node:path';

export interface InstallPaths {
  // the store's SQLite file; the backup job copies every *.db at the volume's top
  readonly store: string;

  // the input of the last passing versions.put, which the install puts again at each start
  readonly livePut: string;

  // the JSONL sink's file, the record of every fact
  readonly record: string;

  // the JSONL reporter's file, where the owner reads each report and hold
  readonly reports: string;

  // the public door's authorization database: its clients, passkeys and grants; in a folder of its
  // own, so the backup job, which copies each *.db at the volume's top, never copies it, and a
  // restore never rolls back a revocation
  readonly doorDatabase: string;

  // the SDK worker's mirrors, worktrees, skills and sessions
  readonly agentRoot: string;

  // the process worker's mirrors and worktrees, apart from the SDK worker's
  readonly processRoot: string;

  // the agent's HOME, where Claude Code keeps the transcripts a resumed session needs
  readonly agentHome: string;

  // noslop's HOME
  readonly noslopHome: string;

  // the read token that git's credential helper hands git, which the token keeper rewrites at each
  // refresh
  readonly gitToken: string;

  // Codex's own folder, where `codex login --device-auth` writes auth.json and Codex renews it
  readonly codexHome: string;
}

export function buildInstallPaths(dataFolder: string): InstallPaths {
  const at = (...parts: string[]): string => path.join(dataFolder, ...parts);

  return {
    store: at('store.db'),
    livePut: at('live-put.json'),
    record: at('jsonl', 'record.jsonl'),
    reports: at('jsonl', 'reports.jsonl'),
    doorDatabase: at('door', 'mcp-auth.db'),
    agentRoot: at('worker-agent-sdk'),
    processRoot: at('worker-process'),
    agentHome: at('home', 'agent'),
    noslopHome: at('home', 'noslop'),
    codexHome: at('codex'),
    gitToken: at('git', 'read-token'),
  };
}
