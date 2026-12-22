import { chmodSync, lstatSync, lutimesSync, readdirSync } from 'node:fs';
import { appendFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runChecked } from './run-checked.ts';

// One unsigned suite of an apt archive, of empty packages given as <package>=<version>[/<depends>].
// The .deb of a package and version is byte for byte the same in any archive, so two archives can
// serve it as the Ubuntu archive and its snapshot do. It needs dpkg-deb.
export async function createStubAptSuite(
  archive: string,
  suite: string,
  ...packages: readonly string[]
): Promise<void> {
  const components = ['main', 'universe', 'restricted', 'multiverse'];
  const dists = join(archive, 'dists', suite);

  await mkdir(join(archive, 'pool/main'), { recursive: true });

  for (const component of components) {
    await mkdir(join(dists, component, 'binary-amd64'), { recursive: true });
    await writeFile(join(dists, component, 'binary-amd64/Packages'), '');
  }

  const work = await mkdtemp(join(tmpdir(), 'stub-apt-suite-'));

  for (const spec of packages) {
    const [name = '', rest = ''] = spec.split('=');
    const [version = '', depends] = rest.split('/');
    const deb = `pool/main/${name}_${version}_all.deb`;
    const root = join(work, name);

    const control = [
      `Package: ${name}`,
      `Version: ${version}`,
      'Architecture: all',
      'Maintainer: stub <stub@example.invalid>',
      ...(depends === undefined ? [] : [`Depends: ${depends}`]),
      'Description: stub package',
    ]
      .map((line) => `${line}\n`)
      .join('');

    await mkdir(join(root, 'DEBIAN'), { recursive: true });
    await writeFile(join(root, 'DEBIAN/control'), control);

    normalizeTree(root);

    await runChecked(
      ['dpkg-deb', '--root-owner-group', '-Zgzip', '--build', root, join(archive, deb)],
      { env: { SOURCE_DATE_EPOCH: '0' } },
    );

    const built = await readFile(join(archive, deb));

    await appendFile(
      join(dists, 'main/binary-amd64/Packages'),
      `${control}Filename: ${deb}\nSize: ${built.byteLength}\nSHA256: ${toSHA256(built)}\n\n`,
    );
  }

  await rm(work, { recursive: true, force: true });

  const indexes: string[] = [];

  for (const component of components) {
    const index = `${component}/binary-amd64/Packages`;

    const content = await readFile(join(dists, index));
    const info = await stat(join(dists, index));

    indexes.push(` ${toSHA256(content)} ${info.size} ${index}\n`);
  }

  await writeFile(
    join(dists, 'Release'),
    `Origin: Ubuntu
Suite: ${suite}
Codename: noble
Date: Thu, 01 Jan 2026 00:00:00 UTC
Architectures: amd64
Components: main universe restricted multiverse
SHA256:
${indexes.join('')}`,
  );
}

// the .deb records each file's mode and time, so both are set and neither follows the caller's
// umask or clock
function normalizeTree(path: string): void {
  const isDirectory = lstatSync(path).isDirectory();

  if (isDirectory) {
    for (const entry of readdirSync(path)) {
      normalizeTree(join(path, entry));
    }
  }

  const mode = isDirectory ? 0o755 : 0o644;

  chmodSync(path, mode);
  lutimesSync(path, 0, 0);
}

function toSHA256(content: Uint8Array): string {
  return new Bun.CryptoHasher('sha256').update(content).digest('hex');
}
