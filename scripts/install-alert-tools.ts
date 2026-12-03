import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Runner } from './run-process.ts';
import { runProcess } from './run-process.ts';

interface Tool {
  readonly name: string;
  readonly version: string;
  readonly url: string;
  readonly sha256: string;

  // each binary with its path inside the archive
  readonly binaries: Readonly<Record<string, string>>;
}

export interface AlertToolPins {
  readonly tools: readonly Tool[];
  readonly chart: string;
  readonly chartVersion: string;
  readonly chartSha256: string;
}

export interface InstallAlertToolsOptions {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly run: Runner;
  readonly download: (url: string) => Promise<Uint8Array>;
  readonly pins: AlertToolPins;
  readonly printErr: (text: string) => void;
}

// promtool and amtool from the Prometheus and Alertmanager releases that the kube-prometheus-stack
// chart in infra/observability/metrics-chart.ts pins, Helm at the release the chart tests render
// with, and the chart's archive at that file's version, whose sha256 a moved release fails
const pinnedTools: AlertToolPins = {
  tools: [
    {
      name: 'prometheus',
      version: '3.15.0',
      url: 'https://github.com/prometheus/prometheus/releases/download/v3.15.0/prometheus-3.15.0.linux-amd64.tar.gz',
      sha256: '2a542df32eac02ee17b9d844fb2aa1de00dafa5476579ba8a3ba862e9d572ea0',
      binaries: { promtool: 'prometheus-3.15.0.linux-amd64/promtool' },
    },
    {
      name: 'alertmanager',
      version: '0.34.1',
      url: 'https://github.com/prometheus/alertmanager/releases/download/v0.34.1/alertmanager-0.34.1.linux-amd64.tar.gz',
      sha256: '265b9d1e55ef0d5306a436018af6d2b686c2ce051f03d968f7464ecb1372a7e8',
      binaries: { amtool: 'alertmanager-0.34.1.linux-amd64/amtool' },
    },
    {
      name: 'helm',
      version: '3.19.0',
      url: 'https://get.helm.sh/helm-v3.19.0-linux-amd64.tar.gz',
      sha256: 'a7f81ce08007091b86d8bd696eb4d86b8d0f2e1b9f6c714be62f82f96a594496',
      binaries: { helm: 'linux-amd64/helm' },
    },
  ],
  chart: 'oci://ghcr.io/prometheus-community/charts/kube-prometheus-stack',
  chartVersion: '91.8.2',
  chartSha256: 'dbd50ecc4b3c4a0231d8a7c766d4fd8690be4bf2230acb572849fae129797a23',
};

// Installs the offline alert checks' tools into ALERT_TOOLS_DIR, or ~/.cache/cloud-alert-tools,
// and pulls the pinned chart into charts/. A checksum that differs fails the install before it
// extracts anything, and a cache that holds a pin downloads nothing.
export async function installAlertTools(
  options: Readonly<InstallAlertToolsOptions>,
): Promise<number> {
  const env = options.env;
  const home = env['XDG_CACHE_HOME'] ?? join(homedir(), '.cache');

  // absolute, so the links resolve from any folder: a relative target would resolve under bin/
  const cache = resolve(env['ALERT_TOOLS_DIR'] ?? join(home, 'cloud-alert-tools'));

  await mkdir(join(cache, 'bin'), { recursive: true });

  for (const tool of options.pins.tools) {
    const failure = await installTool(options, cache, tool);

    if (failure !== undefined) {
      options.printErr(`${failure}\n`);

      return 1;
    }
  }

  const pulled = await pullChart(options, cache);

  if (pulled !== undefined) {
    options.printErr(`${pulled}\n`);

    return 1;
  }

  return 0;
}

async function installTool(
  options: Readonly<InstallAlertToolsOptions>,
  cache: string,
  tool: Tool,
): Promise<string | undefined> {
  const target = join(cache, `${tool.name}-${tool.version}`);

  if (!existsSync(target)) {
    const failure = await extractTool(options, cache, tool, target);

    if (failure !== undefined) {
      return failure;
    }
  }

  for (const binary of Object.keys(tool.binaries)) {
    const link = join(cache, 'bin', binary);

    await rm(link, { force: true });
    await symlink(join(target, binary), link);
  }

  return undefined;
}

async function extractTool(
  options: Readonly<InstallAlertToolsOptions>,
  cache: string,
  tool: Tool,
  target: string,
): Promise<string | undefined> {
  const archive = await tryDownload(options, tool.url);

  if (archive instanceof Error) {
    return archive.message;
  }

  if (new Bun.CryptoHasher('sha256').update(archive).digest('hex') !== tool.sha256) {
    return `install-alert-tools: ${tool.url} does not match its pinned SHA-256`;
  }

  const partial = `${target}.partial`;
  const archivePath = join(cache, `download-${tool.name}-${tool.version}.tgz`);

  await rm(partial, { recursive: true, force: true });
  await mkdir(partial, { recursive: true });
  await writeFile(archivePath, archive);

  for (const [binary, member] of Object.entries(tool.binaries)) {
    const stripped = member.split('/').length - 1;

    const extracted = await options.run([
      'tar',
      '-xzf',
      archivePath,
      '-C',
      partial,
      `--strip-components=${stripped}`,
      member,
    ]);

    if (extracted.exitCode !== 0) {
      await unlink(archivePath);

      return `install-alert-tools: cannot extract ${member}: ${extracted.stderr.toString().trim()}`;
    }

    await chmod(join(partial, binary), 0o755);
  }

  await unlink(archivePath);
  await rename(partial, target);

  return undefined;
}

async function tryDownload(
  options: Readonly<InstallAlertToolsOptions>,
  url: string,
): Promise<Uint8Array | Error> {
  try {
    return await options.download(url);
  } catch (error) {
    return new Error(`install-alert-tools: cannot download ${url}: ${String(error)}`);
  }
}

// pulls the pinned chart into <cache>/charts with the pinned Helm, and checks its archive against
// the pinned SHA-256
async function pullChart(
  options: Readonly<InstallAlertToolsOptions>,
  cache: string,
): Promise<string | undefined> {
  const pins = options.pins;
  const folder = join(cache, 'charts');
  const archive = join(folder, `${pins.chart.split('/').at(-1) ?? ''}-${pins.chartVersion}.tgz`);

  if (!existsSync(archive)) {
    await mkdir(folder, { recursive: true });

    const pulled = await options.run([
      join(cache, 'bin', 'helm'),
      'pull',
      pins.chart,
      '--version',
      pins.chartVersion,
      '-d',
      folder,
    ]);

    if (pulled.exitCode !== 0) {
      return `install-alert-tools: cannot pull ${pins.chart}: ${pulled.stderr.toString().trim()}`;
    }
  }

  const bytes = await readFile(archive);

  if (new Bun.CryptoHasher('sha256').update(bytes).digest('hex') !== pins.chartSha256) {
    await rm(archive, { force: true });

    return `install-alert-tools: ${pins.chart}:${pins.chartVersion} does not match its pinned SHA-256`;
  }

  return undefined;
}

async function readWithRetry(url: string): Promise<Uint8Array> {
  let failure: unknown;

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(url);

      if (response.ok) {
        const bytes = await response.arrayBuffer();

        return new Uint8Array(bytes);
      }

      failure = new Error(`HTTP ${response.status}`);
    } catch (error) {
      failure = error;
    }
  }

  throw failure;
}

if (import.meta.main) {
  process.exitCode = await installAlertTools({
    env: process.env,
    run: runProcess,
    pins: pinnedTools,
    download: readWithRetry,
    printErr: (text) => {
      process.stderr.write(text);
    },
  });
}
