import { createStubBin } from '@zgeoff/testing/bin';
import type { StubBin } from '@zgeoff/testing/bin';
import { toShellArg } from '../../to-shell-arg.ts';

export interface StubKubeconfigOpOptions {
  // Holds a folder per vault, a folder in it per document item, and the item's file in that.
  readonly vaultDirectory: string;

  // The call that op refuses as rate limited, writing nothing.
  readonly failAt?: 'document-create' | 'document-edit';
}

// Stands in for connect-k3s.ts's item and document calls of op 2.40.0, after www.1password.dev/cli
// (read 2026-10-08). The error texts, their frame and exit 1 come from community reports, and the
// rate-limit text from www.1password.dev/service-accounts/rate-limits/.
export function createStubKubeconfigOp(
  directory: string,
  options: StubKubeconfigOpOptions,
): StubBin {
  const script = [
    '#!/bin/bash',
    'PATH=/usr/bin:/bin',
    `vaults=${toShellArg(options.vaultDirectory)}`,
    `fail_at=${toShellArg(options.failAt ?? '')}`,
    'refuse() { echo "unexpected: $*" >&2; exit 97; }',
    'fail() { echo "[ERROR] 2026/10/07 12:00:00 $1" >&2; exit 1; }',
    String.raw`require_vault() { [ -d "$vaults/$1" ] || fail "\"$1\" isn't a vault in this account. Specify the vault with its ID or name."; }`,
    String.raw`require_item() { [ -d "$vaults/$1/$2" ] || fail "\"$2\" isn't an item in the \"$1\" vault. Specify the item with its UUID, name, or domain."; }`,
    'require_quota() { [ "$fail_at" != "$1" ] || fail "(429) Too Many Requests: You\'ve reached the maximum number of this type of requests this service account is allowed to make. Please retry in 59 minutes or try other requests."; }',

    // op 2.34.1 reads `-` from a pipe only, as a live run of connect-k3s.ts showed
    'require_pipe() { [ -p /dev/stdin ] || fail "expected data on stdin but none found"; }',
    'case "$#:$1 $2" in',
    '  "5:item get")',
    '    [ "$4" = --vault ] || refuse "$@"',
    '    require_vault "$5"',
    '    require_item "$5" "$3"',
    `    printf 'ID:          fixture-item-id\\nTitle:       %s\\nVault:       %s (fixture-vault-id)\\nCategory:    DOCUMENT\\n' "$3" "$5"`,
    '    ;;',
    '  "8:document edit")',
    '    [ "$4 $6 $8" = "--vault --file-name -" ] || refuse "$@"',
    '    require_pipe',
    '    require_quota document-edit',
    '    require_vault "$5"',
    '    require_item "$5" "$3"',
    '    rm -f "$vaults/$5/$3"/*',
    'cat > "$vaults/$5/$3/$7"',
    '    ;;',
    '  "9:document create")',
    '    [ "$3 $5 $7 $9" = "--vault --title --file-name -" ] || refuse "$@"',
    '    require_pipe',
    '    require_quota document-create',
    '    require_vault "$4"',

    // real op would make a second item of the same title, which the stand-in does not model
    '    [ ! -e "$vaults/$4/$6" ] || refuse "$@"',
    '    mkdir "$vaults/$4/$6"',
    'cat > "$vaults/$4/$6/$8"',
    `    echo '{"uuid":"fixture-item-id","createdAt":"2026-10-07T12:00:00Z","updatedAt":"2026-10-07T12:00:00Z","vaultUuid":"fixture-vault-id"}'`,
    '    ;;',
    '  *) refuse "$@" ;;',
    'esac',
    '',
  ].join('\n');

  return createStubBin(directory, 'op', { script });
}
