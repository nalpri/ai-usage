// These graphs contain only freshly decoded, bounded records and arrays.
// Validators capture the same objects the caller receives, so all their leaves
// must stay fixed even when a transport shares them with the canonical request.
const freezeOwnedFields = (value: object): void => {
  if (Object.isFrozen(value)) {
    return;
  }
  Object.freeze(value);
  for (const field of Object.values(value)) {
    if (typeof field === 'object' && field !== null) {
      freezeOwnedFields(field);
    }
  }
};

export const freezePreparedSearch = <T extends { request: object; transport: object }>(prepared: T): Readonly<T> => {
  freezeOwnedFields(prepared.request);
  freezeOwnedFields(prepared.transport);
  return Object.freeze(prepared);
};
