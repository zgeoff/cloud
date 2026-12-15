import { pepysWorkloads } from '../shared/pepys-workloads.ts';

interface TailnetRouteOwners {
  readonly pepys: boolean;
  readonly boxxy: boolean;
}

// nixie's Traefik holds the host's tailnet port 443, so pepys's and boxxy's tailnet routes share it
export function buildNixieRoutesNamespaces(owners: TailnetRouteOwners): string[] {
  return [
    'nixie',
    ...(owners.pepys ? [pepysWorkloads.namespace] : []),
    ...(owners.boxxy ? ['boxxy'] : []),
  ];
}
