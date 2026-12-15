import { match } from 'ts-pattern';

export interface GatewayRoute {
  readonly id: string;
  readonly providerPin: string | undefined;
}

const routesOpening = '      routes = {';
const routesClosing = '      };';
const entryPattern = /^ {8}(?<id>[a-z0-9][\w-]*) =/u;
const openRouterPinPattern = /openrouter\s+"[^"]*"\s+"(?<pin>[^"]*)"/u;
const explicitPinPattern = /providerPin = "(?<pin>[^"]*)"/u;

// The routes of services.model-gateway, each with its provider pin, read past every comment. A file
// with no routes block of the shape it knows returns undefined, so a restructured file fails the
// check and never passes it.
export function parseGatewayRoutes(nixText: string): readonly GatewayRoute[] | undefined {
  const lines = buildUncommentedNix(nixText).split('\n');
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

type NixScanState =
  | 'code'
  | 'identifier'
  | 'string'
  | 'indented-string'
  | 'line-comment'
  | 'block-comment';

// The text with each comment's characters turned into spaces, its line breaks kept, so the lines and
// their indentation stay where the parser looks for them. A # or /* inside a string is no comment.
function buildUncommentedNix(nixText: string): string {
  let state: NixScanState = 'code';
  let out = '';
  let index = 0;

  while (index < nixText.length) {
    const step = pickNixScanStep(state, nixText.slice(index, index + 3));

    state = step.state;
    out += step.text;
    index += step.taken;
  }

  return out;
}

interface NixScanStep {
  readonly state: NixScanState;
  readonly text: string;
  readonly taken: number;
}

// Nix's lexer reads an identifier as [a-zA-Z_][a-zA-Z0-9_'-]*, so '' inside or right after one,
// as in sample'', belongs to the identifier and opens no indented string.
const identifierStartPattern = /^[A-Za-z_]$/u;
const identifierPartPattern = /^[\w'-]$/u;

// What the scanner keeps of the next characters, how many it takes, and the state after them.
// ahead holds the next three characters, or fewer at the end of the text.
function pickNixScanStep(state: NixScanState, ahead: string): NixScanStep {
  const char = ahead.charAt(0);
  const pair = ahead.slice(0, 2);
  const blank = char === '\n' ? char : ' ';

  return match(state)
    .with('line-comment', () => ({ state: char === '\n' ? 'code' : state, text: blank, taken: 1 }))
    .with('block-comment', () =>
      pair === '*/'
        ? { state: 'code' as const, text: '  ', taken: 2 }
        : { state, text: blank, taken: 1 },
    )
    .with('string', () =>
      char === '\\'
        ? { state, text: pair, taken: 2 }
        : { state: char === '"' ? 'code' : state, text: char, taken: 1 },
    )
    .with('indented-string', () => {
      if (pair !== "''") {
        return { state, text: char, taken: 1 };
      }

      // ''' , ''$ and ''\ escape inside an indented string, and end nothing
      return ["'", '$', '\\'].includes(ahead.charAt(2))
        ? { state, text: ahead, taken: 3 }
        : { state: 'code' as const, text: pair, taken: 2 };
    })
    .with('identifier', () =>
      identifierPartPattern.test(char)
        ? { state, text: char, taken: 1 }
        : pickNixScanStep('code', ahead),
    )
    .with('code', () => {
      if (identifierStartPattern.test(char)) {
        return { state: 'identifier' as const, text: char, taken: 1 };
      }

      if (char === '#') {
        return { state: 'line-comment' as const, text: ' ', taken: 1 };
      }

      if (pair === '/*') {
        return { state: 'block-comment' as const, text: '  ', taken: 2 };
      }

      if (pair === "''") {
        return { state: 'indented-string' as const, text: pair, taken: 2 };
      }

      return { state: char === '"' ? 'string' : state, text: char, taken: 1 };
    })
    .exhaustive();
}
