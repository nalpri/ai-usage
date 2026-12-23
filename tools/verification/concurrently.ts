/**
 * Every result in the order of its input, with at most `limit` of them under way. After a failure nothing more is
 * started, and the first one is thrown once what was under way is over: nothing then outlives the call.
 */
export const concurrently = async <Input, Output>(
  inputs: readonly Input[],
  limit: number,
  run: (input: Input) => Promise<Output>,
): Promise<Output[]> => {
  const outputs: Output[] = [];
  const failures: unknown[] = [];
  const waiting = [...inputs.entries()];
  const work = async (): Promise<void> => {
    for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) {
      const [index, input] = next;
      try {
        // One worker does one thing after another: that is the limit.
        outputs[index] = await run(input);
      } catch (error) {
        failures.push(error);
        waiting.length = 0;
      }
    }
  };
  await Promise.all(Array.from({ length: limit }, work));
  if (failures.length > 0) {
    throw failures[0];
  }
  return outputs;
};
