// Case 1: used only by the fast pass.
// eslint-disable-next-line prefer-const -- case 1
let fastOnly = 1;

// Case 2: used only by the typed pass.
// eslint-disable-next-line no-var -- case 2
var typedOnly = 2;

/* eslint-disable prefer-const, no-var -- case 3: both used */
let both = 3;
var bothToo = 3;
/* eslint-enable prefer-const, no-var -- case 3 */

// Case 4: used by neither pass.
// eslint-disable-next-line prefer-const, no-var -- case 4
export const neither = 4;

// Case 5: fast rule used, typed rule unused.
// eslint-disable-next-line prefer-const, no-var -- case 5
let partial = 5;

export { both, bothToo, fastOnly, partial, typedOnly };
