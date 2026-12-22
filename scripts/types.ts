import type { Clock } from '@zgeoff/std';
import type { AttachedIO } from './run-attached-or-exit.ts';

export type RegistryAnswer =
  | { readonly digest: string }
  | { readonly missing: true }
  | { readonly error: string };

export interface ManifestReadOptions {
  readonly githubToken: string | undefined;
  readonly clock: Pick<Clock, 'sleep'>;
  readonly printErr: (text: string) => void;
}

export interface TargetImageFiles {
  // an atc config file: JSON with targets.<name>.image
  readonly atcConfigs: readonly string[];

  // a NixOS file that sets `image = "agent-..."` for the atc daemon's targets, and the clone that
  // holds it
  readonly nix: { readonly clone: string; readonly file: string };
}

// what an impz call answered, as text
export interface ImpAnswer {
  readonly exitCode: number;
  readonly timedOut: boolean;
  readonly stdout: string;
  readonly stderr: string;
}

// `ok` lets the move go on, or says it is done; `skip` leaves the alias where it was and passes the
// build; `fail` fails the build
export type AliasVerdict =
  | { readonly kind: 'ok' }
  | { readonly kind: 'skip'; readonly reason: string }
  | { readonly kind: 'fail'; readonly reason: string };

// what to print about the alias move, and how it came out
export interface AliasMoveReport {
  readonly outcome: 'moved' | 'skipped' | 'failed';
  readonly message: string;
}

// what a script that writes an image's build context takes
export interface ImageContextOptions extends AttachedIO {
  // the folder to write the context into
  readonly args: readonly string[];
  readonly repo: string;

  // the folder that holds a download's folder
  readonly tempDirectory: string;
}
