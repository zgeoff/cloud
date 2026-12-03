// Finds the index of the `image:` line under a stack config key, or undefined when the key or the
// line is missing. The line sits four spaces in, inside the key's block, which ends at the next key.
export function findImageLine(lines: readonly string[], stackKey: string): number | undefined {
  const block = lines.indexOf(`  ${stackKey}:`);
  const next = lines.findIndex((line, index) => index > block && /^ {0,2}\S/u.test(line));
  const end = next === -1 ? lines.length : next;

  const target = lines.findIndex(
    (line, index) => index > block && index < end && /^ {4}image: /u.test(line),
  );

  return block === -1 || target === -1 ? undefined : target;
}
