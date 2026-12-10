**Plan applied.** LaunchDarkly created `perks-clip-banner` and wrapped the changes in this PR. Reply `@launchdarkly revert` to undo.

Created the perks-clip-banner flag (off) and gated the cart banner and both offer endpoints behind it, so the feature ships dark. The cart-feature-release plan will release it in dev once the PR merges and the flag is first evaluated.

### Created Feature Flags

| Key | Description |
|-----|-------------|
| [`perks-clip-banner`](https://app.launchdarkly.com/example) | Shows the Perks offer banner above cart items and enables the offer list and clip endpoints it uses. |

### Created Release Configurations

| Name | ID |
|------|----|
| [cart-feature-release](https://app.launchdarkly.com/example) | `8b30cfaa-7c80-48dd-a22a-7b7180618e0f` |

_Claimed by @demo-user · [View conversation](https://app.launchdarkly.com/example)_