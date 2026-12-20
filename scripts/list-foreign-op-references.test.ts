import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { listForeignOpReferences } from './list-foreign-op-references.ts';

test('it names each variable whose reference is not in the cloud-deploy vault', () => {
  const found = listForeignOpReferences(
    [
      '# EXAMPLE_COMMENT=op://cloud/ignored/credential',
      '',
      'PLAIN_VALUE=example',
      'DEPLOY_TOKEN=op://cloud-deploy/example-item/credential',
      'OTHER_VAULT=op://cloud/example-item/credential',
      'QUOTED_TOKEN="op://cloud-deploy/example-item/credential"',
      'AGENTS_TOKEN=op://agents/example-item/credential',
    ].join('\n'),
  );

  expect(found).toStrictEqual(['OTHER_VAULT', 'QUOTED_TOKEN', 'AGENTS_TOKEN']);
});

test('it finds nothing in an env file that reads only the cloud-deploy vault', () => {
  expect(
    listForeignOpReferences(
      '# note\nEXAMPLE_ONE=op://cloud-deploy/one/credential\nEXAMPLE_TWO=plain\n',
    ),
  ).toStrictEqual([]);
});

test('it finds no reference outside the cloud-deploy vault in .env, because the release job reads only that vault', () => {
  const text = readFileSync(join(import.meta.dir, '..', '.env'), 'utf8');

  expect(listForeignOpReferences(text)).toStrictEqual([]);
});
