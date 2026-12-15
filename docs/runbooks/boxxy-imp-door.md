# Map an imp to a boxxy caller

An agent in an imp on geoffcloud calls the boxxy server at `https://boxxy.imp.internal` and holds no
boxxy token. Set the agent's boxxy URL to that address, as `BOXXY_URL` for the boxxy CLI. impd's
broker sends the call through the `boxxy-imp-relay` on the host to the `boxxy-imp` Service, and adds
the imp's identity token as the `imp-identity` header. hq's imp door, `makeImpAuthMiddleware` from
`@zgeoff/boxxy-imp-auth`, checks that token against impd's trust document and names the caller that
stack config `boxxy.impCallers` gives the imp. See [traffic](../architecture/network/traffic.md) for
the route, and
[hq's plug-ins doc](https://github.com/zgeoff/hq/blob/main/docs/architecture/plugins.md#the-imp-door)
for what the door names, refuses and passes on.

## What names an imp

- The server runs each call through its middleware in this order: the owner, lead and deploy token
  check, then the imp door, then hq's passkey middleware, then the public door's middleware. The imp
  door skips a call that the token check named, so a call with the owner token stays `owner`
  whatever imp sent it.
- The imp door names a verified imp only when `boxxy.impCallers` lists it. It passes a call from an
  unlisted imp on unnamed, and the server refuses that call. It refuses a call whose token fails to
  verify, such as an expired token.
- `boxxy.impCallers` lists each imp by the issuer that signs its tokens and its id, never by its
  name, because impz frees a name when it destroys the imp. The list is empty by default, so the
  door names no imp until you map one.
- The apply and the server both refuse an imp mapped to `owner`. Only a call with the owner token or
  a passkey sign-in on the public door acts as `owner`.
- The broker sends `boxxy-imp-door`'s value as the call's bearer token. That value is a filler that
  no caller holds, so it never names a caller. The pod's `BOXXY_IMP_AUDIENCE` is
  `boxxy.imp.internal`, the host that the secret binds, never the relay's address.

## Map an imp

1. Revoke the imp's grant of any other secret on `boxxy.imp.internal`, because impd gives an imp one
   secret per host and refuses a second grant. Then delete the retired `boxxy` secret, which impd
   keeps on that host until you remove it. Run the delete once, and skip it when `impz secret ls` no
   longer lists `boxxy`:

   ```bash
   bun run ops:host -- 'podman exec imp-host impz secret rm boxxy'
   ```

2. Grant the secret to the imp:

   ```bash
   bun run ops:host -- 'podman exec imp-host impz grant <imp> boxxy-imp-door'
   ```

   Expect `impz grants <imp>` to list `boxxy-imp-door`.

3. Read the issuer from the `identity` line of `impz info`, and the imp's id from the `id` field of
   `impz info <imp> --json`:

   ```bash
   bun run ops:host -- 'podman exec imp-host impz info'
   bun run ops:host -- 'podman exec imp-host impz info <imp> --json'
   ```

   Expect `identity    geoffcloud` and an `"id"` such as `0193c4d2-5e6f-7a8b-9c0d-1e2f3a4b5c6d`.

4. Add the imp to `boxxy.impCallers` in `infra/Pulumi.prod.yaml` through a pull request, with the
   caller it acts as, such as `lead-agent`:

   ```yaml
   geoff-cloud:boxxy:
     impCallers:
       - issuer: geoffcloud
         id: 0193c4d2-5e6f-7a8b-9c0d-1e2f3a4b5c6d
         caller: lead-agent
   ```

5. Merge the pull request. The `release` job of its `Main` run applies the new list and rolls
   `boxxy-0`. Expect a call from the imp, such as `boxxy item list`, to answer as that caller.

To unmap an imp, remove its entry through a pull request, and revoke its grant with
`impz revoke <imp> boxxy-imp-door`.
