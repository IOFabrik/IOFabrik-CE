// Match Go's per-revision viewer limit. Keep the parser's XML node and depth guards.
export const plcParserOptions = { resourceLimits: { maxSourceBytes: 150_000_000 } } as const;
