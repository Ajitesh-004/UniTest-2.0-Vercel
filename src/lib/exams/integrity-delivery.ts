export async function deliverExamIncident<T>(options: {
  report: () => Promise<T>;
  recover: () => Promise<T | null>;
  wait: (milliseconds: number) => Promise<void>;
  signal: AbortSignal;
  isPermanent: (error: unknown) => boolean;
}) {
  for (const delay of [0, 700, 1_800, 3_500]) {
    if (delay) await options.wait(delay);
    if (options.signal.aborted) return null;
    try {
      return await options.report();
    } catch (error) {
      if (options.signal.aborted) return null;
      try {
        const receipt = await options.recover();
        if (receipt) return receipt;
      } catch {
        // An unavailable receipt does not confirm that submission failed.
      }
      if (options.isPermanent(error)) return null;
    }
  }
  return null;
}
