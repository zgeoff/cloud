export interface FromLine {
  readonly image: string;

  // the --platform flag's value; null when the line sets none
  readonly platform: string | null;
}

// in any case and after leading space, as Docker reads an instruction, with the image unquoted
const fromPattern = /^\s*from\s+(?:--platform=(?<platform>\S+)\s+)?["']?(?<image>[^\s"']+)/iu;

export function parseFromLine(line: string): FromLine | null {
  const groups = fromPattern.exec(line)?.groups;
  const image = groups?.['image'];

  return image === undefined ? null : { image, platform: groups?.['platform'] ?? null };
}
