import type { GatewayRoute } from './parse-gateway-routes.ts';

export interface NixieProfile {
  readonly id: string;
  readonly providerPin: string | undefined;
}

// Every profile goes through the model gateway, which prices each reply with the route of the
// profile's ID. A profile with no route fails every call, and a route that pins another provider
// than its profile bills another provider's price.
export function collectRouteProblems(
  profiles: readonly NixieProfile[],
  routes: readonly GatewayRoute[],
): readonly string[] {
  return profiles.flatMap((profile) => {
    const route = routes.find((candidate) => candidate.id === profile.id);

    if (route === undefined) {
      return [`profile ${profile.id} has no gateway route of that ID`];
    }

    if (route.providerPin !== profile.providerPin) {
      return [
        `route ${profile.id} pins ${route.providerPin ?? 'no provider'}, but the profile's provider_pin is ${profile.providerPin ?? 'unset'}`,
      ];
    }

    return [];
  });
}
