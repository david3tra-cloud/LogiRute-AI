export type DeCAEmissionOutcome =
  | { status: "emitted"; message?: string }
  | { status: "failed"; message: string }
  | { status: "pending"; message: string };

export type DeCAEmissionBatchResult = {
  id: string;
  outcome: DeCAEmissionOutcome;
};

export const runDeCAEmissionBatch = async (
  ids: readonly string[],
  emitOne: (id: string) => Promise<DeCAEmissionOutcome>,
): Promise<DeCAEmissionBatchResult[]> => {
  const results: DeCAEmissionBatchResult[] = [];
  for (const id of [...new Set(ids)]) {
    try {
      results.push({ id, outcome: await emitOne(id) });
    } catch (error) {
      results.push({
        id,
        outcome: {
          status: "failed",
          message:
            error instanceof Error
              ? error.message
              : "Error desconocido durante la emisión.",
        },
      });
    }
  }
  return results;
};
