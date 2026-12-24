import { pathToFileURL } from 'node:url';

/** Prints what the module of an installation configures, as JSON. One that says more than JSON can is refused. */
const [module = ''] = process.argv.slice(2);
// Its path is only known now: it belongs to the application and not to the harness.
const { default: configuration }: { readonly default?: unknown } = await import(pathToFileURL(module).href);
const text = JSON.stringify(configuration);
if (text === undefined || !Bun.deepEquals(JSON.parse(text), configuration, true)) {
  process.stderr.write('The configuration is no plain data.\n');
  process.exit(1);
}
process.stdout.write(text);
