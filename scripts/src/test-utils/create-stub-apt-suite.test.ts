import { expect, test } from 'bun:test';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { createStubAptSuite } from './create-stub-apt-suite.ts';
import { runChecked } from './run-checked.ts';

// A host without dpkg-deb skips these cases, so a branch can push from it; CI sets CI and has
// dpkg-deb, so there a missing one fails each case.
const skipsWithoutDpkg = Bun.which('dpkg-deb') === null && process.env['CI'] === undefined;

function setupTest() {
  const temp = createTempDir('create-stub-apt-suite-');

  return { directory: temp.path };
}

test.skipIf(skipsWithoutDpkg)(
  'it writes a packages entry for each package with its deb s path size and sha256',
  async () => {
    const ctx = setupTest();
    const archive = join(ctx.directory, 'archive');

    await createStubAptSuite(
      archive,
      'noble-updates',
      'cloud-stub=1.0-1/cloud-stub-lib',
      'cloud-stub-lib=2.0-1',
    );

    const index = await readFile(
      join(archive, 'dists/noble-updates/main/binary-amd64/Packages'),
      'utf8',
    );

    // each size and hash is that of the .deb, read once with stat and sha256sum
    expect(index).toBe(`Package: cloud-stub
Version: 1.0-1
Architecture: all
Maintainer: stub <stub@example.invalid>
Depends: cloud-stub-lib
Description: stub package
Filename: pool/main/cloud-stub_1.0-1_all.deb
Size: 520
SHA256: 19a7ccc04c4aab22904042cfafe06302884f7af9ef7d78e8380c4634dd89b483

Package: cloud-stub-lib
Version: 2.0-1
Architecture: all
Maintainer: stub <stub@example.invalid>
Description: stub package
Filename: pool/main/cloud-stub-lib_2.0-1_all.deb
Size: 512
SHA256: 34c3692669ed6db762484a311e7c87fc7734fd8932818c45368e0dfc1d868e47

`);
  },
);

test.skipIf(skipsWithoutDpkg)(
  'it writes an empty packages index for each other component',
  async () => {
    const ctx = setupTest();
    const dists = join(ctx.directory, 'archive/dists/noble');

    await createStubAptSuite(join(ctx.directory, 'archive'), 'noble', 'cloud-stub=1.0-1');

    const entries = await readdir(dists, { recursive: true, withFileTypes: true });

    expect(
      entries
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name).slice(dists.length + 1))
        .toSorted(),
    ).toStrictEqual([
      'Release',
      'main/binary-amd64/Packages',
      'multiverse/binary-amd64/Packages',
      'restricted/binary-amd64/Packages',
      'universe/binary-amd64/Packages',
    ]);

    const others = await Promise.all(
      ['universe', 'restricted', 'multiverse'].map((component) =>
        readFile(join(dists, component, 'binary-amd64/Packages'), 'utf8'),
      ),
    );

    expect(others).toStrictEqual(['', '', '']);
  },
);

test.skipIf(skipsWithoutDpkg)(
  'it writes a release that lists each index with its sha256 and size',
  async () => {
    const ctx = setupTest();
    const dists = join(ctx.directory, 'archive/dists/noble-security');

    await createStubAptSuite(join(ctx.directory, 'archive'), 'noble-security', 'cloud-stub=1.0-1');

    const release = await readFile(join(dists, 'Release'), 'utf8');

    expect(release).toBe(`Origin: Ubuntu
Suite: noble-security
Codename: noble
Date: Thu, 01 Jan 2026 00:00:00 UTC
Architectures: amd64
Components: main universe restricted multiverse
SHA256:
 eb6bdf2147aaba4e3d62e730574501320e2a5b9e20678f7fd086cf9ea68c9a29 248 main/binary-amd64/Packages
 e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855 0 universe/binary-amd64/Packages
 e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855 0 restricted/binary-amd64/Packages
 e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855 0 multiverse/binary-amd64/Packages
`);

    const entries = await readdir(dists);

    expect(entries.toSorted()).toStrictEqual([
      'Release',
      'main',
      'multiverse',
      'restricted',
      'universe',
    ]);
  },
);

test.skipIf(skipsWithoutDpkg)(
  'it builds a deb with the package s name version and dependency',
  async () => {
    const ctx = setupTest();

    await createStubAptSuite(
      join(ctx.directory, 'archive'),
      'noble',
      'cloud-stub=1.0-1/cloud-stub-lib',
    );

    const fields = await runChecked([
      'dpkg-deb',
      '-f',
      join(ctx.directory, 'archive/pool/main/cloud-stub_1.0-1_all.deb'),
      'Package',
      'Version',
      'Architecture',
      'Depends',
    ]);

    expect(fields.stdout).toBe(
      'Package: cloud-stub\nVersion: 1.0-1\nArchitecture: all\nDepends: cloud-stub-lib\n',
    );
  },
);

test.skipIf(skipsWithoutDpkg)(
  'it builds one package and version as the same deb in two archives',
  async () => {
    const ctx = setupTest();

    await createStubAptSuite(join(ctx.directory, 'live'), 'noble-updates', 'cloud-stub=1.0-1');

    // the second build must land in another second of the wall clock, so a .deb that took a
    // timestamp from it would differ
    const firstSecond = Math.floor(Date.now() / 1000);

    await waitFor(() => {
      expect(Math.floor(Date.now() / 1000)).toBeGreaterThan(firstSecond);
    });

    await createStubAptSuite(join(ctx.directory, 'snapshot'), 'noble-updates', 'cloud-stub=1.0-1');

    const [live, snapshot] = await Promise.all(
      ['live', 'snapshot'].map((name) =>
        readFile(join(ctx.directory, name, 'pool/main/cloud-stub_1.0-1_all.deb')),
      ),
    );

    expect(snapshot).toStrictEqual(live);
  },
);
