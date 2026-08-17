/**
 * Live market data for real-world-asset valuation, from public sources that need no key.
 *
 * Every figure this package returns was reported by FRED or the BLS and carries the series
 * id, the as-of date, and the URL it came from. There is no bundled sample data, no offline
 * mode, and no default that stands in for a failed fetch: if a source cannot be reached the
 * call throws, because a valuation built on a silently-substituted number is worse than one
 * that did not happen.
 */
export {fetchFredSeries, FRED_SERIES, FRED_METRO_SERIES} from "./fred.ts";
export type {FredSeriesKey, MetroKey} from "./fred.ts";
export {fetchBlsSeries, BLS_SERIES} from "./bls.ts";
export {fetchMarketSnapshot, formatSnapshot} from "./snapshot.ts";
export type {SnapshotOptions} from "./snapshot.ts";
export {FeedError} from "./errors.ts";
export type {MarketInput, MarketSnapshot, Observation, SeriesResult} from "./types.ts";
