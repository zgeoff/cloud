// From the route table of the boxxy server's public door, in @boxxy/auth-oauth. The door also
// answers `/`, as an alias of `/mcp`, but the tunnel leaves that out, so only `/mcp` reaches it.
// The door takes no dynamic client registration, so it serves no register path.
export const boxxyDoorPaths = {
  browser: ['/oauth2/authorize', '/login', '/enroll', '/consent', '/error'],
  machine: [
    '/mcp',
    '/oauth2/token',
    '/oauth2/revoke',
    '/.well-known/oauth-authorization-server',
    '/.well-known/oauth-protected-resource',
    '/.well-known/oauth-protected-resource/mcp',
  ],
} as const;
