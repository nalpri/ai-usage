import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Adapter } from '@sveltejs/kit';
import { contentSecurityPolicyDirectives } from '../sveltekit-content-security-policy.ts';

/**
 * Writes the application as files that any server of this machine can give, for the Rust one:
 *
 * - `client/`: every file a page may ask for, under the path it is asked at, with its Brotli and gzip forms beside it;
 * - `shell.html`: the one document, which every page starts from;
 * - `shell.json`: what the server must know of it ({@link ShellDescription}).
 */

/** Read by `crates/ai-usage-web/src/pages.rs`. */
export interface ShellDescription {
  /** The header that the document goes with. It names the inline scripts of that very document by their hash. */
  readonly contentSecurityPolicy: string;
  /** What only the pages of the demo have. They show made-up data, and the server takes them for nothing else. */
  readonly demo: DemoDescription | null;
  /** The paths that are documents, `/sessions/{rowId}` for instance. */
  readonly documentRoutes: readonly string[];
  /**
   * Only in the pages of the browser tests. The Rust server takes no description with a member that it does not know, so
   * it never gives made-up data as if it were the history of the reader.
   */
  readonly forTestsOnly?: true;
}

export interface DemoDescription {
  /** The pages that a demo leaves out, with everything below each. They lead back to the report. */
  readonly managementPaths: readonly string[];
}

const PARAMETER_PATTERN = /^\[(\w+)\]$/u;
const LITERAL_PATTERN = /^[\w-]+$/u;
const LINE_ENDING = /\r\n?/gu;

export interface RouteSegment {
  readonly content: string;
  readonly dynamic: boolean;
}

/** The path of a page as the server writes it. */
export const documentRoute = (segments: readonly RouteSegment[]): string =>
  `/${segments
    .map(({ content, dynamic }) => {
      const name = dynamic ? PARAMETER_PATTERN.exec(content)?.[1] : undefined;
      if (name !== undefined) {
        return `{${name}}`;
      }
      if (dynamic || !LITERAL_PATTERN.test(content)) {
        throw new Error(`The Rust web server has no form for the route segment ${content}.`);
      }
      return content;
    })
    .join('/')}`;

const headerOf = (scriptHashes: readonly string[]): string =>
  Object.entries(contentSecurityPolicyDirectives)
    .map(([name, sources]) => {
      const hashes = name === 'script-src' ? scriptHashes.map((hash) => `sha256-${hash}`) : [];
      return [name, ...[...sources, ...hashes].map((source) => `'${source}'`)].join(' ');
    })
    .join('; ');

/** A file has no nonce of its own for each answer, so the policy names its inline scripts by what they contain. */
export const contentSecurityPolicyOf = (html: string): string => {
  const scripts: string[] = [];
  let isInline = false;
  new HTMLRewriter()
    .on('script', {
      element: (script) => {
        isInline = !script.hasAttribute('src');
        if (isInline) {
          scripts.push('');
        }
      },
      text: ({ text }) => {
        if (isInline) {
          scripts.push(`${scripts.pop() ?? ''}${text}`);
        }
      },
    })
    .transform(html);
  // A browser turns every line ending into one line feed before it reads the document.
  const hashes = scripts.map((script) =>
    new Bun.CryptoHasher('sha256').update(script.replaceAll(LINE_ENDING, '\n')).digest('base64'),
  );
  return headerOf(hashes);
};

export const staticShellAdapter = ({
  demo,
  isForTests,
  out,
}: {
  readonly demo: DemoDescription | null;
  readonly isForTests: boolean;
  readonly out: string;
}): Adapter => ({
  adapt: async (builder) => {
    const shell = path.join(out, 'shell.html');
    builder.rimraf(out);
    builder.writeClient(path.join(out, 'client'));
    await builder.generateFallback(shell);
    await builder.compress(out);
    const description: ShellDescription = {
      contentSecurityPolicy: contentSecurityPolicyOf(await readFile(shell, 'utf8')),
      demo,
      documentRoutes: builder.routes
        .filter(({ page }) => page.methods.length > 0)
        .map(({ segments }) => documentRoute(segments))
        .sort(),
      ...(isForTests ? { forTestsOnly: true } : {}),
    };
    await writeFile(path.join(out, 'shell.json'), `${JSON.stringify(description, null, 2)}\n`);
  },
  name: 'ai-usage-static-shell',
});
