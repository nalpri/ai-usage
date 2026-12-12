/**
 * 1 when a session row or model segment leaves a price measurement partial, else 0. ADR 0018 keeps one
 * price measurement: an unknown price is partial only when there are tokens to price, as report-core's
 * `segmentCostKnown` says. A session without token counters (one known only from prompt history) has no
 * tokens to price, so it leaves no price measurement partial; ADR 0118 names it beside the total instead. Every
 * aggregate the pure engine measures through `usageRowApiPriceMeasurement` reads this one fragment, the Overview
 * and Breakdown aggregates and the Sessions campaign sort alike (its own module: the two query modules import
 * each other's neighbours, and the sort's statements are built when its module loads).
 * `qualifier` is the table alias with its dot (`'segments.'`), or empty when the columns are unambiguous.
 */
export const partialPriceSql = (qualifier = ''): string =>
  `(CASE WHEN ${qualifier}cost_known = 0 AND ${qualifier}tok_cr + ${qualifier}tok_cw + ${qualifier}tok_in + ${qualifier}tok_out <> 0 THEN 1 ELSE 0 END)`;
