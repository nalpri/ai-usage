/** A small description, whose parts a test may replace. */
export interface DocumentParts {
  readonly answer?: unknown;
  readonly operations?: Readonly<Record<string, unknown>>;
  readonly request?: unknown;
  readonly responses?: Readonly<Record<string, unknown>>;
  readonly schemas?: Readonly<Record<string, unknown>>;
  readonly version?: string;
}

export const response = (schema: unknown) => ({
  content: { 'application/json': { schema } },
  description: 'The answer.',
});

const refusal = response({
  additionalProperties: false,
  properties: { error: { type: 'string' } },
  required: ['error'],
  type: 'object',
});

export const operation = (id: string, { answer, request, responses }: DocumentParts) => ({
  post: {
    operationId: id,
    requestBody: { content: { 'application/json': { schema: request ?? { type: 'null' } } }, required: true },
    responses: {
      200: response(answer ?? { type: 'null' }),
      404: { $ref: '#/components/responses/Refused404' },
      ...responses,
    },
    summary: 'Asks for a thing.',
  },
});

export const documentOf = (parts: DocumentParts): unknown => ({
  components: { responses: { Refused404: refusal }, schemas: parts.schemas ?? {} },
  info: { title: 'Test', version: parts.version ?? '1.0.0' },
  openapi: '3.1.0',
  paths: { '/api/v1/thing/ask': operation('thing.ask', parts), ...parts.operations },
});

export const objectOf = (properties: Readonly<Record<string, unknown>>, required = Object.keys(properties)) => ({
  additionalProperties: false,
  properties,
  required,
  type: 'object',
});
