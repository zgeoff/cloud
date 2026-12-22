import { appendFileSync, existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { join, sep } from 'node:path';

// One stand-in for the three Ubuntu archive hosts, serving <directory>/root over HTTP. A line
// `<status> <count|all> <path>` in <directory>/faults answers that status for those GETs. Run as a
// program in a container, so it imports node's modules alone.
export async function startStubAptArchive(directory: string, port: number): Promise<Server> {
  const root = join(directory, 'root');
  const faults = readFaults(join(directory, 'faults'));

  const server = createServer((request, response) => {
    const path = request.url ?? '';

    if (request.method !== 'GET') {
      appendFileSync(join(directory, 'unexpected'), `${request.method} ${path}\n`);

      const body = `stub-apt-archive: unexpected ${request.method} ${path}`;

      response.writeHead(500, { 'content-length': Buffer.byteLength(body) });
      response.end(body);

      return;
    }

    const host = (request.headers.host ?? '').replace(/:\d+$/u, '');
    const fault = faults.get(path);
    const file = resolveServedFile(root, path);
    let status = file === null ? 404 : 200;

    if (fault !== undefined && fault.count > 0) {
      status = fault.status;
      fault.count -= 1;
    }

    appendFileSync(join(directory, 'requests'), `${status} ${host} ${path}\n`);

    const content = status === 200 && file !== null ? readFileSync(file) : Buffer.alloc(0);

    response.writeHead(status, { 'content-length': content.byteLength });
    response.end(content);
  });

  await new Promise<void>((resolve) => {
    server.listen(port, '127.0.0.1', resolve);
  });

  return server;
}

interface Fault {
  readonly status: number;
  count: number;
}

function readFaults(path: string): Map<string, Fault> {
  const lines = existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean) : [];

  return new Map(
    lines.map((line) => {
      const [status = '', count = '', target = ''] = line.split(' ');

      return [
        target,
        {
          status: Number(status),
          count: count === 'all' ? Number.POSITIVE_INFINITY : Number(count),
        },
      ];
    }),
  );
}

// the file a path names under the root, or null when there is none or the path climbs out
function resolveServedFile(root: string, path: string): string | null {
  const joined = join(root, path);

  if (!existsSync(joined) || !statSync(joined).isFile()) {
    return null;
  }

  const file = realpathSync(joined);

  return file.startsWith(`${realpathSync(root)}${sep}`) ? file : null;
}

if (import.meta.main) {
  const [directory = '', port = ''] = process.argv.slice(2);

  const server = await startStubAptArchive(directory, Number(port));

  const address = server.address();

  process.stdout.write(`listening ${typeof address === 'object' ? address?.port : address}\n`);
}
