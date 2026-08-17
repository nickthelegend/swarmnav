/**
 * A feed failure, carrying enough context to act on.
 *
 * This package has no fallback mode. When a source is unreachable or answers with something
 * that is not the data asked for, that is an error the caller must decide about — silently
 * substituting a default would turn a live feed into a fabricated one, which defeats the
 * only reason to fetch live data at all.
 */
export class FeedError extends Error {
  readonly source: string;
  readonly seriesId?: string;
  readonly url?: string;
  readonly status?: number;

  constructor(
    message: string,
    context: {source: string; seriesId?: string; url?: string; status?: number; cause?: unknown},
  ) {
    super(message, {cause: context.cause});
    this.name = "FeedError";
    this.source = context.source;
    this.seriesId = context.seriesId;
    this.url = context.url;
    this.status = context.status;
  }
}
