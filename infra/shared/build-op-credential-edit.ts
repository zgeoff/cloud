export interface OpItemTarget {
  readonly item: string;
  readonly vault: string;
}

// op item edit with a template that holds only credential drops the item's other fields, so this
// reads the item and writes it back whole. jq refuses a first document that is no item, so a failed
// read never writes the template alone. The caller adds the failure message.
export function buildOpCredentialEdit(target: OpItemTarget): string {
  const read = `op item get ${target.item} --vault ${target.vault} --format json 2> /dev/null`;
  const write = `op item edit ${target.item} --vault ${target.vault} > /dev/null 2>&1`;

  const swap = [
    'input as $item | input as $new |',
    '($item.fields // [] | map(.id) | index("credential")) as $at |',
    'if $item.title == null or $at == null or ($new.fields[0].value | type) != "string"',
    'then error("unusable input")',
    'else $item | .fields[$at].value = $new.fields[0].value end',
  ].join(' ');

  return [
    `item=$(${read}) &&`,
    `edited=$({ printf '%s\\n' "$item"; cat; } | jq -n '${swap}' 2> /dev/null) &&`,
    `printf '%s' "$edited" | ${write}`,
  ].join(' ');
}
