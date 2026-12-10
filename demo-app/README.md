# checkout-api

Demo service for the Port × LaunchDarkly Release Autopilot demo. It quotes a cart with a flat
service fee. The demo PR (see `../scripts/open-demo-pr.sh`) adds dynamic fees, which Release Autopilot
wraps in a flag and releases with a guarded rollout.

```sh
npm install
LD_SDK_KEY=sdk-... npm start        # app on :3000
npm run traffic                     # steady traffic from 2,000 shoppers
curl -XPOST localhost:3000/admin/chaos -d '{"on":true}'   # break new code paths
```
