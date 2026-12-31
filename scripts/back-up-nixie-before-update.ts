// Backs nixie up from the nixie-store-backup CronJob before an apply changes its image, and exits 1
// when the backup does not complete. The Pulumi program runs it with the kubeconfig on stdin and the
// new image in NIXIE_UPDATE_IMAGE. See docs/runbooks/nixie.md.

import { runProcess } from './run-process.ts';
import type { Runner } from './run-process.ts';

export interface BackUpNixieOptions {
  readonly image: string;
  readonly kubeconfig: string;
  readonly run: Runner;
  readonly nowMs: number;
  readonly print: (text: string) => void;
}

export async function backUpNixieBeforeUpdate(
  options: Readonly<BackUpNixieOptions>,
): Promise<number> {
  const kubectl = (args: readonly string[], timeoutMs?: number) =>
    options.run(['kubectl', '--kubeconfig', '/dev/stdin', '--namespace', 'nixie', ...args], {
      stdin: Buffer.from(options.kubeconfig),
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    });

  const readState = () =>
    kubectl([
      'get',
      'statefulset',
      'nixie',
      '--ignore-not-found',
      '--output',
      'jsonpath={.spec.template.spec.containers[0].image} {.status.readyReplicas}',
    ]);

  const read = await readState();

  if (read.exitCode !== 0) {
    options.print(`could not read nixie's StatefulSet: ${read.stderr.toString()}`);

    return 1;
  }

  const [image = '', ready = ''] = read.stdout.toString().split(' ');

  if (image === '' || image === options.image) {
    options.print('no nixie backup: a first install, or the image does not change\n');

    return 0;
  }

  if (ready === '' || ready === '0') {
    // Longer than the 60 s to stop and 300 s to start that nixie's pod allows a restart, so one
    // that is still not ready after this is down.
    const waited = await kubectl(
      ['wait', '--for=jsonpath={.status.readyReplicas}=1', '--timeout=10m', 'statefulset/nixie'],
      11 * 60_000,
    );

    if (waited.exitCode !== 0) {
      // an API that stops answering times the wait out too, so only a fresh read shows nixie is down
      const again = await readState();

      const isTimeout = waited.stderr.toString().includes('timed out waiting');

      if (!isTimeout || again.exitCode !== 0) {
        options.print(
          `could not wait for nixie to be ready: ${waited.stderr.toString()}${again.stderr.toString()}`,
        );

        return 1;
      }

      const [, readyNow = ''] = again.stdout.toString().split(' ');

      // this update is probably the fix for a nixie that is down, and a failed backup would hold
      // it back
      if (readyNow === '' || readyNow === '0') {
        options.print(
          'no nixie backup: nixie stayed not ready, so the update goes ahead without one\n',
        );

        return 0;
      }
    }
  }

  const job = `nixie-store-backup-update-${String(options.nowMs)}`;

  const created = await kubectl(['create', 'job', '--from=cronjob/nixie-store-backup', job]);

  const waited =
    created.exitCode === 0
      ? await kubectl(
          ['wait', '--for=condition=Complete', '--timeout=10m', `job/${job}`],
          11 * 60_000,
        )
      : created;

  if (waited.exitCode === 0) {
    options.print(`nixie backup ${job} uploaded\n`);

    return 0;
  }

  for (const container of ['copy', 'upload']) {
    const logs = await kubectl(['logs', `job/${job}`, '--container', container]);

    options.print(`${logs.stdout.toString()}${logs.stderr.toString()}`);
  }

  options.print(
    `${waited.stderr.toString()}the nixie backup ${job} failed, so nixie keeps ${image}; rerun the failed jobs to retry\n`,
  );

  return 1;
}

if (import.meta.main) {
  process.exitCode = await backUpNixieBeforeUpdate({
    image: process.env['NIXIE_UPDATE_IMAGE'] ?? '',
    kubeconfig: await Bun.stdin.text(),
    run: runProcess,
    nowMs: Date.now(),
    print: (text) => {
      process.stdout.write(text);
    },
  });
}
