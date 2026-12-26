// A value under 4 characters gets no mask: no credential is that short, and the runner would hide
// every copy of it in the log, such as each `-` for a tailnet named `-`.
const minimumMaskLength = 4;

// The runner's add-mask command for each value of the env file's names, or the names op left
// unset. Each command holds the whole value, which the runner masks with each of its lines and
// their JSON, base64 and URL encodings.
export function buildDeployMasks(
  names: readonly string[],
  env: Readonly<Record<string, string>>,
): string[] | Error {
  const values = names.flatMap((name) => {
    const value = env[name];

    return value === undefined ? [] : [value];
  });

  const missing = names.filter((name) => env[name] === undefined);

  if (missing.length > 0) {
    return new Error(`op run set no ${missing.join(', ')}`);
  }

  return values
    .filter((value) => value.trim().length >= minimumMaskLength)
    .map((value) => `::add-mask::${escapeCommandData(value)}\n`);
}

// the escapes of a workflow command's data, which the runner undoes
function escapeCommandData(value: string): string {
  return value.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
}
