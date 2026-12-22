// The gitleaks config under test, run by the agent image's gitleaks over a case folder mounted at
// /opt, as the image check runs it. Run it through `bun run test:agent-image`.
import { expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { faker } from '@faker-js/faker';
import { createTempDir } from '@zgeoff/testing/fs';
import { run } from '@zgeoff/testing/process';
import { z } from 'zod';
import { createRunID } from './src/test-utils/create-run-id.ts';
import { readRequiredEnv } from './src/test-utils/read-required-env.ts';
import { registerDockerCleanup } from './src/test-utils/register-docker-cleanup.ts';
import { runChecked } from './src/test-utils/run-checked.ts';

// The case folder's /opt with auto-mode's dist directory and Chrome's accessibility resources, where
// the image keeps them, and no file in either: each case writes its own.
async function setupTest() {
  const image = readRequiredEnv('AGENT_IMAGE', 'bun run test:agent-image');
  const container = `agent-image-gitleaks-${createRunID()}`;
  const tree = createTempDir('agent-image-gitleaks-').path;
  const opt = join(tree, 'opt');

  registerDockerCleanup({ containers: [container] });

  await mkdir(join(opt, 'auto-mode/dist'), { recursive: true });
  await mkdir(join(opt, 'chrome/resources/accessibility'), { recursive: true });

  return {
    // split here so the repo's own scan does not match this file
    bedrockPattern: `bedrock-api-key-${btoa('bedrock.amazonaws.com')}`,

    // a GitHub token that matches gitleaks' github-pat rule, and an extension key shaped like
    // Chrome's that matches its generic-api-key rule, both from the run's faker seed
    githubToken: `ghp_${faker.string.hexadecimal({ length: 36, casing: 'lower', prefix: '' })}`,
    chromeKey: `MIIEvgIBADANBgkqhkiG9w0BAQEFAASC${faker.string.hexadecimal({ length: 40, casing: 'lower', prefix: '' })}`,

    writeOptFile: async (path: string, content: string) => {
      await mkdir(dirname(join(opt, path)), { recursive: true });
      await writeFile(join(opt, path), content);
    },

    // the image's gitleaks over the case's /opt with the config under test; returns the status,
    // each finding, and the log with its times and size masked
    runScan: async () => {
      // the image's user reads each file through the read-only mount
      await runChecked(['chmod', '-R', 'a+rX', tree]);

      const result = await run([
        'docker',
        'run',
        '--rm',
        '--name',
        container,
        '--network',
        'none',
        '--entrypoint',
        'gitleaks',
        '-v',
        `${opt}:/opt:ro`,
        '-v',
        `${join(import.meta.dir, 'agent-image-gitleaks.toml')}:/run/gitleaks.toml:ro`,
        image,
        'dir',
        '/opt',
        '--config',
        '/run/gitleaks.toml',
        '--no-banner',
        '--no-color',
        '--redact',
        '--report-format',
        'json',
        '--report-path',
        '-',
      ]);

      const findings = z
        .array(z.object({ RuleID: z.string(), File: z.string(), StartLine: z.number() }))
        .parse(JSON.parse(result.stdout));

      return {
        exitCode: result.exitCode,
        findings: findings.toSorted((left, right) => (left.File < right.File ? -1 : 1)),
        log: result.stderr
          .replaceAll(/^[0-9]+:[0-9]{2}[AP]M /gmu, '')
          .replaceAll(/scanned ~[0-9]+ bytes \([^)]*\) in .*$/gmu, 'scanned SIZE in T'),
      };
    },

    toRuleFile: (pattern: string) =>
      `{"rules":[{"id":"aws-amazon-bedrock-api-key-short-lived","pattern":{"source":"${pattern}","flags":"","engine":"js"}}]}`,

    toEditBundle: (pattern: string) =>
      `const rules = [{\n\tid: "aws-amazon-bedrock-api-key-short-lived",\n\tpattern: {\n\t\t"source": "${pattern}",\n\t},\n}];\n`,
  };
}

test('it passes the bedrock rule pattern in secret rules json', async () => {
  const ctx = await setupTest();

  await ctx.writeOptFile('auto-mode/dist/secret-rules.json', ctx.toRuleFile(ctx.bedrockPattern));

  const scan = await ctx.runScan();

  expect(scan).toStrictEqual({
    exitCode: 0,
    findings: [],
    log: 'INF scanned SIZE in T\nINF no leaks found\n',
  });
});

test('it passes the bedrock rule pattern in a classify edit bundle', async () => {
  const ctx = await setupTest();

  await ctx.writeOptFile(
    'auto-mode/dist/classify-edit-B10-ua5i.js',
    ctx.toEditBundle(ctx.bedrockPattern),
  );

  const scan = await ctx.runScan();

  expect(scan).toStrictEqual({
    exitCode: 0,
    findings: [],
    log: 'INF scanned SIZE in T\nINF no leaks found\n',
  });
});

test('it fails the bedrock rule pattern in secret rules json outside auto mode dist', async () => {
  const ctx = await setupTest();

  await ctx.writeOptFile('auto-mode/lib/secret-rules.json', ctx.toRuleFile(ctx.bedrockPattern));
  await ctx.writeOptFile('other/secret-rules.json', ctx.toRuleFile(ctx.bedrockPattern));

  const scan = await ctx.runScan();

  expect(scan).toStrictEqual({
    exitCode: 1,
    findings: [
      {
        RuleID: 'aws-amazon-bedrock-api-key-short-lived',
        File: '/opt/auto-mode/lib/secret-rules.json',
        StartLine: 1,
      },
      {
        RuleID: 'aws-amazon-bedrock-api-key-short-lived',
        File: '/opt/other/secret-rules.json',
        StartLine: 1,
      },
    ],
    log: 'INF scanned SIZE in T\nWRN leaks found: 2\n',
  });
});

test('it fails a github token beside the bedrock rule pattern in secret rules json', async () => {
  const ctx = await setupTest();

  await ctx.writeOptFile(
    'auto-mode/dist/secret-rules.json',
    `${ctx.toRuleFile(ctx.bedrockPattern)}\n{"token":"${ctx.githubToken}"}\n`,
  );

  const scan = await ctx.runScan();

  expect(scan).toStrictEqual({
    exitCode: 1,
    findings: [
      { RuleID: 'github-pat', File: '/opt/auto-mode/dist/secret-rules.json', StartLine: 2 },
    ],
    log: 'INF scanned SIZE in T\nWRN leaks found: 1\n',
  });
});

test('it fails a github token beside the bedrock rule pattern in a classify edit bundle', async () => {
  const ctx = await setupTest();

  await ctx.writeOptFile(
    'auto-mode/dist/classify-edit-B10-ua5i.js',
    `${ctx.toEditBundle(ctx.bedrockPattern)}const token = "${ctx.githubToken}";\n`,
  );

  const scan = await ctx.runScan();

  expect(scan).toStrictEqual({
    exitCode: 1,
    findings: [
      { RuleID: 'github-pat', File: '/opt/auto-mode/dist/classify-edit-B10-ua5i.js', StartLine: 7 },
    ],
    log: 'INF scanned SIZE in T\nWRN leaks found: 1\n',
  });
});

test('it passes the extension key in chromes reading mode manifest', async () => {
  const ctx = await setupTest();

  await ctx.writeOptFile(
    'chrome/resources/accessibility/reading_mode_gdocs_helper_manifest.json',
    `{\n  "key": "${ctx.chromeKey}",\n  "manifest_version": 3\n}\n`,
  );

  const scan = await ctx.runScan();

  expect(scan).toStrictEqual({
    exitCode: 0,
    findings: [],
    log: 'INF scanned SIZE in T\nINF no leaks found\n',
  });
});

test('it fails the extension key in another chrome manifest', async () => {
  const ctx = await setupTest();

  await ctx.writeOptFile(
    'chrome/resources/accessibility/other_manifest.json',
    `{\n  "key": "${ctx.chromeKey}",\n  "manifest_version": 3\n}\n`,
  );

  const scan = await ctx.runScan();

  expect(scan).toStrictEqual({
    exitCode: 1,
    findings: [
      {
        RuleID: 'generic-api-key',
        File: '/opt/chrome/resources/accessibility/other_manifest.json',
        StartLine: 2,
      },
    ],
    log: 'INF scanned SIZE in T\nWRN leaks found: 1\n',
  });
});

test('it fails a github token beside the extension key in chromes reading mode manifest', async () => {
  const ctx = await setupTest();

  await ctx.writeOptFile(
    'chrome/resources/accessibility/reading_mode_gdocs_helper_manifest.json',
    `{\n  "key": "${ctx.chromeKey}",\n  "token": "${ctx.githubToken}"\n}\n`,
  );

  const scan = await ctx.runScan();

  expect(scan).toStrictEqual({
    exitCode: 1,
    findings: [
      {
        RuleID: 'github-pat',
        File: '/opt/chrome/resources/accessibility/reading_mode_gdocs_helper_manifest.json',
        StartLine: 3,
      },
    ],
    log: 'INF scanned SIZE in T\nWRN leaks found: 1\n',
  });
});
