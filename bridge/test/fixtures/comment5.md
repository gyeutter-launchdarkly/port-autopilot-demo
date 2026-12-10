Suggested events, not added to this plan: slot-picker-viewed, slot-method-switched (curbside/delivery), slot-selected (value = fee in cents, with demand tier), slots-load-failed, and checkout-completed (value = order total). Add them with ldClient.track() in PickupSlotPicker and CartPage, then create matching metrics in LaunchDarkly to guard the rollout.

**Feature flag recommended:** `demand-based-slot-fees`

**Suggested release:** Once deploy completes, release automatically across 1 environment with the `cart-feature-release` flag release plan.

[Review and approve plan](https://app.launchdarkly.com/review/acme/demo-store/pull/2)

<details>
<summary>Review Details</summary>

### Proposed Feature Flag

| Key | Type | Description | Maintainer |
|-----|------|-------------|------------|
| `demand-based-slot-fees` | boolean | Shows the curbside/delivery slot picker in the cart and prices the pickup fee and order total from slot demand instead of the flat fee. | PR owner |

**Rationale:** This PR adds a new slot picker to the cart and replaces the flat pickup fee and order total with demand-based pricing for every shopper, so one flag shared by the cart UI and the new slots endpoint lets it go out gradually and be turned off if pricing or slot loading misbehaves.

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
- `@launchdarkly claim` to take over before you approve, if you're not the PR author
- `@launchdarkly help` for all commands

</details>

_Claimed by @demo-user · [View conversation](https://app.launchdarkly.com/example)_

---

<sub>Last updated for commit [`490eff8`](https://github.com/acme/demo-store/pull/2/commits/490eff8b61edd3b7ec43dec772373050f3df5433).</sub>