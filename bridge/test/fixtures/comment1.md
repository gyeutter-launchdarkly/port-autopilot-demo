**LaunchDarkly updated the plan.**
**Feature flag recommended:** `perks-clip-banner`

**Suggested release:** Once deploy completes, release automatically across 1 environment with the `cart-feature-release` flag release plan.

[Review and approve plan](https://app.launchdarkly.com/review/acme/demo-store/pull/1)

<details>
<summary>Review Details</summary>

### Proposed Feature Flag

| Key | Type | Description | Maintainer |
|-----|------|-------------|------------|
| `perks-clip-banner` | boolean | Shows the Perks offer banner above cart items and enables the offer list and clip endpoints it uses. | PR owner |

**Rationale:** This PR adds a new Clip banner on the cart page and new offer endpoints that write savings into every shopper's cart, with no flag around them. One shared flag lets the banner and clip endpoints ship dark and roll out with the cart guarded release, so a matching or totals problem can be switched off without a redeploy.

### Proposed Release Plan

Flag release plan: `cart-feature-release`

| Order | Environment | Environment release plan |
|------:|-------------|--------------------------|
| 1 | `dev` | `guarded-cart-feature` |

</details>

<details>
<summary>Help</summary>

Reply with:
- `@launchdarkly approve` to create and apply the flag and start a release once this PR is deployed
- `@launchdarkly approve flag` to create the flag now and leave the release for later
- `@launchdarkly refine <changes>` to adjust the plan
- `@launchdarkly replan` to discard this plan and start a fresh analysis of the PR
- `@launchdarkly reject` to decline it
- `@launchdarkly feedback <accurate | inaccurate> <notes>` to tell us whether this analysis was right

</details>

_Claimed by @demo-user · [View conversation](https://app.launchdarkly.com/example)_

---

<sub>Last updated for commit [`db2c468`](https://github.com/acme/demo-store/pull/1/commits/db2c46817e773ec836552f96f97d08ff86b51855).</sub>