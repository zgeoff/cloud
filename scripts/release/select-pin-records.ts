import { findJSONField } from '../find-json-field.ts';
import type { PinLine, ReleaseRecord } from './release-registry.ts';

const file = 'infra/Pulumi.prod.yaml';

// During the freeze only the table checker and writer need the applied stack's pin layout.
// Discovery and bumping continue to reject both layouts through the same frozen record.
export function selectPinRecords(
  records: readonly ReleaseRecord[],
  files: Readonly<Record<string, string>>,
): readonly ReleaseRecord[] {
  const stack = files[file];

  if (
    stack === undefined ||
    !records.some((record) => record.name === 'nixie') ||
    !stack.includes('geoff-cloud:nixie')
  ) {
    return records;
  }

  const config = findJSONField(Bun.YAML.parse(stack), 'config');
  const nixie = findJSONField(config, 'geoff-cloud:nixie');

  if (findJSONField(nixie, 'phase') !== 'v2') {
    return records;
  }

  return records.map((record) => (record.name === 'nixie' ? v2Record(record) : record));
}

function v2Record(record: ReleaseRecord): ReleaseRecord {
  const packages = record.pins.find((pin) => pin.id === 'nixie-contract');

  if (packages === undefined) {
    throw new Error('missing nixie package pins');
  }

  // One shared version group forces the five release images and both packages to agree.
  return {
    ...record,
    pins: [
      {
        ...packages,
        id: 'nixie',
        title: 'nixie v2 images and packages',
        lines: [
          releaseImage('image', 'nixie', 'digest'),
          releaseImage('backupImage', 'nixie-backup', 'backupDigest'),
          releaseImage('codeImage', 'nixie-code', 'codeDigest'),
          releaseImage('computerImage', 'nixie-computer', 'computerDigest'),
          releaseImage('drawImage', 'nixie-render', 'drawDigest'),
          {
            file,
            pattern: String.raw`^ +modelGuestImage: oven/bun:(?<modelTag>\w[\w.-]{0,127})@(?<modelDigest>sha256:[0-9a-f]{64})$`,
            parts: {
              modelTag: { kind: 'image-tag', image: 'oven/bun' },
              modelDigest: { kind: 'digest', image: 'oven/bun' },
            },
          },
          ...packages.lines,
        ],
      },
    ],
  };
}

function releaseImage(field: string, image: string, digest: string): PinLine {
  return {
    file,
    pattern: String.raw`^ +${field}: ghcr\.io/zgeoff/${image}:(?<version>\d+\.\d+\.\d+)@(?<${digest}>sha256:[0-9a-f]{64})$`,
    parts: { version: { kind: 'version' }, [digest]: { kind: 'digest', image } },
  };
}
