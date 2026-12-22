import { expect, test } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { z } from 'zod';
import { runAlertTool } from '../src/test-utils/run-alert-tool.ts';
import { alloyChart } from './alloy-chart.ts';
import { buildAlloyValues } from './build-alloy-values.ts';

// The pinned Helm renders the chart that alloy-chart.ts pins with the values that
// build-alloy-values.ts builds, as Pulumi's Chart does, naming the ConfigMap alloy-config-1a2b3c4d,
// as Pulumi names one.
async function setupTest() {
  const temp = createTempDir('alloy-chart-');

  // the path is relative to the Pulumi project folder, infra/
  const chart = join(import.meta.dir, '..', alloyChart.chart);

  const archive = await readFile(chart);

  // the sha256 of the chart archive at alloy-chart.ts's version, so a moved release fails the case
  invariant(
    new Bun.CryptoHasher('sha256').update(archive).digest('hex') ===
      'bfdda6cb770c3526444897b9cb5a4fb33711c608d364d9e7857ec699a2fff4fb',
    `${chart} does not match its pinned SHA-256`,
  );

  const values = join(temp.path, 'values.json');

  await writeFile(values, JSON.stringify(buildAlloyValues('alloy-config-1a2b3c4d')));

  return { tempDirectory: temp.path, release: 'alloy', chart, values };
}

test('it renders no configmap and mounts alloys config from the configmap the values name', async () => {
  const ctx = await setupTest();

  const result = await runAlertTool({
    tool: 'helm',
    args: ['template', ctx.release, ctx.chart, '--namespace', 'observability', '-f', ctx.values],
    tempDirectory: ctx.tempDirectory,
  });

  expect({ exitCode: result.exitCode, stderr: result.stderr }).toStrictEqual({
    exitCode: 0,
    stderr: '',
  });

  // the kinds the chart renders that hold config, the ConfigMap the DaemonSet's config volume
  // names, and the file Alloy runs
  const documents = z.array(z.unknown()).parse(Bun.YAML.parse(result.stdout));
  const objects = z.array(z.looseObject({ kind: z.string() })).parse(documents.filter(Boolean));

  const volumeSchema = z.object({
    name: z.string(),
    configMap: z.object({ name: z.string() }).optional(),
  });

  const containerSchema = z.object({ name: z.string(), args: z.array(z.string()) });

  const podSpec = z.object({
    containers: z.array(containerSchema),
    volumes: z.array(volumeSchema),
  });

  const template = z.object({ spec: podSpec });

  const daemonSet = z
    .object({ spec: z.object({ template }) })
    .parse(objects.find((object) => object.kind === 'DaemonSet'));

  const pod = daemonSet.spec.template.spec;

  expect({
    configMaps: objects.filter((object) => object.kind === 'ConfigMap').length,
    secrets: objects.filter((object) => object.kind === 'Secret').length,
    configVolume: pod.volumes.find((volume) => volume.name === 'config')?.configMap?.name,
    configFile: pod.containers.find((container) => container.name === 'alloy')?.args[1],
  }).toStrictEqual({
    configMaps: 0,
    secrets: 0,
    configVolume: 'alloy-config-1a2b3c4d',
    configFile: '/etc/alloy/config.alloy',
  });
});

test('it renders the alloy container with the entry script before the charts run arguments over the nodes log and storage directories', async () => {
  const ctx = await setupTest();

  const result = await runAlertTool({
    tool: 'helm',
    args: [
      'template',
      ctx.release,
      ctx.chart,
      '--namespace',
      'observability',
      '-f',
      ctx.values,
      '--show-only',
      'templates/controllers/daemonset.yaml',
    ],
    tempDirectory: ctx.tempDirectory,
  });

  expect({ exitCode: result.exitCode, stderr: result.stderr }).toStrictEqual({
    exitCode: 0,
    stderr: '',
  });

  // the Alloy container's command against the one build-alloy-values.ts builds, its first
  // arguments, any init container, and each pod volume the entry script reads or writes with its
  // host path
  const volumeMount = z.object({
    name: z.string(),
    mountPath: z.string(),
    readOnly: z.boolean().optional(),
  });

  const containerSchema = z.object({
    name: z.string(),
    command: z.array(z.string()).optional(),
    args: z.array(z.string()),
    volumeMounts: z.array(volumeMount),
  });

  const volumeSchema = z.object({
    name: z.string(),
    hostPath: z.object({ path: z.string() }).optional(),
  });

  const podSpec = z.object({
    initContainers: z.array(z.unknown()).optional(),
    containers: z.array(containerSchema),
    volumes: z.array(volumeSchema),
  });

  const template = z.object({ spec: podSpec });
  const daemonSet = z.object({ spec: z.object({ template }) }).parse(Bun.YAML.parse(result.stdout));
  const pod = daemonSet.spec.template.spec;
  const alloy = pod.containers.find((container) => container.name === 'alloy');

  invariant(alloy !== undefined, 'the DaemonSet runs no alloy container');

  expect({
    command: alloy.command,
    args: alloy.args.slice(0, 3),
    initContainers: pod.initContainers?.length ?? 0,
    mounts: alloy.volumeMounts
      .filter((mount) => ['varlog', 'storage'].includes(mount.name))
      .map((mount) => ({
        name: mount.name,
        mountPath: mount.mountPath,
        mode: mount.readOnly === true ? 'ro' : 'rw',
        hostPath: pod.volumes.find((volume) => volume.name === mount.name)?.hostPath?.path,
      })),
  }).toStrictEqual({
    command: buildAlloyValues('alloy-config-1a2b3c4d').alloy.command,
    args: ['run', '/etc/alloy/config.alloy', '--storage.path=/var/lib/alloy'],
    initContainers: 0,
    mounts: [
      { name: 'varlog', mountPath: '/var/log', mode: 'ro', hostPath: '/var/log' },
      { name: 'storage', mountPath: '/var/lib/alloy', mode: 'rw', hostPath: '/var/lib/alloy' },
    ],
  });
});
