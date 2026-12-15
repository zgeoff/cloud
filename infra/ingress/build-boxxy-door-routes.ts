import { boxxyDoorPaths } from './boxxy-door-paths.ts';
import { buildExactPathPattern } from './build-exact-path-pattern.ts';
import type { OriginAccess, TunnelRoute } from './build-tunnel-ingresses.ts';

// /rpc is in neither list, so the tunnel answers it with the catch-all's 404
export function buildBoxxyDoorRoutes(route: TunnelRoute, access: OriginAccess): TunnelRoute[] {
  return [
    {
      hostname: route.hostname,
      service: route.service,
      path: buildExactPathPattern(boxxyDoorPaths.browser),
      access,
    },
    {
      hostname: route.hostname,
      service: route.service,
      path: buildExactPathPattern(boxxyDoorPaths.machine),
    },
  ];
}
