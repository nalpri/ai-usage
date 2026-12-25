import { utimes } from 'node:fs/promises';
import { Schema } from 'effect';
import { decodeRecord } from '../decode';
import { digestJson, type JsonValue } from '../digest';
import { VerificationRefusal } from '../refusal';
import { assertCanonicalInstant } from './environment';
import { ToolBehaviour, toolFiles } from './fake-tools';
import { assertRelativePath, type World, writeFixture } from './world';

const FixtureFile = Schema.Struct({
  /** Added at the end of the file that is there, which stays the same file, as a program that keeps it open does. */
  appended: Schema.optionalKey(Schema.Literal(true)),
  content: Schema.String,
  /** How `content` spells bytes that are no text. */
  encoding: Schema.optionalKey(Schema.Literal('base64')),
  /** The identifiers in such bytes. They are given with the rest, where a text would show them, and not drawn. */
  identifiers: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Modification time as a canonical UTC instant. Histories are ordered and selected by it. */
  modifiedAt: Schema.optionalKey(Schema.String),
});

const Files = Schema.Record(Schema.String, FixtureFile);

/** The complete initial state of one scenario. Its digest identifies it in a receipt. */
export const Fixture = Schema.Struct({
  /** Files below the working directory, by relative path. */
  files: Files,
  id: Schema.String,
  /** Executables on the only search path the product has. A tool absent here is not installed. */
  tools: Schema.Record(Schema.String, ToolBehaviour),
  version: Schema.Int,
});

export type Fixture = typeof Fixture.Type;

const TOOL_NAME = /^[a-z][a-z0-9-]{0,40}$/;

export const digestFixture = (fixture: Fixture): string => digestJson(fixture as unknown as JsonValue);

/** Refuses a path that leaves the working directory, and a modification time that is not a canonical instant. */
export const decodeFiles = (value: unknown): Fixture['files'] => {
  const files = decodeRecord(Files, value, 'fixture.invalid', 'The fixture files');
  for (const [relativePath, { modifiedAt }] of Object.entries(files)) {
    assertRelativePath(relativePath);
    if (modifiedAt !== undefined) {
      assertCanonicalInstant(modifiedAt);
    }
  }
  return files;
};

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
  if (Object.values(decodeFiles(fixture.files)).some(({ appended }) => appended)) {
    throw new VerificationRefusal('fixture.nothing-to-append', 'The fixture adds to a file before there is one.');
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
  for (const [relativePath, { content, encoding = 'utf8', modifiedAt }] of Object.entries(fixture.files)) {
    const target = await writeFixture(world.work, relativePath, Buffer.from(content, encoding));
    if (modifiedAt !== undefined) {
      await utimes(target, new Date(modifiedAt), new Date(modifiedAt));
    }
  }
};

export const emptyFixture = (id: string): Fixture => ({ files: {}, id, tools: {}, version: 1 });
