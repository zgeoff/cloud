import { readFile, readdir, readlink } from 'node:fs/promises';
import { join } from 'node:path';
import { toSettledResult } from '@zgeoff/std';

// Reads the kernel's socket table, so a test sees a listener that this process opened whether or
// not the code under test reports it. Linux only: the table lives under /proc.
export async function readListeningPorts(): Promise<Set<number>> {
  const inodes = await readSocketInodes();

  const tables = await Promise.all(
    ['tcp', 'tcp6'].map((name) => readFile(join('/proc/self/net', name), 'utf8')),
  );

  return collectListeningPorts(tables, inodes);
}

const fdDirectory = '/proc/self/fd';

async function readSocketInodes(): Promise<Set<string>> {
  const fds = await readdir(fdDirectory);

  // an fd can close between the listing and the readlink
  const links = await Promise.all(
    fds.map((fd) => toSettledResult(readlink(join(fdDirectory, fd)))),
  );

  const inodes = new Set<string>();

  for (const link of links) {
    const inode =
      link.status === 'fulfilled'
        ? /^socket:\[(?<inode>\d+)\]$/u.exec(link.value)?.groups?.['inode']
        : undefined;

    if (inode !== undefined) {
      inodes.add(inode);
    }
  }

  return inodes;
}

const listenState = '0A';

function collectListeningPorts(tables: readonly string[], inodes: Set<string>): Set<number> {
  const ports = new Set<number>();

  for (const row of tables.flatMap((table) => table.split('\n').slice(1))) {
    const fields = row.trim().split(/\s+/u);
    const localAddress = fields.at(1);
    const state = fields.at(3);
    const inode = fields.at(9);

    if (state === listenState && inode !== undefined && inodes.has(inode)) {
      ports.add(Number.parseInt(localAddress?.split(':').at(-1) ?? '', 16));
    }
  }

  return ports;
}
