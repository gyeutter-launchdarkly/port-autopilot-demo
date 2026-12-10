// Demo-only fault injection. POST /admin/chaos {"on":true} makes new code paths fail,
// so the guarded rollout sees a regression. It never affects the flat-pricing path.
let on = process.env.CHAOS === '1';
export const chaos = {
  get on() { return on; },
  set(value) { on = Boolean(value); },
  maybeFail(where) {
    if (on && Math.random() < 0.6) throw new Error(`injected failure in ${where}`);
  },
};
