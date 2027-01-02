import { expect, test } from 'bun:test';
import { buildStubTailnetFilter } from '../src/test-utils/build-stub-tailnet-filter.ts';
import { tailnetPolicy } from './tailnet-policy.ts';

// Acl replaces the whole tailnet file, so the whole policy is the contract: a lost
// grant, SSH rule or tag owner fails here before it reaches the tailnet
test('it holds every host, tag owner, grant and SSH rule the tailnet relies on', () => {
  expect(tailnetPolicy).toStrictEqual({
    hosts: {
      'home-pc': '100.67.122.120',
      'imp-geoffcloud': '100.75.9.119',
      geoffcloud: '100.69.47.33',
      'geoffcloud-home': '100.77.108.100',
    },
    tagOwners: {
      'tag:cloud': ['autogroup:admin', 'tag:cloud'],
      'tag:imp': ['autogroup:admin', 'tag:imp'],
      'tag:cloud-deploy': ['autogroup:admin', 'tag:cloud-deploy'],
      'tag:cloud-home': ['autogroup:admin', 'tag:cloud-home'],
      'tag:cloud-host-switch': ['autogroup:admin', 'tag:cloud-host-switch'],
      'tag:boxxy-deploy': ['autogroup:admin', 'tag:boxxy-deploy'],
    },
    grants: [
      {
        src: ['autogroup:member'],
        dst: ['*'],
        ip: ['tcp:1-6442', 'tcp:6444-65535', 'udp:*', 'icmp:*', '58:*'],
      },
      { src: ['tag:imp'], dst: ['tag:imp'], ip: ['tcp:7070'] },
      { src: ['tag:cloud'], dst: ['home-pc'], ip: ['tcp:8415'] },
      { src: ['tag:cloud'], dst: ['imp-geoffcloud'], ip: ['tcp:443'] },
      { src: ['autogroup:member'], dst: ['geoffcloud'], ip: ['tcp:443'] },
      { src: ['tag:cloud'], dst: ['imp-geoffcloud'], ip: ['tcp:443'] },
      { src: ['tag:cloud-deploy'], dst: ['geoffcloud'], ip: ['tcp:6443'] },
      {
        src: ['autogroup:member'],
        dst: ['autogroup:member', 'tag:imp', 'tag:cloud-deploy', 'tag:cloud-home'],
        ip: ['tcp:6443'],
      },
      { src: ['home-pc'], dst: ['geoffcloud'], ip: ['tcp:6443'] },
      { src: ['tag:cloud-deploy'], dst: ['geoffcloud'], ip: ['tcp:30300'] },
      { src: ['tag:cloud-deploy'], dst: ['imp-geoffcloud'], ip: ['tcp:443'] },
      { src: ['tag:boxxy-deploy'], dst: ['geoffcloud'], ip: ['tcp:30090'] },
      { src: ['tag:cloud-host-switch'], dst: ['tag:cloud'], ip: ['tcp:22'] },
      { src: ['tag:cloud-host-switch'], dst: ['tag:cloud-home'], ip: ['tcp:22'] },
      { src: ['tag:cloud'], dst: ['geoffcloud-home'], ip: ['tcp:2222'] },
      { src: ['tag:cloud'], dst: ['geoffcloud-home'], ip: ['tcp:8415'] },
      { src: ['tag:cloud-home'], dst: ['geoffcloud'], ip: ['tcp:18085'] },
      { src: ['tag:cloud-home'], dst: ['geoffcloud'], ip: ['tcp:18086'] },
      { src: ['tag:cloud-home'], dst: ['geoffcloud'], ip: ['tcp:18088'] },
      { src: ['tag:cloud-home'], dst: ['geoffcloud'], ip: ['tcp:18091'] },
      { src: ['tag:cloud-deploy'], dst: ['geoffcloud-home'], ip: ['tcp:7071'] },
      { src: ['tag:cloud'], dst: ['geoffcloud-home'], ip: ['tcp:7071'] },
      { src: ['geoffcloud'], dst: ['geoffcloud-home'], ip: ['tcp:9100'] },
      { src: ['geoffcloud-home'], dst: ['geoffcloud'], ip: ['tcp:18092'] },
    ],
    ssh: [
      {
        action: 'check',
        src: ['autogroup:member'],
        dst: ['autogroup:self'],
        users: ['autogroup:nonroot', 'root'],
      },
      {
        action: 'accept',
        src: ['autogroup:admin'],
        dst: ['tag:cloud', 'tag:cloud-home'],
        users: ['autogroup:nonroot', 'root'],
      },
      {
        action: 'accept',
        src: ['tag:cloud-host-switch'],
        dst: ['tag:cloud', 'tag:cloud-home'],
        users: ['root'],
      },
    ],
  });
});

// Funnel publishes a device's port to the internet, and the policy grants it only through a node
// attribute, so a policy with no node attributes lets no device use Funnel
test('it grants no device a node attribute, so no device can use Funnel', () => {
  expect(tailnetPolicy).not.toContainKey('nodeAttrs');
});

// the prod apply job's runner holds full-account cloud credentials, so its node reaches the k3s
// API and Grafana on OVH and impd on both servers. No SSH rule names it.
test('it lets tag:cloud-deploy reach only the k3s API, Grafana and impd', () => {
  const fromDeploy = tailnetPolicy.grants.filter((grant) => grant.src.includes('tag:cloud-deploy'));
  const sshToDeploy = tailnetPolicy.ssh.filter((rule) => rule.dst.includes('tag:cloud-deploy'));

  expect(fromDeploy).toStrictEqual([
    { src: ['tag:cloud-deploy'], dst: ['geoffcloud'], ip: ['tcp:6443'] },
    { src: ['tag:cloud-deploy'], dst: ['geoffcloud'], ip: ['tcp:30300'] },
    { src: ['tag:cloud-deploy'], dst: ['imp-geoffcloud'], ip: ['tcp:443'] },
    { src: ['tag:cloud-deploy'], dst: ['geoffcloud-home'], ip: ['tcp:7071'] },
  ]);

  expect(sshToDeploy).toStrictEqual([]);
});

// the switch-host job's runner builds and activates the host's system, so only its tag may ssh to the
// host, as root, and its grants reach nothing else
test('it lets only tag:cloud-host-switch ssh to the host, as root, and grants it only that port', () => {
  const fromSwitch = tailnetPolicy.grants.filter((grant) =>
    grant.src.includes('tag:cloud-host-switch'),
  );

  const sshFromTags = tailnetPolicy.ssh.filter((rule) =>
    rule.src.some((source) => source.startsWith('tag:')),
  );

  expect({ fromSwitch, sshFromTags }).toStrictEqual({
    fromSwitch: [
      { src: ['tag:cloud-host-switch'], dst: ['tag:cloud'], ip: ['tcp:22'] },
      { src: ['tag:cloud-host-switch'], dst: ['tag:cloud-home'], ip: ['tcp:22'] },
    ],
    sshFromTags: [
      {
        action: 'accept',
        src: ['tag:cloud-host-switch'],
        dst: ['tag:cloud', 'tag:cloud-home'],
        users: ['root'],
      },
    ],
  });
});

test('it lets a tag:cloud-host-switch runner reach sshd on the host', () => {
  const filter = buildStubTailnetFilter(tailnetPolicy);

  expect(
    filter.canConnect(
      { ip: '100.64.0.15', roles: [], tags: ['tag:cloud-host-switch'] },
      { ip: '100.69.47.33', roles: [], tags: ['tag:cloud'] },
      { proto: 'tcp', port: 22 },
    ),
  ).toBe(true);
});

test.each([
  ['the k3s API on geoffcloud', { ip: '100.69.47.33', roles: [], tags: ['tag:cloud'] }, 6443],
  ["nixie's Traefik on geoffcloud", { ip: '100.69.47.33', roles: [], tags: ['tag:cloud'] }, 443],
  ["imp's node", { ip: '100.75.9.119', roles: [], tags: ['tag:imp'] }, 443],
] as const)('it refuses a tag:cloud-host-switch runner %s', (_name, destination, port) => {
  const filter = buildStubTailnetFilter(tailnetPolicy);

  expect(
    filter.canConnect(
      { ip: '100.64.0.15', roles: [], tags: ['tag:cloud-host-switch'] },
      { ip: destination.ip, roles: [...destination.roles], tags: [...destination.tags] },
      { proto: 'tcp', port },
    ),
  ).toBe(false);
});

test('it lets a tag:cloud-host-switch runner reach sshd on the home server', () => {
  const filter = buildStubTailnetFilter(tailnetPolicy);

  expect(
    filter.canConnect(
      { ip: '100.64.0.15', roles: [], tags: ['tag:cloud-host-switch'] },
      { ip: '100.77.108.100', roles: [], tags: ['tag:cloud-home'] },
      { proto: 'tcp', port: 22 },
    ),
  ).toBe(true);
});

test.each([
  ['tcp', 21],
  ['tcp', 23],
  ['tcp', 443],
  ['tcp', 6443],
  ['tcp', 7070],
  ['tcp', 7071],
  ['tcp', 8415],
  ['udp', 22],
] as const)(
  'it refuses a tag:cloud-host-switch runner %s port %d of the home server',
  (proto, port) => {
    const filter = buildStubTailnetFilter(tailnetPolicy);

    expect(
      filter.canConnect(
        { ip: '100.64.0.15', roles: [], tags: ['tag:cloud-host-switch'] },
        { ip: '100.77.108.100', roles: [], tags: ['tag:cloud-home'] },
        { proto, port },
      ),
    ).toBe(false);
  },
);

test.each(['tag:cloud', 'tag:cloud-deploy', 'tag:boxxy-deploy', 'tag:imp', 'tag:cloud-home'])(
  'it refuses a %s node the home server over ssh',
  (tag) => {
    const filter = buildStubTailnetFilter(tailnetPolicy);

    expect(
      filter.canConnect(
        { ip: '100.64.0.12', roles: [], tags: [tag] },
        { ip: '100.77.108.100', roles: [], tags: ['tag:cloud-home'] },
        { proto: 'tcp', port: 22 },
      ),
    ).toBe(false);
  },
);

test('it lets no SSH rule name a tag:imp node', () => {
  const rules = tailnetPolicy.ssh.filter(
    (rule) => rule.dst.includes('tag:imp') || rule.src.includes('tag:imp'),
  );

  expect(rules).toStrictEqual([]);
});

test("it lets a tag:cloud-home node reach only geoffcloud's relays for telemetry, 1Password, stickybeak and Grafana", () => {
  const fromHome = tailnetPolicy.grants.filter((grant) => grant.src.includes('tag:cloud-home'));

  expect(fromHome).toStrictEqual([
    { src: ['tag:cloud-home'], dst: ['geoffcloud'], ip: ['tcp:18085'] },
    { src: ['tag:cloud-home'], dst: ['geoffcloud'], ip: ['tcp:18086'] },
    { src: ['tag:cloud-home'], dst: ['geoffcloud'], ip: ['tcp:18088'] },
    { src: ['tag:cloud-home'], dst: ['geoffcloud'], ip: ['tcp:18091'] },
  ]);
});

test('it refuses a tag:cloud-deploy runner the host over ssh', () => {
  const filter = buildStubTailnetFilter(tailnetPolicy);

  expect(
    filter.canConnect(
      { ip: '100.64.0.13', roles: [], tags: ['tag:cloud-deploy'] },
      { ip: '100.69.47.33', roles: [], tags: ['tag:cloud'] },
      { proto: 'tcp', port: 22 },
    ),
  ).toBe(false);
});

// hq's deploy job puts each version on the boxxy server through the server's own NodePort; its
// runner gets nothing else, and no SSH rule names it
test("it lets tag:boxxy-deploy reach only the boxxy server's NodePort on the host", () => {
  const fromDeploy = tailnetPolicy.grants.filter((grant) => grant.src.includes('tag:boxxy-deploy'));
  const sshToDeploy = tailnetPolicy.ssh.filter((rule) => rule.dst.includes('tag:boxxy-deploy'));

  expect({ fromDeploy, sshToDeploy }).toStrictEqual({
    fromDeploy: [{ src: ['tag:boxxy-deploy'], dst: ['geoffcloud'], ip: ['tcp:30090'] }],
    sshToDeploy: [],
  });
});

test("it lets a tag:boxxy-deploy runner reach the boxxy server's NodePort on the host", () => {
  const filter = buildStubTailnetFilter(tailnetPolicy);

  expect(
    filter.canConnect(
      { ip: '100.64.0.14', roles: [], tags: ['tag:boxxy-deploy'] },
      { ip: '100.69.47.33', roles: [], tags: ['tag:cloud'] },
      { proto: 'tcp', port: 30_090 },
    ),
  ).toBe(true);
});

// nixie's Traefik serves nixie's and pepys's tailnet names on the host's 443 too, and the pepys
// API's /rpc checks no credential
test.each([
  ["nixie's Traefik on geoffcloud", { ip: '100.69.47.33', roles: [], tags: ['tag:cloud'] }, 443],
  ['the k3s API on geoffcloud', { ip: '100.69.47.33', roles: [], tags: ['tag:cloud'] }, 6443],
  ['Grafana on geoffcloud', { ip: '100.69.47.33', roles: [], tags: ['tag:cloud'] }, 30_300],
  ["imp's node", { ip: '100.75.9.119', roles: [], tags: ['tag:imp'] }, 443],
  ['home-pc', { ip: '100.67.122.120', roles: ['admin', 'member'], tags: [] }, 7433],
] as const)('it refuses a tag:boxxy-deploy runner %s', (_name, destination, port) => {
  const filter = buildStubTailnetFilter(tailnetPolicy);

  expect(
    filter.canConnect(
      { ip: '100.64.0.14', roles: [], tags: ['tag:boxxy-deploy'] },
      { ip: destination.ip, roles: [...destination.roles], tags: [...destination.tags] },
      { proto: 'tcp', port },
    ),
  ).toBe(false);
});

// a k3s credential copied off the host (a snapshot, a leaked kubeconfig) must not work from an
// ordinary member device, the owner's own devices included
test('it refuses the k3s API on geoffcloud to an admin device that is not home-pc', () => {
  const filter = buildStubTailnetFilter(tailnetPolicy);

  expect(
    filter.canConnect(
      { ip: '100.64.0.10', roles: ['admin', 'member'], tags: [] },
      { ip: '100.69.47.33', roles: [], tags: ['tag:cloud'] },
      { proto: 'tcp', port: 6443 },
    ),
  ).toBe(false);
});

test('it refuses the k3s API on geoffcloud to a member device', () => {
  const filter = buildStubTailnetFilter(tailnetPolicy);

  expect(
    filter.canConnect(
      { ip: '100.64.0.11', roles: ['member'], tags: [] },
      { ip: '100.69.47.33', roles: [], tags: ['tag:cloud'] },
      { proto: 'tcp', port: 6443 },
    ),
  ).toBe(false);
});

test.each(['tag:cloud', 'tag:imp'])('it refuses the k3s API on geoffcloud to a %s node', (tag) => {
  const filter = buildStubTailnetFilter(tailnetPolicy);

  expect(
    filter.canConnect(
      { ip: '100.64.0.12', roles: [], tags: [tag] },
      { ip: '100.69.47.33', roles: [], tags: ['tag:cloud'] },
      { proto: 'tcp', port: 6443 },
    ),
  ).toBe(false);
});

// the operator's Pulumi runs: preview, up and drift
test('it lets home-pc reach the k3s API on geoffcloud', () => {
  const filter = buildStubTailnetFilter(tailnetPolicy);

  expect(
    filter.canConnect(
      { ip: '100.67.122.120', roles: ['admin', 'member'], tags: [] },
      { ip: '100.69.47.33', roles: [], tags: ['tag:cloud'] },
      { proto: 'tcp', port: 6443 },
    ),
  ).toBe(true);
});

// the prod apply job's runner: its wait for the API (/livez) and Pulumi's apply
test('it lets a tag:cloud-deploy runner reach the k3s API on geoffcloud', () => {
  const filter = buildStubTailnetFilter(tailnetPolicy);

  expect(
    filter.canConnect(
      { ip: '100.64.0.13', roles: [], tags: ['tag:cloud-deploy'] },
      { ip: '100.69.47.33', roles: [], tags: ['tag:cloud'] },
      { proto: 'tcp', port: 6443 },
    ),
  ).toBe(true);
});

// the prod apply job's runner: Pulumi's Grafana provider, on each refresh and apply
test('it lets a tag:cloud-deploy runner reach Grafana on geoffcloud', () => {
  const filter = buildStubTailnetFilter(tailnetPolicy);

  expect(
    filter.canConnect(
      { ip: '100.64.0.13', roles: [], tags: ['tag:cloud-deploy'] },
      { ip: '100.69.47.33', roles: [], tags: ['tag:cloud'] },
      { proto: 'tcp', port: 30_300 },
    ),
  ).toBe(true);
});

test.each(['tag:cloud', 'tag:cloud-deploy'])(
  'it lets %s reach the home impd proxy over TCP',
  (tag) => {
    const filter = buildStubTailnetFilter(tailnetPolicy);

    expect(
      filter.canConnect(
        { ip: '100.64.0.13', roles: [], tags: [tag] },
        { ip: '100.77.108.100', roles: [], tags: ['tag:cloud-home'] },
        { proto: 'tcp', port: 7071 },
      ),
    ).toBe(true);
  },
);

test.each([22, 6443, 7071, 8415])(
  'it keeps a member device on port %d of the home server',
  (port) => {
    const filter = buildStubTailnetFilter(tailnetPolicy);

    expect(
      filter.canConnect(
        { ip: '100.64.0.11', roles: ['member'], tags: [] },
        { ip: '100.77.108.100', roles: [], tags: ['tag:cloud-home'] },
        { proto: 'tcp', port },
      ),
    ).toBe(true);
  },
);

test('it keeps a member device on every other TCP port of geoffcloud', () => {
  const filter = buildStubTailnetFilter(tailnetPolicy);

  // The filter answers by port range, so its answer changes only at a port the policy names; each
  // port the policy names, the ports beside it and both ends of the TCP range cover every port
  const edgePorts = [
    1, 2, 442, 443, 444, 6441, 6442, 6444, 6445, 7069, 7070, 7071, 8414, 8415, 8416, 30_299, 30_300,
    30_301, 65_534, 65_535,
  ];

  expect(edgePorts).toSatisfyAll((port: number) =>
    filter.canConnect(
      { ip: '100.64.0.11', roles: ['member'], tags: [] },
      { ip: '100.69.47.33', roles: [], tags: ['tag:cloud'] },
      { proto: 'tcp', port },
    ),
  );
});

test.each([
  ['udp', 6443],
  ['udp', 41_641],
  ['icmp', 0],
  ['ipv6-icmp', 0],
] as const)('it keeps a member device on %s port %d of geoffcloud', (proto, port) => {
  const filter = buildStubTailnetFilter(tailnetPolicy);

  expect(
    filter.canConnect(
      { ip: '100.64.0.11', roles: ['member'], tags: [] },
      { ip: '100.69.47.33', roles: [], tags: ['tag:cloud'] },
      { proto, port },
    ),
  ).toBe(true);
});

test.each([
  ['another member device', { ip: '100.64.0.14', roles: ['member'], tags: [] }],
  ['imp-geoffcloud', { ip: '100.75.9.119', roles: [], tags: ['tag:imp'] }],
  ['a tag:cloud-deploy runner', { ip: '100.64.0.13', roles: [], tags: ['tag:cloud-deploy'] }],
] as const)('it keeps a member device on TCP 6443 of %s', (_, destination) => {
  const filter = buildStubTailnetFilter(tailnetPolicy);

  expect(
    filter.canConnect({ ip: '100.64.0.11', roles: ['member'], tags: [] }, destination, {
      proto: 'tcp',
      port: 6443,
    }),
  ).toBe(true);
});

// the nightly copy of the host's encrypted datasets: the home server's OpenSSH on its own port and nothing else there
test('it lets tag:cloud reach the port of the nightly copy on the home server', () => {
  const filter = buildStubTailnetFilter(tailnetPolicy);

  expect(
    filter.canConnect(
      { ip: '100.69.47.33', roles: [], tags: ['tag:cloud'] },
      { ip: '100.77.108.100', roles: [], tags: ['tag:cloud-home'] },
      { proto: 'tcp', port: 2222 },
    ),
  ).toBe(true);
});

test("it lets tag:cloud reach the home server's atc daemon", () => {
  const filter = buildStubTailnetFilter(tailnetPolicy);

  expect(
    filter.canConnect(
      { ip: '100.69.47.33', roles: [], tags: ['tag:cloud'] },
      { ip: '100.77.108.100', roles: [], tags: ['tag:cloud-home'] },
      { proto: 'tcp', port: 8415 },
    ),
  ).toBe(true);
});

test("it refuses the home server geoffcloud's atc daemon", () => {
  const filter = buildStubTailnetFilter(tailnetPolicy);

  expect(
    filter.canConnect(
      { ip: '100.77.108.100', roles: [], tags: ['tag:cloud-home'] },
      { ip: '100.69.47.33', roles: [], tags: ['tag:cloud'] },
      { proto: 'tcp', port: 8415 },
    ),
  ).toBe(false);
});

test.each([
  ['the port below it', 'tcp', 2221],
  ['the port above it', 'tcp', 2223],
  ['Tailscale SSH', 'tcp', 22],
  ['its HTTPS port', 'tcp', 443],
  ["impd's API", 'tcp', 7070],
  ["impd's tailnet port over UDP", 'udp', 7071],
  ["the port below the atc daemon's", 'tcp', 8414],
  ["the port above the atc daemon's", 'tcp', 8416],
  ['its port over UDP', 'udp', 2222],
] as const)('it refuses tag:cloud %s of the home server', (_name, proto, port) => {
  const filter = buildStubTailnetFilter(tailnetPolicy);

  expect(
    filter.canConnect(
      { ip: '100.69.47.33', roles: [], tags: ['tag:cloud'] },
      { ip: '100.77.108.100', roles: [], tags: ['tag:cloud-home'] },
      { proto, port },
    ),
  ).toBe(false);
});

test.each([
  ["imp's node", { ip: '100.75.9.119', roles: [], tags: ['tag:imp'] }],
  ['another tag:imp node', { ip: '100.64.0.20', roles: [], tags: ['tag:imp'] }],
  ['home-pc', { ip: '100.67.122.120', roles: ['admin', 'member'], tags: [] }],
  ['a member device', { ip: '100.64.0.11', roles: ['member'], tags: [] }],
] as const)('it refuses tag:cloud the port of the nightly copy on %s', (_name, destination) => {
  const filter = buildStubTailnetFilter(tailnetPolicy);

  expect(
    filter.canConnect(
      { ip: '100.69.47.33', roles: [], tags: ['tag:cloud'] },
      { ip: destination.ip, roles: [...destination.roles], tags: [...destination.tags] },
      { proto: 'tcp', port: 2222 },
    ),
  ).toBe(false);
});
