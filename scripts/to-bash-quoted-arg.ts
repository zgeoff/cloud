// Quotes a word as bash's printf %q does in a UTF-8 locale, after sh_backslash_quote and
// ansic_quote of bash's lib/sh/shquote.c and lib/sh/strtrans.c.
const unprintable = /[\p{Cc}\p{Cn}\p{Zl}\p{Zp}]/u;

export function toBashQuotedArg(value: string): string {
  if (value === '') {
    return "''";
  }

  return unprintable.test(value) ? toANSICQuoted(value) : toBackslashQuoted(value);
}

function toANSICQuoted(value: string): string {
  return `$'${Array.from(value, (char) => toANSICChar(char)).join('')}'`;
}

const namedEscapes: Readonly<Record<string, string>> = {
  '\u{1B}': String.raw`\E`,
  '\u{7}': String.raw`\a`,
  '\b': String.raw`\b`,
  '\t': String.raw`\t`,
  '\n': String.raw`\n`,
  '\v': String.raw`\v`,
  '\f': String.raw`\f`,
  '\r': String.raw`\r`,
  '\\': String.raw`\\`,
  "'": String.raw`\'`,
};

function toANSICChar(char: string): string {
  const named = namedEscapes[char];

  if (named !== undefined) {
    return named;
  }

  if (!unprintable.test(char)) {
    return char;
  }

  return [...Buffer.from(char)].map((byte) => `\\${byte.toString(8).padStart(3, '0')}`).join('');
}

// a # starts a comment only at the start of a word, and a ~ expands there and after = or :
function toBackslashQuoted(value: string): string {
  return value.replaceAll(/[ !"$&'()*,;<>?[\\\]^`{|}]|^#|(?<=^|[=:])~/gu, String.raw`\$&`);
}
