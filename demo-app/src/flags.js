// All feature flag checks in this service go through this module.
// Release Autopilot: wrap new behavior with `await isEnabled('<flag-key>', ctx)`.
import { init } from '@launchdarkly/node-server-sdk';

let client;

export async function startFlags() {
  if (!process.env.LD_SDK_KEY) {
    console.warn('LD_SDK_KEY not set: every flag returns its fallback value');
    return;
  }
  client = init(process.env.LD_SDK_KEY);
  await client.waitForInitialization({ timeout: 10 });
}

/** Context for a shopper. Guarded rollouts bucket on the `user` kind. */
export const userContext = (userKey, attrs = {}) => ({ kind: 'user', key: userKey, ...attrs });

export async function isEnabled(flagKey, context, fallback = false) {
  if (!client) return fallback;
  return client.variation(flagKey, context, fallback);
}

/** Records a metric event. `checkout-error` and `checkout-latency` guard releases. */
export function track(eventKey, context, value) {
  client?.track(eventKey, context, undefined, value);
}

export async function closeFlags() {
  if (client) {
    await client.flush();
    client.close();
  }
}
