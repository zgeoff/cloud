import { z } from 'zod';

const scopeSchema = z.enum(['public', 'tailnet', 'host', 'reserved', 'closed']);

const entryFields = {
  name: z.string().regex(/^[a-z][\da-z-]*$/u),
  scope: scopeSchema,
  reason: z.string().min(1),
  ticket: z
    .string()
    .regex(/^GEO-\d+$/u)
    .optional(),
};

// interface names the one interface a host-scope port opens on, edge is the description of a
// public port's rule at Onidel's edge firewall, and admission marks a port that inet cloud_host
// narrows to one path.
const hostPortSchema = z.strictObject({
  ...entryFields,
  kind: z.literal('host-port'),
  protocol: z.enum(['tcp', 'udp', 'icmp']),
  port: z.int().min(1).max(65_535).optional(),
  interface: z.string().min(1).optional(),
  edge: z.string().min(1).max(255).optional(),
  admission: z.literal(true).optional(),
});

// auth names the layer that authenticates each call on a public route, such as the workload's
// own OAuth server or a webhook signature.
const routeFields = {
  ...entryFields,
  auth: z.string().min(1).max(255).optional(),
};

const tunnelHostnameSchema = z.strictObject({
  ...routeFields,
  kind: z.literal('tunnel-hostname'),
  hostname: z.hostname(),
});

// a route that the host's TLS front serves: upstream is the loopback address it proxies to, and
// paths are the exact request paths it passes there
const frontRouteSchema = z.strictObject({
  ...routeFields,
  kind: z.literal('front-route'),
  hostname: z.hostname(),
  upstream: z.string().regex(/^127\.0\.0\.1:\d{1,5}$/u),
  paths: z
    .array(z.string().regex(/^\/\S*$/u))
    .min(1)
    .readonly(),
});

// a DNS-only name at the host's tailnet address, which answers on the tailnet alone
const tailnetHostnameSchema = z.strictObject({
  ...routeFields,
  kind: z.literal('tailnet-hostname'),
  hostname: z.hostname(),
});

const tailnetCapabilitySchema = z.strictObject({
  ...routeFields,
  kind: z.literal('tailnet-capability'),
  attr: z.string().min(1),
});

const workerURLSchema = z.strictObject({
  ...routeFields,
  kind: z.literal('worker-url'),
  script: z.string().min(1),
});

// a TCP port that a service in imp-host's network holds, which only imps reach: impd's
// IMP_HOST_TCP_PORTS opens it to the imps and no interface else, and address is where the service
// listens
const impHostPortSchema = z.strictObject({
  ...entryFields,
  kind: z.literal('imp-host-port'),
  scope: z.literal('imps'),
  port: z.int().min(1).max(65_535),
  address: z.ipv4(),
});

const entrySchema = z.discriminatedUnion('kind', [
  hostPortSchema,
  impHostPortSchema,
  tunnelHostnameSchema,
  frontRouteSchema,
  tailnetHostnameSchema,
  tailnetCapabilitySchema,
  workerURLSchema,
]);

// The rules that span fields refine the whole list, so each issue's path names the entry and the
// field at fault.
export const exposureSchema = z
  .strictObject({ entries: z.array(entrySchema).readonly() })
  .superRefine(checkEntries);

export type Exposure = z.infer<typeof exposureSchema>;

function checkEntries(exposure: Exposure, context: z.RefinementCtx): void {
  const names = exposure.entries.map((entry) => entry.name);

  for (const [index, entry] of exposure.entries.entries()) {
    if (names.indexOf(entry.name) !== index) {
      context.addIssue({
        code: 'custom',
        path: ['entries', index, 'name'],
        message: `${entry.name} names another entry`,
      });
    }

    const issues = collectIssues(entry);

    for (const issue of issues) {
      context.addIssue({
        code: 'custom',
        path: ['entries', index, issue.field],
        message: issue.message,
      });
    }
  }
}

type HostPort = z.infer<typeof hostPortSchema>;

interface HostPortIssue {
  readonly field: keyof HostPort;
  readonly message: string;
}

export type ExposureEntry = Exposure['entries'][number];

interface RouteIssue {
  readonly field: 'auth' | 'paths' | 'scope';
  readonly message: string;
}

function collectIssues(entry: ExposureEntry): readonly (HostPortIssue | RouteIssue)[] {
  if (entry.kind === 'host-port') {
    return collectHostPortIssues(entry);
  }

  return entry.kind === 'imp-host-port' ? [] : collectRouteIssues(entry);
}

function collectHostPortIssues(entry: HostPort): readonly HostPortIssue[] {
  return [
    ...(entry.protocol === 'icmp' && entry.port !== undefined
      ? [{ field: 'port' as const, message: 'an icmp entry has no port' }]
      : []),
    ...(entry.protocol !== 'icmp' && entry.port === undefined
      ? [{ field: 'port' as const, message: `a ${entry.protocol} entry needs a port` }]
      : []),
    ...(entry.scope === 'host' && entry.interface === undefined
      ? [{ field: 'interface' as const, message: 'a host-scope entry needs an interface' }]
      : []),
    ...(entry.scope !== 'host' && entry.interface !== undefined
      ? [{ field: 'interface' as const, message: 'only a host-scope entry names an interface' }]
      : []),
    ...(entry.scope === 'public' && entry.edge === undefined
      ? [{ field: 'edge' as const, message: 'a public entry needs its edge rule description' }]
      : []),
    ...(entry.scope !== 'public' && entry.edge !== undefined
      ? [{ field: 'edge' as const, message: 'only a public entry has an edge rule' }]
      : []),
    ...(entry.admission === true && entry.scope !== 'host'
      ? [{ field: 'admission' as const, message: 'only a host-scope entry has an admission' }]
      : []),
    ...(entry.scope === 'reserved' || entry.scope === 'closed'
      ? [{ field: 'scope' as const, message: `a host port is never ${entry.scope}` }]
      : []),
  ];
}

type ImpHostPort = z.infer<typeof impHostPortSchema>;

type Route = Exclude<ExposureEntry, HostPort | ImpHostPort>;

function collectRouteIssues(entry: Route): readonly RouteIssue[] {
  const paths = entry.kind === 'front-route' ? entry.paths : [];

  return [
    ...(new Set(paths).size === paths.length
      ? []
      : [{ field: 'paths' as const, message: 'a front route lists each path once' }]),
    ...(entry.kind === 'tailnet-hostname' && entry.scope !== 'tailnet'
      ? [{ field: 'scope' as const, message: 'a tailnet hostname is tailnet scope' }]
      : []),
    ...(entry.scope === 'public' && entry.auth === undefined
      ? [{ field: 'auth' as const, message: 'a public route needs its auth layer' }]
      : []),
    ...(entry.scope !== 'public' && entry.auth !== undefined
      ? [{ field: 'auth' as const, message: 'only a public route names an auth layer' }]
      : []),
  ];
}
