import { utimes } from 'node:fs/promises';
import path from 'node:path';
import { Schema } from 'effect';
import { decodeRecord } from '../decode';
import { digestJson, type JsonValue } from '../digest';
import { VerificationRefusal } from '../refusal';
import { assertCanonicalInstant } from './environment';
import { ToolBehaviour, toolFiles } from './fake-tools';
import { assertRelativePath, type World, writeFixture } from './world';

const FixtureFile = Schema.Struct({
  content: Schema.String,
  /** Modification time as a canonical UTC instant. Histories are ordered and selected by it. */
  modifiedAt: Schema.optionalKey(Schema.String),
});

/** The complete initial state of one scenario. Its digest identifies it in a receipt. */
export const Fixture = Schema.Struct({
  /** Files below the working directory, by relative path. */
  files: Schema.Record(Schema.String, FixtureFile),
  id: Schema.String,
  /** Executables on the only search path the product has. A tool absent here is not installed. */
  tools: Schema.Record(Schema.String, ToolBehaviour),
  version: Schema.Int,
});

export type Fixture = typeof Fixture.Type;

const TOOL_NAME = /^[a-z][a-z0-9-]{0,40}$/;

export const digestFixture = (fixture: Fixture): string => digestJson(fixture as unknown as JsonValue);

/** Every refusal happens here, before a directory exists or a process starts. */
export const decodeFixture = (value: unknown): Fixture => {
  const fixture = decodeRecord(Fixture, value, 'fixture.invalid', 'The fixture');
  for (const [name, behaviour] of Object.entries(fixture.tools)) {
    if (!TOOL_NAME.test(name)) {
      throw new VerificationRefusal('fixture.path-escape', `${JSON.stringify(name)} is not a tool name.`);
    }
    if (behaviour.kind === 'host') {
      throw new VerificationRefusal('provider.real-forbidden', `The fixture asks for the installed ${name}.`);
    }
  }
  for (const [relativePath, { modifiedAt }] of Object.entries(fixture.files)) {
    assertRelativePath(relativePath);
    if (modifiedAt !== undefined) {
      assertCanonicalInstant(modifiedAt);
    }
  }
  return fixture;
};

export const installTool = async (world: World, name: string, behaviour: ToolBehaviour): Promise<void> => {
  for (const [relativePath, { content, mode }] of Object.entries(toolFiles(name, behaviour))) {
    await writeFixture(world.tools, relativePath, content, mode);
  }
};

export const installFixture = async (world: World, fixture: Fixture): Promise<void> => {
  for (const [name, behaviour] of Object.entries(fixture.tools)) {
    await installTool(world, name, behaviour);
  }
  for (const [relativePath, { content, modifiedAt }] of Object.entries(fixture.files)) {
    const target = await writeFixture(world.work, relativePath, content);
    if (modifiedAt !== undefined) {
      await utimes(target, new Date(modifiedAt), new Date(modifiedAt));
    }
  }
};

export const emptyFixture = (id: string): Fixture => ({ files: {}, id, tools: {}, version: 1 });

export const callLogPath = (world: World): string => path.join(world.effects, 'calls.ndjson');
