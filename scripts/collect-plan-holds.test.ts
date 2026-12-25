import { expect, test } from 'bun:test';
import { collectPlanHolds } from './collect-plan-holds.ts';

test('it finds nothing to hold in a plan of creates, updates, refreshes and reads', () => {
  expect(
    collectPlanHolds({
      steps: [
        {
          op: 'same',
          urn: 'urn:pulumi:prod::geoff-cloud::pulumi:pulumi:Stack::geoff-cloud-prod',
        },
        {
          op: 'refresh',
          urn: 'urn:pulumi:prod::geoff-cloud::onidel:index:Vm::geoffcloud',
        },
        {
          op: 'update',
          urn: 'urn:pulumi:prod::geoff-cloud::kubernetes:apps/v1:StatefulSet::nixie',
          diffReasons: ['spec'],
        },
        {
          op: 'create',
          urn: 'urn:pulumi:prod::geoff-cloud::kubernetes:core/v1:ConfigMap::nixie-config',
        },
        {
          op: 'read',
          urn: 'urn:pulumi:prod::geoff-cloud::cloudflare:index/getZone:getZone::zone',
        },
      ],
      changeSummary: { same: 40, update: 1, create: 1 },
    }),
  ).toStrictEqual({ kind: 'holds', holds: [] });
});

test.each([
  ['a delete of the VM', 'delete', 'urn:pulumi:prod::geoff-cloud::onidel:index:Vm::geoffcloud'],
  [
    'a replace of the cloud firewall',
    'replace',
    'urn:pulumi:prod::geoff-cloud::onidel:index:FirewallGroup::geoffcloud',
  ],
  [
    'an update of a firewall rule',
    'update',
    'urn:pulumi:prod::geoff-cloud::onidel:index:FirewallRule::ssh',
  ],
  [
    'an update of a DNS record',
    'update',
    'urn:pulumi:prod::geoff-cloud::cloudflare:index/dnsRecord:DnsRecord::atc',
  ],
  [
    "a create of a tunnel's routes",
    'create',
    'urn:pulumi:prod::geoff-cloud::cloudflare:index/zeroTrustTunnelCloudflaredConfig:ZeroTrustTunnelCloudflaredConfig::edge',
  ],
  [
    'an update of an Access policy',
    'update',
    'urn:pulumi:prod::geoff-cloud::cloudflare:index/zeroTrustAccessPolicy:ZeroTrustAccessPolicy::gateway',
  ],
  [
    'a replace of an Access application',
    'replace',
    'urn:pulumi:prod::geoff-cloud::cloudflare:index/zeroTrustAccessApplication:ZeroTrustAccessApplication::gateway',
  ],
  [
    'a delete of an Access identity provider',
    'delete',
    'urn:pulumi:prod::geoff-cloud::cloudflare:index/zeroTrustAccessIdentityProvider:ZeroTrustAccessIdentityProvider::github',
  ],
  [
    'a replace of a ConfigMap with a fixed name',
    'replace',
    'urn:pulumi:prod::geoff-cloud::kubernetes:core/v1:ConfigMap::nixie-backup-config',
  ],
  [
    'an op it does not know',
    'adopt',
    'urn:pulumi:prod::geoff-cloud::kubernetes:core/v1:Secret::nixie-secrets',
  ],
])('it finds nothing to hold in %s', (_label: string, op: string, urn: string) => {
  expect(
    collectPlanHolds({
      steps: [
        {
          op: 'same',
          urn: 'urn:pulumi:prod::geoff-cloud::pulumi:pulumi:Stack::geoff-cloud-prod',
        },
        { op, urn },
      ],
    }),
  ).toStrictEqual({ kind: 'holds', holds: [] });
});

test.each([['create'], ['update'], ['replace'], ['delete'], ['import']])(
  'it holds a %s of the tailnet policy',
  (op: string) => {
    expect(
      collectPlanHolds({
        steps: [
          {
            op: 'same',
            urn: 'urn:pulumi:prod::geoff-cloud::pulumi:pulumi:Stack::geoff-cloud-prod',
          },
          {
            op,
            urn: 'urn:pulumi:prod::geoff-cloud::tailscale:index/acl:Acl::tailnet',
          },
        ],
      }),
    ).toStrictEqual({
      kind: 'holds',
      holds: [
        `${op} of the tailnet policy urn:pulumi:prod::geoff-cloud::tailscale:index/acl:Acl::tailnet`,
      ],
    });
  },
);

test.each([['same'], ['read'], ['refresh']])(
  'it finds nothing to hold in a %s of the tailnet policy',
  (op: string) => {
    expect(
      collectPlanHolds({
        steps: [
          {
            op,
            urn: 'urn:pulumi:prod::geoff-cloud::tailscale:index/acl:Acl::tailnet',
          },
        ],
      }),
    ).toStrictEqual({ kind: 'holds', holds: [] });
  },
);

test.each([
  ['delete'],
  ['replace'],
  ['create-replacement'],
  ['delete-replaced'],
  ['discard'],
  ['adopt'],
])('it holds a %s of the Kubernetes provider and of a namespace', (op: string) => {
  expect(
    collectPlanHolds({
      steps: [
        { op, urn: 'urn:pulumi:prod::geoff-cloud::pulumi:providers:kubernetes::geoffcloud' },
        {
          op,
          urn: 'urn:pulumi:prod::geoff-cloud::cloud:index:Files$kubernetes:core/v1:Namespace::files',
        },
      ],
    }),
  ).toStrictEqual({
    kind: 'holds',
    holds: [
      `${op} of the Kubernetes provider urn:pulumi:prod::geoff-cloud::pulumi:providers:kubernetes::geoffcloud`,
      `${op} of the namespace urn:pulumi:prod::geoff-cloud::cloud:index:Files$kubernetes:core/v1:Namespace::files`,
    ],
  });
});

test.each([['same'], ['read'], ['refresh'], ['create'], ['update'], ['import']])(
  'it finds nothing to hold in a %s of the Kubernetes provider and of a namespace',
  (op: string) => {
    expect(
      collectPlanHolds({
        steps: [
          { op, urn: 'urn:pulumi:prod::geoff-cloud::pulumi:providers:kubernetes::geoffcloud' },
          { op, urn: 'urn:pulumi:prod::geoff-cloud::kubernetes:core/v1:Namespace::files' },
        ],
      }),
    ).toStrictEqual({ kind: 'holds', holds: [] });
  },
);

test('it holds the tailnet policy under a parent component with :: in the resource name', () => {
  expect(
    collectPlanHolds({
      steps: [
        {
          op: 'update',
          urn: 'urn:pulumi:prod::geoff-cloud::cloud:index:Tailnet$tailscale:index/acl:Acl::::tailnet',
        },
      ],
    }),
  ).toStrictEqual({
    kind: 'holds',
    holds: [
      'update of the tailnet policy urn:pulumi:prod::geoff-cloud::cloud:index:Tailnet$tailscale:index/acl:Acl::::tailnet',
    ],
  });
});

test.each([
  ['no steps array', { changeSummary: { same: 1 } }, 'the plan lists no steps'],
  ['a digest that is no object', 'Previewing update (prod)', 'the plan lists no steps'],
  [
    'a step without an op',
    {
      steps: [{ urn: 'urn:pulumi:prod::geoff-cloud::onidel:index:Vm::geoffcloud' }],
    },
    'the plan holds a step without an op or a URN',
  ],
  [
    'a step without a URN',
    { steps: [{ op: 'update' }] },
    'the plan holds a step without an op or a URN',
  ],
  [
    'a blank op on the tailnet policy',
    { steps: [{ op: '', urn: 'urn:pulumi:prod::geoff-cloud::tailscale:index/acl:Acl::tailnet' }] },
    'the plan holds a step without an op or a URN',
  ],
  [
    'a blank URN',
    { steps: [{ op: 'update', urn: '' }] },
    'the plan holds a step without an op or a URN',
  ],
  [
    'a URN without a type',
    { steps: [{ op: 'update', urn: 'tailnet' }] },
    'the plan holds a step without an op or a URN',
  ],
  [
    'a URN that is not a Pulumi URN',
    { steps: [{ op: 'update', urn: 'garbage::garbage::garbage' }] },
    'the plan holds a step without an op or a URN',
  ],
  [
    'a URN without a name',
    { steps: [{ op: 'update', urn: 'urn:pulumi:prod::geoff-cloud::tailscale:index/acl:Acl' }] },
    'the plan holds a step without an op or a URN',
  ],
  [
    'a URN with an empty name',
    { steps: [{ op: 'update', urn: 'urn:pulumi:stage::catalog::demo:example:Item::' }] },
    'the plan holds a step without an op or a URN',
  ],
  [
    'a URN with an empty stack',
    { steps: [{ op: 'update', urn: 'urn:pulumi:::catalog::demo:example:Item::shelf' }] },
    'the plan holds a step without an op or a URN',
  ],
  [
    'a URN with an empty project',
    { steps: [{ op: 'update', urn: 'urn:pulumi:stage::::demo:example:Item::shelf' }] },
    'the plan holds a step without an op or a URN',
  ],
])('it reports a malformed plan with %s', (_label: string, digest: unknown, reason: string) => {
  expect(collectPlanHolds(digest)).toStrictEqual({
    kind: 'malformed',
    reason,
  });
});
