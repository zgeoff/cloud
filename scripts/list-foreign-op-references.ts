// A line that holds op:// in another form, such as a quoted value, counts too, because the release
// job's service account reads only cloud-deploy and would not resolve it.
export function listForeignOpReferences(envText: string): string[] {
  return envText
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('#'))
    .filter((line) => line.includes('op://'))
    .filter((line) => !/^[A-Za-z_][A-Za-z0-9_]*=op:\/\/cloud-deploy\//u.test(line))
    .map((line) => line.split('=')[0] ?? line);
}
