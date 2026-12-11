# Model spend

A host proxy checks brokered model calls on counted routes. Production nixie shares a model gateway that enforces provider limits and any route or sandbox limits. With preview counting enabled, each preview has its own proxy and dollar limit. Both paths check accrued spend before forwarding and record charges afterward, so calls already admitted can take a total past its limit.

```mermaid
flowchart LR
    Prod[Production sandbox] --> Broker[imp credential broker]
    Preview[Preview stack] --> Broker
    Broker -->|Sandbox and profile| Gateway[Production model gateway]
    Broker -->|Preview imp name| Listener[Preview model listener]
    Listener --> Proxy[Preview counting proxy]
    Gateway --> ProdAPI[API provider or ChatGPT plan]
    Proxy --> PreviewAPI[Anthropic API]
    Server[Production nixie server] -->|Control relay| Gateway
```

A route binds a model and its prices to an upstream API. In production, the ID of the chosen model profile selects the route. A provider groups routes that spend against the same limits.

See [identity and credentials](../network/identity-and-credentials.md) for how imp grants and injects credentials, and [preview lifecycle](./preview-lifecycle.md) for what starts, sleeps and closes a preview.

## Production routes

With `spendStop` set, nixie rejects profiles with their own prices and refuses sandbox setup if a model grant lacks a route, the configured secret is missing, or the secret has an upstream outside the gateway's origin. Keep the grant restricted to `/<sandbox>/<route>/**`, because the gateway trusts those segments to select the sandbox count and price table. With `spendStop` set, nixie registers new model-enabled sandboxes over the control listener. With sandbox counting on, the gateway returns HTTP `403` when its admission check finds no registration.

Keep the allowed model, API and billing options in step with the route's prices. The gateway refuses background Responses and requests that list provider-run tools. It rejects mismatched models in request bodies, conflicting credential headers and unsupported billing options. Keep the OpenRouter profile's provider pin and disabled fallbacks in step with the gateway, which checks any provider selection the caller sends. The ChatGPT plan route requires its route key and a usable login. The gateway substitutes the owner's access token and prices usage at configured API rates, so the plan route has a dollar meter even when the plan covers the call.

## Production limits and raises

The gateway owns the persisted totals. It charges a reply to the route and provider periods in force when it records the charge, using Sydney time. It also charges the sandbox if it still has a registration. A provider limit stops its routes together, a route can add limits of its own, and a sandbox limit spans the routes that sandbox can call. The gateway returns HTTP `403` with `limit_reached` and the counter that stopped the request, and nixie distinguishes sandbox stops from shared stops using the sandbox's recorded refusal.

Nixie uses the configured default dollar budget when the caller omits one and refuses budgets above `taskRun.max`. When a gateway-metered run has dollars left in its budget, nixie adds the remainder to the sandbox total it reads before the step. The gateway enforces that limit. Nixie holds the step if it cannot read the count or set the limit. Keep the revision check so the gateway rejects task limit patches based on an older revision. With `spendStop` set, nixie enforces day and month turn limits from its turn records. A raise of today's turns stops at nixie's `turnCap`.

The model listener takes broker traffic on the imp-host bridge. Nixie reaches the separate loopback control listener through a relay restricted to pod traffic and authenticates with a bearer token. The gateway accepts a dollar raise for the current day up to `dayCap`, for a provider or a route with a limit of its own. The cap defaults to twice the configured daily limit. The month and sandbox limits still apply after a raise.

## Preview routes and counts

Keep the preview imp name in sync across `PREVIEW_MODEL_ROUTE`, the broker grant and the counting proxy's route. With preview counting enabled, the broker restricts the shared model credential to `/<imp>/**` for that guest, so a preview cannot spend another preview's budget through the grant. The preview model listener uses the same segment to find the imp's proxy. It returns HTTP `404` for missing or ended previews, and refuses the call if the proxy cannot start or answer. It passes the proxy's budget refusal through.

The counting proxy enforces the preview's dollar limit against its own persisted total and refuses unsupported endpoints or a different model named in a request body. With long-prompt pricing, cache reads and writes count toward the prompt boundary. Above that boundary, the proxy applies the long-prompt rates to the whole call.

A replacement proxy opens the same count after its predecessor exits, so one process at a time writes the count. An idle sweep leaves a proxy in place while a request or its reply stream still holds it. Keep the count through idle stops and guest sleep. When the service handles a close, it ends admission before removing the proxy and its count. That keeps a late call from starting a replacement during close and gives a reopened pull request a fresh budget after cleanup.

## Missing usage

Both proxies refuse to forward upstream if they cannot read the count or if it is marked lost. The production gateway estimates the charge when a reply may have spent and complete usage is unavailable. If it cannot bound the charge, it marks the count lost. The preview proxy marks its count lost when it needs usage and has none. Preserve that refusal across restarts when the proxy can save the mark, so later calls cannot spend against a total known to be short.
