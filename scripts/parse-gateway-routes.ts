export interface GatewayRoute {
  readonly id: string;
  readonly providerPin: string | undefined;
}

const routesOpening = '      routes = {';
const routesClosing = '      };';
const entryPattern = /^ {8}(?<id>[a-z0-9][\w-]*) =/u;
const openRouterPinPattern = /openrouter\s+"[^"]*"\s+"(?<pin>[^"]*)"/u;
const explicitPinPattern = /providerPin = "(?<pin>[^"]*)"/u;

// The routes of services.model-gateway, each with its provider pin: the third argument of the
// openrouter helper, or a providerPin attribute. A file with no routes block of the shape it knows
// returns undefined, so a restructured file fails the check and never passes it.
export function parseGatewayRoutes(nixText: string): readonly GatewayRoute[] | undefined {
  const lines = nixText.split('\n');
  const start = lines.indexOf(routesOpening);
  const end = lines.indexOf(routesClosing, start);

  if (start === -1 || end === -1) {
    return undefined;
  }

  const entries: { id: string; text: string }[] = [];

  for (const line of lines.slice(start + 1, end)) {
    const id = entryPattern.exec(line)?.groups?.['id'];
    const current = entries.at(-1);

    if (id !== undefined) {
      entries.push({ id, text: line });
    } else if (current !== undefined) {
      current.text += `\n${line}`;
    }
  }

  return entries.map((entry) => ({
    id: entry.id,
    providerPin:
      openRouterPinPattern.exec(entry.text)?.groups?.['pin'] ??
      explicitPinPattern.exec(entry.text)?.groups?.['pin'],
  }));
}
