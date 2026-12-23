import type { ProductAction } from '../replay/action';

/** The engine command, with one of its fields changed. */
export const commanding = (action: ProductAction, fields: Readonly<Record<string, boolean>>): ProductAction => {
  if (action.kind !== 'engine-once') {
    throw new Error('Only the engine receives a command.');
  }
  const request = JSON.parse(action.request) as { readonly command: object };
  return { ...action, request: JSON.stringify({ ...request, command: { ...request.command, ...fields } }) };
};
