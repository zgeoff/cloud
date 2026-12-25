# Model spend

A host proxy checks brokered model calls on counted routes. Production nixie shares a model gateway
that enforces provider limits and any route or sandbox limits. With preview counting enabled, each
preview has its own proxy and dollar limit. Both proxies check spend before forwarding a call and
record the charge afterward, so calls they've already admitted can push a total past its limit.

A stickybeak preview that gets `nixie-preview-model` goes through neither proxy. The secret's
binding names no upstream, so the broker sends the preview's calls straight to the Anthropic API,
and the host neither counts nor limits that spend.

Apart from Anthropic's own limits, any limit on that spend comes from the preview's own Compose
recipe. Nixie's recipe sends its calls through a model gateway inside the preview, which refuses new
calls once the spend it has recorded for the current UTC day or month reaches its limit. That limit
doesn't cap a preview's whole life, because each new day and month starts a new count. Code in the
preview can also call the API without the gateway.

```mermaid
flowchart LR
    Prod[Production sandbox] --> Broker[imp credential broker]
    Preview[Preview stack] --> Broker
    Stickybeak[Stickybeak preview of nixie] --> OwnGateway[Gateway inside the preview]
    OwnGateway --> Broker
    Broker -->|nixie-preview-model| PreviewAPI
    Broker -->|Sandbox and profile| Gateway[Production model gateway]
    Broker -->|Preview imp name| Listener[Preview model listener]
    Listener --> Proxy[Preview counting proxy]
    Gateway --> ProdAPI[API provider or ChatGPT plan]
    Proxy --> PreviewAPI[Anthropic API]
    Server[Production nixie server] -->|Control relay| Gateway
```

A route binds a model and its prices to an upstream API. In production, nixie uses the chosen model
profile's ID to select the route. Routes in the same provider share that provider's limits.

See [identity and credentials](../network/identity-and-credentials.md) for how imp grants and
injects credentials, and [preview lifecycle](./preview-lifecycle.md) for what starts, sleeps and
closes a preview.

## Production routes

With `spendStop` set, nixie rejects profiles with their own prices. Under that setting, nixie
refuses to set up a sandbox if a model grant has no route, the configured secret is missing, or the
secret's upstream is outside the gateway's origin. Restrict the grant to `/<sandbox>/<route>/**`
because the gateway trusts those segments to select the sandbox count and price table. With
`spendStop` set, nixie registers new model-enabled sandboxes over the control listener. With sandbox
counting on, the gateway returns HTTP `403` if it cannot find a sandbox registration when it checks
the call.

Keep the allowed model, API and billing options in step with the route's prices. The gateway refuses
background Responses and requests that list provider-run tools. It rejects mismatched models in
request bodies, conflicting credential headers and unsupported billing options. Keep fallbacks
disabled in the OpenRouter profile and match its provider pin to the gateway's configuration because
the gateway checks any provider selection the caller sends. To use the ChatGPT plan route, supply
its route key and keep a usable login. The gateway substitutes the owner's access token and counts
the cost at configured API rates even when the plan covers the call.

## Production limits and raises

The gateway stores the totals. It charges a reply to the route and provider periods in effect at the
time it records the charge, using Sydney time. It also charges the sandbox if the sandbox is still
registered. When a provider reaches its limit, the gateway stops calls to all of that provider's
routes. It also enforces any limits on individual routes and applies each sandbox limit across the
routes that sandbox can call. The gateway returns HTTP `403` with `limit_reached` and the counter
that stopped the request. Nixie uses the sandbox's recorded refusal to tell whether the call hit a
sandbox limit or a shared limit.

A task run has no dollar budget when the caller omits one, and nixie refuses budgets above
`taskRun.max`. Before a step in a run that the gateway meters, nixie reads the sandbox total. If the
run has budget left, nixie sets the limit to that total plus the remaining budget. The gateway
enforces the limit. Nixie holds the step if it cannot read the count or set the limit. Keep the
revision check so the gateway rejects task limit patches based on an older revision. With
`spendStop` set, nixie uses its turn records to enforce daily and monthly turn limits. You can raise
today's turn limit up to nixie's `turnCap`.

The model listener takes broker traffic on the imp-host bridge. Nixie reaches the separate loopback
control listener through a relay restricted to pod traffic and authenticates with a bearer token.
You can raise today's dollar limit up to `dayCap` for a provider or a route with its own limit. The
cap defaults to twice the configured daily limit. The gateway enforces monthly and sandbox limits
after a raise.

## Preview routes and counts

Use the same preview imp name in `PREVIEW_MODEL_ROUTE`, the broker grant and the counting proxy's
route. With preview counting enabled, the broker restricts the shared model credential to
`/<imp>/**` for that guest, so a preview cannot spend another preview's budget through the grant.
The preview model listener uses the imp name in the path to find the proxy. The listener returns
HTTP `404` for missing or ended previews and refuses the call if the proxy cannot start or answer.
It passes the proxy's budget refusal through.

The counting proxy uses its stored total to enforce the preview's dollar limit. It refuses calls to
unsupported endpoints and calls that name a different model in the request body. With long-prompt
pricing, the proxy counts cache reads and writes toward the prompt length threshold. Above that
threshold, the proxy applies the long-prompt rates to the whole call.

Open the existing count only after the old proxy exits so only one process writes to it at a time.
During an idle sweep, leave the proxy running while it handles a request or streams a reply. Keep
the count through idle stops and guest sleep. When closing a preview, stop taking calls before
removing the proxy and its count. This prevents a late call from starting a replacement during close
and gives a reopened pull request a fresh budget after cleanup.

## Missing usage

Both proxies refuse to forward a call upstream if they cannot read the count or if it is marked
lost. If a reply may have incurred a charge and the gateway lacks complete usage data, the gateway
estimates the charge. If the gateway cannot bound the charge, it marks the count lost. The preview
proxy marks its count lost when it needs usage data and has none. When the proxy can save the mark,
preserve it across restarts so later calls cannot spend against a total known to be short.
