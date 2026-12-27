'use strict';
// D04: a delayed provisioning retry may use the trusted original registration
// timestamp, but never a future, non-integer or missing value. Unknown input
// falls back to the current time; this helper does not grant an extension.
function originalRegistrationTime(value, now) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 && n <= now ? n : now;
}
module.exports = { originalRegistrationTime };
