// This file imports nothing outside Bun, because the release workflows run it without node_modules.
import { cloudImagesRecord } from './cloud-images-record.ts';
import { impRecord } from './imp-record.ts';
import { pepysRecord } from './pepys-record.ts';

// an image whose tag a checked-in file names, such as the atc gateway's
export interface TaggedImage {
  readonly image: string;
  readonly file: string;

  // matches the one line of the file that names the image's tag in its tag group
  readonly pattern: string;
}

// an image that the push run built and stored under its own commit, so the run names its tag
export interface BuiltImage {
  readonly image: string;

  // the environment variable that holds the stored reference, `<repository>:<tag>@sha256:<digest>`
  readonly reference: string;

  // the paths the image builds from, as git pathspecs: a push that changes none of them since the
  // commit the pin names opens no pull request
  readonly inputs: readonly string[];
}

export type PublishedImage = TaggedImage | BuiltImage;

type ReleaseSource =
  | { readonly kind: 'sha256sums' }

  // for releases that ship no SHA256SUMS: GitHub lists each asset's sha256 as its `digest`
  | { readonly kind: 'asset-digests' }

  // the images' digests from GHCR, and the tag's commit; `assetDigests` also reads each pinned
  // asset's sha256 from the release's `digest` field, for a release that pins both
  | {
      readonly kind: 'image-digests';
      readonly images: readonly string[];
      readonly assetDigests?: boolean;
    }
  | { readonly kind: 'release-notes' }
  | { readonly kind: 'npm-tarball'; readonly packageName: string }

  // a package that a bun.lock installs, which pins its version and each package's sha512
  | { readonly kind: 'npm-package'; readonly packageName: string }

  // the workflow that publishes the images opens their pull request; the first tagged image's tag
  // is the bump's version, and built images have none
  | { readonly kind: 'published-images'; readonly images: readonly PublishedImage[] };

export interface PinAssetLine {
  readonly file: string;
  readonly pattern: string;
}

export type PinPart =
  | { readonly kind: 'version' }

  // a tag or a commit moves with the version and is never read
  | { readonly kind: 'tag' }
  | { readonly kind: 'commit'; readonly length: number }

  // a sum, a digest or a tarball sum is the release's own value, which a pin at its version must
  // hold; a string asset's `{version}` stands for the release's version
  | { readonly kind: 'sum'; readonly asset: string | PinAssetLine }
  | { readonly kind: 'digest'; readonly image: string }
  | { readonly kind: 'tarball-sum' }

  // moves with that image's digest
  | { readonly kind: 'image-tag'; readonly image: string };

export interface PinLine {
  readonly file: string;

  // a regular expression's source, matched with the u flag, that exactly one line of the file must
  // match; each named group is the part of that name
  readonly pattern: string;
  readonly parts: Readonly<Record<string, PinPart>>;
}

// runs after the pin's lines are written: a flake lock must lock the input at the pinned commit,
// a bun lock, written in its own folder, must lock each package at the pinned version, and the
// restore Jobs must name the pinned backup image, which CI's check:restore-job compares
export type PinLock =
  | {
      readonly kind: 'nix-flake-lock';
      readonly flake: string;
      readonly input: string;
      readonly lockFile: string;
    }
  | {
      readonly kind: 'bun-lock';
      readonly packageNames: readonly string[];
      readonly lockFile: string;
    }
  | { readonly kind: 'restore-jobs'; readonly lockFiles: readonly string[] };

export interface Pin {
  readonly id: string;

  // the pin's row in the bump pull request's table, as Markdown
  readonly title: string;
  readonly lines: readonly PinLine[];
  readonly lock?: PinLock;

  // lines that name different versions are a fault to repair: the pin reports its oldest version,
  // so the release check sees it as behind, and a bump writes every line; without this, a pin
  // whose lines disagree is an error
  readonly repairsMismatch?: true;
}

export interface ReleaseRecord {
  readonly freezeReason?: string;
  readonly name: string;
  readonly repo: string;

  // a release's tag is <tagPrefix>X.Y.Z
  readonly tagPrefix: string;
  readonly source: ReleaseSource;

  // in the order the bump line lists their versions
  readonly pins: readonly Pin[];

  // the bump pull request's "After the merge:" text, as Markdown
  readonly rollout: string;

  // how many of the repository's newest releases the check lists to find this record's newest one,
  // when other packages' releases share the repository; 30 when unset
  readonly releaseLimit?: number;

  // lets a minor bump of a 0.x release merge on its own, as it does from 1.0 on. Unset, a 0.x
  // minor bump waits for review, because most 0.x minors break.
  readonly mergeZeroMinors?: boolean;

  // lets a major bump merge on its own. Unset, it waits for review.
  readonly mergeMajors?: boolean;

  // takes every release, prereleases included, and lets each bump merge on its own, majors too: the
  // checks after the host switch and its rollback catch a release that breaks the host
  readonly mergeEveryRelease?: true;
}

const version = { kind: 'version' } as const;

export const releaseRegistry: readonly ReleaseRecord[] = [
  {
    name: 'atc',
    repo: 'zgeoff/atc',
    tagPrefix: '@zgeoff/atc@',
    source: { kind: 'sha256sums' },
    pins: [
      {
        id: 'atc-agent',
        title: 'the agent image (`images/agent/Dockerfile`)',
        lines: [
          {
            file: 'images/agent/Dockerfile',
            pattern: String.raw`^ARG ATC_VERSION=(?<version>\d+\.\d+\.\d+(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][\dA-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][\dA-Za-z-]*))*)?)$`,
            parts: { version },
          },
          {
            file: 'images/agent/Dockerfile',
            pattern: String.raw`^ARG ATC_SHA256=(?<sum>[0-9a-f]{64})$`,
            parts: { sum: { kind: 'sum', asset: 'atc-linux-x64' } },
          },
        ],
      },
      {
        id: 'atc-daemon',
        title: "the host's atc daemon (`nixos/packages/atc.nix`)",
        lines: [
          {
            file: 'nixos/packages/atc.nix',
            pattern: String.raw`^ {2}version = "(?<version>\d+\.\d+\.\d+(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][\dA-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][\dA-Za-z-]*))*)?)";$`,
            parts: { version },
          },
          {
            file: 'nixos/packages/atc.nix',
            pattern: String.raw`^ {2}sha256 = "(?<sum>[0-9a-f]{64})";$`,
            parts: { sum: { kind: 'sum', asset: 'atc-linux-x64' } },
          },
        ],
      },
      {
        id: 'atc-gateway',
        title: 'the atc-gateway images (`images/atc-gateway/versions.env`)',
        lines: [
          {
            file: 'images/atc-gateway/versions.env',
            pattern: String.raw`^ATC_RELEASE=@zgeoff\/atc@(?<version>\d+\.\d+\.\d+(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][\dA-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][\dA-Za-z-]*))*)?)$`,
            parts: { version },
          },
          {
            file: 'images/atc-gateway/versions.env',
            pattern: String.raw`^ATC_ASSET_SHA256=(?<sum>[0-9a-f]{64})$`,
            parts: {
              sum: {
                kind: 'sum',
                asset: {
                  file: 'images/atc-gateway/versions.env',
                  pattern: String.raw`^ATC_ASSET=(?<asset>.+)$`,
                },
              },
            },
          },

          // a published gateway tag is never replaced, so the tag moves with the release
          {
            file: 'images/atc-gateway/versions.env',
            pattern: String.raw`^GATEWAY_IMAGE_TAG=(?<tag>.*)$`,
            parts: { tag: { kind: 'tag' } },
          },
        ],
      },
    ],
    rollout:
      'Rebuild the agent image (`docs/runbooks/agent-image.md`). The `Main` workflow publishes the gateway images and opens the pull request that pins their digests, which the `release` job of the `Main` workflow applies once it merges (`docs/runbooks/prod-apply.md`). Then switch the host (`docs/runbooks/host-switches.md`). Nothing checks that the deployed gateway runs the same atc major as the daemon pin.',
  },
  {
    name: 'atc-gateway-images',
    repo: 'zgeoff/atc',
    tagPrefix: '@zgeoff/atc@',
    source: {
      kind: 'published-images',
      images: [
        {
          image: 'atc-gateway',
          file: 'images/atc-gateway/versions.env',
          pattern: String.raw`^GATEWAY_IMAGE_TAG=(?<tag>\d+\.\d+\.\d+(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][\dA-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][\dA-Za-z-]*))*)?)$`,
        },
        {
          image: 'atc-gateway-backup',
          file: 'images/atc-gateway/versions.env',
          pattern: String.raw`^BACKUP_IMAGE_TAG=(?<tag>[\w.-]+)$`,
        },
      ],
    },
    pins: [
      {
        id: 'atc-gateway-image',
        title: 'the atc-gateway image (`infra/Pulumi.prod.yaml`)',
        lines: [
          {
            file: 'infra/Pulumi.prod.yaml',
            pattern: String.raw`^ +image: ghcr\.io\/zgeoff\/atc-gateway:(?<version>\d+\.\d+\.\d+(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][\dA-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][\dA-Za-z-]*))*)?)@(?<digest>sha256:[0-9a-f]{64})$`,
            parts: { version, digest: { kind: 'digest', image: 'atc-gateway' } },
          },
        ],
      },

      // the backup image's tag has its own revision, so the pin has no release version
      {
        id: 'atc-gateway-backup-image',
        title: 'the atc-gateway backup image (`infra/Pulumi.prod.yaml`)',
        lines: [
          {
            file: 'infra/Pulumi.prod.yaml',
            pattern: String.raw`^ +backupImage: ghcr\.io\/zgeoff\/atc-gateway-backup:(?<tag>[\w.-]+)@(?<digest>sha256:[0-9a-f]{64})$`,
            parts: {
              tag: { kind: 'image-tag', image: 'atc-gateway-backup' },
              digest: { kind: 'digest', image: 'atc-gateway-backup' },
            },
          },
        ],
        lock: {
          kind: 'restore-jobs',
          lockFiles: [
            'deploy/boxxy/restore-job.yaml',
            'deploy/files/restore-job.yaml',
            'images/atc-gateway/restore-job.yaml',
          ],
        },
      },
    ],
    rollout:
      'The `release` job of the `Main` workflow applies the stack config once its tests pass on main, unless its guard holds the plan (`docs/runbooks/prod-apply.md`). For an atc major release, switch the host after the gateway runs it (`docs/runbooks/host-switches.md`).',
  },
  impRecord,
  {
    name: 'nixie',
    freezeReason: 'Keep nixie v1 pinned for rollback during the v2 transition.',
    repo: 'zgeoff/nixie',
    tagPrefix: 'v',
    source: { kind: 'release-notes' },
    pins: [
      {
        id: 'nixie',
        title: 'nixie (`infra/Pulumi.prod.yaml`)',
        lines: [
          {
            file: 'infra/Pulumi.prod.yaml',
            pattern: String.raw`^ +image: ghcr\.io\/zgeoff\/nixie:(?<version>\d+\.\d+\.\d+)@(?<digest>sha256:[0-9a-f]{64})$`,
            parts: { version, digest: { kind: 'digest', image: 'nixie' } },
          },
        ],
      },
      {
        id: 'nixie-web',
        title: 'nixie-web (`infra/Pulumi.prod.yaml`)',
        lines: [
          {
            file: 'infra/Pulumi.prod.yaml',
            pattern: String.raw`^ +webImage: ghcr\.io\/zgeoff\/nixie-web:(?<version>\d+\.\d+\.\d+)@(?<digest>sha256:[0-9a-f]{64})$`,
            parts: { version, digest: { kind: 'digest', image: 'nixie-web' } },
          },
        ],
      },
      {
        id: 'nixie-backup',
        title: 'the nixie-backup image (`infra/Pulumi.prod.yaml`)',
        lines: [
          {
            file: 'infra/Pulumi.prod.yaml',
            pattern: String.raw`^ +backupImage: ghcr\.io\/zgeoff\/nixie-backup:(?<version>\d+\.\d+\.\d+)@(?<digest>sha256:[0-9a-f]{64})$`,
            parts: { version, digest: { kind: 'digest', image: 'nixie-backup' } },
          },
        ],
        lock: { kind: 'restore-jobs', lockFiles: ['deploy/nixie/restore-job.yaml'] },
      },
      {
        id: 'nixie-contract',
        title: 'the nixie contract and Pulumi kit packages (`package.json`, `infra/package.json`)',
        lines: [
          {
            file: 'package.json',
            pattern: String.raw`^ {4}"@heynixie\/contract": "(?<version>\d+\.\d+\.\d+)",?$`,
            parts: { version },
          },
          {
            file: 'infra/package.json',
            pattern: String.raw`^ {4}"@heynixie\/pulumi-k8s": "(?<version>\d+\.\d+\.\d+)",?$`,
            parts: { version },
          },
        ],
        lock: {
          kind: 'bun-lock',
          packageNames: ['@heynixie/contract', '@heynixie/pulumi-k8s'],
          lockFile: 'bun.lock',
        },
      },
    ],
    rollout:
      'The `release` job of the `Main` workflow applies the stack config once its tests pass on main, unless its guard holds the plan (`docs/runbooks/prod-apply.md`). Check the deploy (`docs/runbooks/nixie.md`).',
  },
  pepysRecord,
  {
    name: 'stickybeak',
    repo: 'zgeoff/stickybeak',
    tagPrefix: 'v',
    source: { kind: 'image-digests', images: ['stickybeak', 'stickybeak-machine'] },

    // a bad release breaks only previews, so no bump waits for review
    mergeZeroMinors: true,
    mergeMajors: true,
    pins: [
      // one pin, so the server and the image its previews boot from stay on one release; each
      // digest has a group of its own, because a pin's lines must agree on a group they share
      {
        id: 'stickybeak',
        title: 'stickybeak and its machine image (`infra/Pulumi.prod.yaml`)',
        lines: [
          {
            file: 'infra/Pulumi.prod.yaml',
            pattern: String.raw`^ +image: ghcr\.io\/zgeoff\/stickybeak:(?<version>\d+\.\d+\.\d+)@(?<digest>sha256:[0-9a-f]{64})$`,
            parts: { version, digest: { kind: 'digest', image: 'stickybeak' } },
          },
          {
            file: 'infra/Pulumi.prod.yaml',
            pattern: String.raw`^ +machineImage: ghcr\.io\/zgeoff\/stickybeak-machine:(?<version>\d+\.\d+\.\d+)@(?<machineDigest>sha256:[0-9a-f]{64})$`,
            parts: { version, machineDigest: { kind: 'digest', image: 'stickybeak-machine' } },
          },
        ],
      },

      // stickybeak releases its CLI to npm at the server's version
      {
        id: 'stickybeak-cli',
        title: "stickybeak's CLI in the agent image (`images/agent/stickybeak/`)",
        lines: [
          {
            file: 'images/agent/Dockerfile',
            pattern: String.raw`^ARG STICKYBEAK_CLI_VERSION=(?<version>\d+\.\d+\.\d+)$`,
            parts: { version },
          },
          {
            file: 'images/agent/stickybeak/package.json',
            pattern: String.raw`^ {4}"@stickybeak\/cli": "(?<version>\d+\.\d+\.\d+)",?$`,
            parts: { version },
          },
        ],
        lock: {
          kind: 'bun-lock',
          packageNames: ['@stickybeak/cli'],
          lockFile: 'images/agent/stickybeak/bun.lock',
        },
      },
    ],
    rollout:
      'The `release` job of the `Main` workflow applies the stack config once its tests pass on main, unless its guard holds the plan (`docs/runbooks/prod-apply.md`). impd imports the machine image, then the server restarts. Check the deploy (`docs/runbooks/stickybeak.md`). Sessions run the new CLI once they start on a rebuilt agent image (`docs/runbooks/agent-image.md`).',
  },
  {
    name: 'boxxy-cli',
    repo: 'zgeoff/boxxy',
    tagPrefix: '@boxxy/cli@',
    source: { kind: 'npm-package', packageName: '@boxxy/cli' },

    // boxxy releases about 15 packages a round, so the newest 30 releases can hold no CLI release;
    // gh pages through these 300, newest first
    releaseLimit: 300,
    pins: [
      // the image check reads the version from the ARG, and the build fails when the two differ
      {
        id: 'boxxy-cli',
        title: "boxxy's CLI in the agent image (`images/agent/boxxy/`)",
        lines: [
          {
            file: 'images/agent/Dockerfile',
            pattern: String.raw`^ARG BOXXY_CLI_VERSION=(?<version>\d+\.\d+\.\d+)$`,
            parts: { version },
          },
          {
            file: 'images/agent/boxxy/package.json',
            pattern: String.raw`^ {4}"@boxxy\/cli": "(?<version>\d+\.\d+\.\d+)",?$`,
            parts: { version },
          },
        ],
        lock: {
          kind: 'bun-lock',
          packageNames: ['@boxxy/cli'],
          lockFile: 'images/agent/boxxy/bun.lock',
        },
      },
    ],
    rollout:
      'Rebuild the agent image (`docs/runbooks/agent-image.md`). Sessions run the new boxxy CLI once they start on the new image.',
  },
  {
    name: 'auto-mode',
    repo: 'zgeoff/auto-mode',
    tagPrefix: 'auto-mode-v',
    source: { kind: 'npm-tarball', packageName: 'auto-mode' },
    pins: [
      {
        id: 'auto-mode',
        title: 'the agent image (`images/agent/Dockerfile`)',
        lines: [
          {
            file: 'images/agent/Dockerfile',
            pattern: String.raw`^ARG AUTO_MODE_VERSION=(?<version>\d+\.\d+\.\d+)$`,
            parts: { version },
          },
          {
            file: 'images/agent/Dockerfile',
            pattern: String.raw`^ARG AUTO_MODE_SHA256=(?<sum>[0-9a-f]{64})$`,
            parts: { sum: { kind: 'tarball-sum' } },
          },
        ],
      },
    ],
    rollout:
      'Rebuild the agent image (`docs/runbooks/agent-image.md`). Gateway sessions load the new mod from `/opt/auto-mode/mods/auto-mode` once they start on the new image.',
  },
  {
    name: 'noslop',
    repo: 'zgeoff/noslop',
    tagPrefix: '@noslop/cli@',
    source: { kind: 'npm-package', packageName: '@noslop/cli' },
    pins: [
      // the image check reads the version from the ARG, and the build fails when the two differ
      {
        id: 'noslop',
        title: 'noslop in the agent image (`images/agent/noslop/`)',
        lines: [
          {
            file: 'images/agent/Dockerfile',
            pattern: String.raw`^ARG NOSLOP_VERSION=(?<version>\d+\.\d+\.\d+)$`,
            parts: { version },
          },
          {
            file: 'images/agent/noslop/package.json',
            pattern: String.raw`^ {4}"@noslop\/cli": "(?<version>\d+\.\d+\.\d+)",?$`,
            parts: { version },
          },
        ],
        lock: {
          kind: 'bun-lock',
          packageNames: ['@noslop/cli'],
          lockFile: 'images/agent/noslop/bun.lock',
        },
      },
    ],
    rollout:
      'Rebuild the agent image (`docs/runbooks/agent-image.md`). Sessions run the new noslop once they start on the new image.',
  },
  {
    name: 'codex',
    repo: 'openai/codex',
    tagPrefix: 'rust-v',
    source: { kind: 'asset-digests' },
    mergeZeroMinors: true,
    pins: [
      {
        id: 'codex',
        title: 'Codex in the agent image (`images/agent/Dockerfile`)',
        lines: [
          {
            file: 'images/agent/Dockerfile',
            pattern: String.raw`^ARG CODEX_VERSION=(?<version>\d+\.\d+\.\d+)$`,
            parts: { version },
          },
          {
            file: 'images/agent/Dockerfile',
            pattern: String.raw`^ARG CODEX_SHA256=(?<sum>[0-9a-f]{64})$`,
            parts: {
              sum: { kind: 'sum', asset: 'codex-package-x86_64-unknown-linux-musl.tar.gz' },
            },
          },
        ],
      },
    ],
    rollout:
      "Rebuild the agent image (`docs/runbooks/agent-image.md`). New sessions run the new Codex once the host's build moves the `agent` alias.",
  },
  cloudImagesRecord,
];
