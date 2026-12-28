import { pepysWorkloads } from '../shared/pepys-workloads.ts';
import { stickybeakNames } from '../shared/stickybeak-names.ts';

interface TailnetRouteOwners {
  readonly pepys: boolean;
  readonly boxxy: boolean;
  readonly stickybeak: boolean;
}

// nixie's Traefik holds the host's tailnet port 443, so every other tailnet route shares it
export function buildNixieRoutesNamespaces(owners: TailnetRouteOwners): string[] {
  return [
    'nixie',
    ...(owners.pepys ? [pepysWorkloads.namespace] : []),
    ...(owners.boxxy ? ['boxxy'] : []),
    ...(owners.stickybeak ? [stickybeakNames.namespace] : []),
  ];
}
