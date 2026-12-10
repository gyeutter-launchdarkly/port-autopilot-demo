# LaunchDarkly flagging guidance for checkout-api

Port maintains this file from the service catalog (tier1, owner: payments team). Change the service in Port, not here.

## Release posture

Conservative. This is a tier-1, customer-facing checkout service. Recommend a flag for any change to pricing, fees, totals or checkout responses.

## Flag SDK usage

We evaluate flags only through the wrapper in `src/flags.js`: `await isEnabled('<flag-key>', ctx)`. Request handlers build the context with `userContext(userKey)` in `src/server.js` and should pass it into new code paths. Guard releases with the `checkout-error` and `checkout-latency` metrics, which `src/server.js` already tracks.

## Excluded paths

Do not recommend flags for `src/chaos.js`, `src/traffic.js` or `/admin/*` routes. They are demo tooling.

## Environments

Our environment is `production`.

## Flag naming

Kebab-case keys that describe the behavior, for example `dynamic-service-fee`. Boolean flags.
