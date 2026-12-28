import { expect, mock, onTestFinished, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkTopology } from './check-topology.ts';

async function setupTest() {
  const root = await mkdtemp(join(tmpdir(), 'check-topology-'));

  onTestFinished(() => rm(root, { recursive: true, force: true }));

  // the directories of the files it reads, which every checkout has
  await mkdir(join(root, 'infra'));
  await mkdir(join(root, '.github', 'workflows'), { recursive: true });
  await writeFile(join(root, '.github', 'workflows', 'host.yml'), 'jobs: {}\n');

  const printOut = mock<(text: string) => void>();
  const printErr = mock<(text: string) => void>();

  return { root, printOut, printErr };
}

test('it passes when every copy agrees with the constants', async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.root, 'infra', 'Pulumi.prod.yaml'),
    `config:
  geoff-cloud:atcGateway:
    image: ghcr.io/zgeoff/atc-gateway:2.27.0
    daemons:
      geoffcloud-ovh: { address: 100.69.47.33:8415, daemonID: 087031fd-6df6-42fb-a2e9-76e1f0e363d9 }
      home-pc: { address: 100.67.122.120:8415 }
      geoffcloud-home: { address: 100.77.108.100:8415 }
`,
  );

  await writeFile(
    join(ctx.root, '.github', 'workflows', 'main.yml'),
    `jobs:
  build: { steps: [{ uses: actions/checkout@v6 }] }
  apply: { steps: [{ uses: tailscale/github-action@d1b6cd2, with: { tags: tag:cloud-deploy } }] }
`,
  );

  const exitCode = await checkTopology({
    args: [ctx.root],
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  expect(exitCode).toBe(0);

  expect(ctx.printOut).toHaveBeenCalledExactlyOnceWith(
    'check-topology: 4 copies agree with packages/topology\n',
  );

  expect(ctx.printErr).not.toHaveBeenCalled();
});

test('it fails a stack config daemon address that differs from the constants', async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.root, 'infra', 'Pulumi.prod.yaml'),
    `config:
  geoff-cloud:atcGateway:
    daemons:
      geoffcloud-ovh: { address: 100.69.47.33:8415 }
      home-pc: { address: 100.67.122.121:8415 }
      geoffcloud-home: { address: 100.77.108.100:8415 }
`,
  );

  await writeFile(
    join(ctx.root, '.github', 'workflows', 'main.yml'),
    `jobs:
  apply: { steps: [{ uses: tailscale/github-action@d1b6cd2, with: { tags: tag:cloud-deploy } }] }
`,
  );

  const exitCode = await checkTopology({
    args: [ctx.root],
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  expect(exitCode).toBe(1);

  expect(ctx.printErr).toHaveBeenCalledExactlyOnceWith(
    'check-topology: infra/Pulumi.prod.yaml: geoff-cloud:atcGateway.daemons.home-pc.address is "100.67.122.121:8415", but packages/topology gives "100.67.122.120:8415"\n',
  );

  expect(ctx.printOut).not.toHaveBeenCalled();
});

test("it fails the deploy workflow's tailnet tag when it differs from the constants", async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.root, 'infra', 'Pulumi.prod.yaml'),
    `config:
  geoff-cloud:atcGateway:
    daemons:
      geoffcloud-ovh: { address: 100.69.47.33:8415 }
      home-pc: { address: 100.67.122.120:8415 }
      geoffcloud-home: { address: 100.77.108.100:8415 }
`,
  );

  await writeFile(
    join(ctx.root, '.github', 'workflows', 'main.yml'),
    `jobs:
  apply: { steps: [{ uses: tailscale/github-action@d1b6cd2, with: { tags: tag:cloud } }] }
`,
  );

  const exitCode = await checkTopology({
    args: [ctx.root],
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  expect(exitCode).toBe(1);

  expect(ctx.printErr).toHaveBeenCalledExactlyOnceWith(
    'check-topology: .github/workflows/main.yml: jobs.apply: tailscale/github-action\'s tags is "tag:cloud", but packages/topology gives "tag:cloud-deploy"\n',
  );
});

test("it passes the switch job's own tailnet tag in the host workflow", async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.root, 'infra', 'Pulumi.prod.yaml'),
    `config:
  geoff-cloud:atcGateway:
    daemons:
      geoffcloud-ovh: { address: 100.69.47.33:8415 }
      home-pc: { address: 100.67.122.120:8415 }
      geoffcloud-home: { address: 100.77.108.100:8415 }
`,
  );

  await writeFile(
    join(ctx.root, '.github', 'workflows', 'main.yml'),
    `jobs:
  release: { steps: [{ uses: tailscale/github-action@d1b6cd2, with: { tags: tag:cloud-deploy } }] }
`,
  );

  await writeFile(
    join(ctx.root, '.github', 'workflows', 'host.yml'),
    `jobs:
  switch-host: { steps: [{ uses: tailscale/github-action@d1b6cd2, with: { tags: tag:cloud-host-switch } }] }
`,
  );

  const exitCode = await checkTopology({
    args: [ctx.root],
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  expect({
    exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 0,
    stdout: 'check-topology: 5 copies agree with packages/topology\n',
    stderr: '',
  });
});

test('it fails the switch job when it joins with the deploy tag, which may not ssh to the host', async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.root, 'infra', 'Pulumi.prod.yaml'),
    `config:
  geoff-cloud:atcGateway:
    daemons:
      geoffcloud-ovh: { address: 100.69.47.33:8415 }
      home-pc: { address: 100.67.122.120:8415 }
      geoffcloud-home: { address: 100.77.108.100:8415 }
`,
  );

  await writeFile(join(ctx.root, '.github', 'workflows', 'main.yml'), 'jobs: {}\n');

  await writeFile(
    join(ctx.root, '.github', 'workflows', 'host.yml'),
    `jobs:
  switch-host: { steps: [{ uses: tailscale/github-action@d1b6cd2, with: { tags: tag:cloud-deploy } }] }
`,
  );

  const exitCode = await checkTopology({
    args: [ctx.root],
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  expect({
    exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'check-topology: .github/workflows/host.yml: jobs.switch-host: tailscale/github-action\'s tags is "tag:cloud-deploy", but packages/topology gives "tag:cloud-host-switch"\n',
  });
});

test('it fails a file it cannot read before it compares any copy', async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.root, 'infra', 'Pulumi.prod.yaml'),
    `config:
  geoff-cloud:atcGateway:
    daemons:
      geoffcloud-ovh: { address: 100.69.47.33:8416 }
      home-pc: { address: 100.67.122.120:8415 }
      geoffcloud-home: { address: 100.77.108.100:8415 }
`,
  );

  const exitCode = await checkTopology({
    args: [ctx.root],
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  expect(exitCode).toBe(1);

  expect(ctx.printErr).toHaveBeenCalledExactlyOnceWith(
    'check-topology: cannot read .github/workflows/main.yml\n',
  );

  expect(ctx.printOut).not.toHaveBeenCalled();
});

test('it fails a copy that its file lacks', async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.root, 'infra', 'Pulumi.prod.yaml'),
    `config:
  geoff-cloud:atcGateway:
    daemons:
      geoffcloud-ovh: { address: 100.69.47.33:8415 }
      geoffcloud-home: { address: 100.77.108.100:8415 }
`,
  );

  await writeFile(join(ctx.root, '.github', 'workflows', 'main.yml'), 'jobs: {}\n');

  const exitCode = await checkTopology({
    args: [ctx.root],
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  expect(exitCode).toBe(1);

  expect(ctx.printErr).toHaveBeenCalledExactlyOnceWith(
    'check-topology: infra/Pulumi.prod.yaml: geoff-cloud:atcGateway.daemons.home-pc.address is nothing, but packages/topology gives "100.67.122.120:8415"\n',
  );
});

test('it prints its usage for more than one argument', async () => {
  const ctx = await setupTest();

  const exitCode = await checkTopology({
    args: [ctx.root, ctx.root],
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  expect(exitCode).toBe(2);
  expect(ctx.printErr).toHaveBeenCalledExactlyOnceWith('usage: check-topology.ts [repo root]\n');
});

test('it fails the home switch job when it joins with the deploy tag', async () => {
  const ctx = await setupTest();

  await writeFile(
    join(ctx.root, 'infra', 'Pulumi.prod.yaml'),
    `config:
  geoff-cloud:atcGateway:
    daemons:
      geoffcloud-ovh: { address: 100.69.47.33:8415 }
      home-pc: { address: 100.67.122.120:8415 }
      geoffcloud-home: { address: 100.77.108.100:8415 }
`,
  );

  await writeFile(join(ctx.root, '.github', 'workflows', 'main.yml'), 'jobs: {}\n');

  await writeFile(
    join(ctx.root, '.github', 'workflows', 'host.yml'),
    `jobs:
  switch-home: { steps: [{ uses: tailscale/github-action@d1b6cd2, with: { tags: tag:cloud-deploy } }] }
`,
  );

  const exitCode = await checkTopology({
    args: [ctx.root],
    printOut: ctx.printOut,
    printErr: ctx.printErr,
  });

  expect({
    exitCode,
    stdout: ctx.printOut.mock.calls.flat().join(''),
    stderr: ctx.printErr.mock.calls.flat().join(''),
  }).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr:
      'check-topology: .github/workflows/host.yml: jobs.switch-home: tailscale/github-action\'s tags is "tag:cloud-deploy", but packages/topology gives "tag:cloud-host-switch"\n',
  });
});
