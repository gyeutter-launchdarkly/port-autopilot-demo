**Plan applied.** LaunchDarkly created `demand-based-slot-fees` and wrapped the changes in this PR. Reply `@launchdarkly revert` to undo.

Created demand-based-slot-fees (off) and wired it into the cart page and the slots endpoint, so shoppers keep the flat fee until it is on. Also added the five slot and checkout tracking events with metrics (reusing the existing checkout-completed metric) and recorded the cart-feature-release release, which starts in dev when the PR merges.

### Created Feature Flags

| Key | Description |
|-----|-------------|
| [`demand-based-slot-fees`](https://app.launchdarkly.com/example) | Shows the curbside/delivery slot picker in the cart and prices the pickup fee and order total from slot demand instead of the flat fee. |

### Created Release Configurations

| Name | ID |
|------|----|
| [cart-feature-release](https://app.launchdarkly.com/example) | `03d49abe-f4c0-4ee8-89eb-d07b134bb0b1` |

_Claimed by @demo-user · [View conversation](https://app.launchdarkly.com/example)_