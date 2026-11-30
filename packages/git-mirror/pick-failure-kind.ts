// A repo is gone when git was told it is missing, demands auth or redirects: the mirror must not
// outlive it. Any other failure, such as a network error or a 5xx, may pass.
const GONE_PATTERNS = [
  /returned error: (?:301|302|303|307|308|401|403|404)\b/iu,
  /repository '.*' not found/iu,
  /could not read (?:username|password)/iu,
  /terminal prompts disabled/iu,
  /authentication failed/iu,
  /does not appear to be a git repository/iu,
  /unable to update url base from redirection/iu,
  /\bredirecting to /iu,
];

export function pickFailureKind(stderr: string): 'gone' | 'unreachable' {
  return GONE_PATTERNS.some((pattern) => pattern.test(stderr)) ? 'gone' : 'unreachable';
}
