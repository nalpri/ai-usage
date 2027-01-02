/** Sessions of a report with the counters that a history gives them. */

const tokensOf = ({ cacheRead, cacheWrite, input, output }) => ({
  tokCr: cacheRead,
  tokCw: cacheWrite,
  tokIn: input,
  tokOut: output,
});
const NO_TOKENS = { cacheRead: 0, cacheWrite: 0, input: 0, output: 0 };

/**
 * The models of a history: the ones that share its work, or two of which nobody knows who did what. A history gives them in
 * the order of their names, and a report in any.
 */
const modelsOf = (modelSegments) => {
  if (modelSegments === null) {
    return { model: 'one', models: ['one', 'other'] };
  }
  const [first, ...others] = modelSegments.toReversed();
  if (others.length === 0) {
    return { model: first?.model ?? 'unknown' };
  }
  const segments = [first, ...others];
  return {
    model: first.model,
    modelSegments: segments.map(({ model, tokens }) => ({
      costApprox: 0,
      costKnown: true,
      model,
      ...tokensOf(tokens),
    })),
    models: segments.map(({ model }) => model),
  };
};

/** `template` is a Session as `makeSessions` gives it, whose counters are replaced by the ones of the history. */
export const reportedAs = ({ calls, durationMs, modelSegments, partial, tokens, tools, turns }, template) => {
  const { model, modelSegments: segments, models, partial: wasPartial, usageUnavailable, ...session } = template;
  return {
    ...session,
    calls,
    costActual: null,
    costApprox: 0,
    costKnown: true,
    durationMs,
    ...modelsOf(modelSegments),
    ...(partial ? { partial } : {}),
    ...tokensOf(tokens ?? NO_TOKENS),
    tools,
    turns,
    ...(tokens === null ? { usageUnavailable: true } : {}),
  };
};
