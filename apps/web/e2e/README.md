# Browser tests

`playwright.config.ts` and `playwright.work-pagination.config.ts` open the static pages, which the Rust server gives in
production. They build them first, then start [`web-server.ts`](web-server.ts). The other configurations have a server
of their own.

| Part | What it is |
| --- | --- |
| The pages | `static-app/build.ts --e2e`. They make up their report in the browser, and ask the server for everything else through the generated client, as in production. No other build can hold what is there for tests (`vite-test-modules.ts`), and `ai-usage-web` refuses these pages. |
| The server | `web-server.ts`. It gives the pages as `ai-usage-web` does, and answers the API from [`fixtures/`](fixtures). All tests of a run share its state. |
| One part of a page alone | Each `src/lib/**/*.e2e-fixture.ts` and `*.browser-fixture.ts` is at `/_app/tests/<name>.js`. |
| The demo | A context with the header `x-ai-usage-sveltekit-mode: demo` gets the pages of `static-app/build.ts --demo`. |

`web-server.test.ts` asks the server for every operation with the client of the pages. That client takes no member that
it does not know and misses none that it does, so it tells when a fixture is not what the API describes.

## Answer a page from a spec

[`web-api.ts`](web-api.ts) has what it takes. An operation is named as in the contract, `quota/history`:

```ts
await page.route(apiRoute('quota/history'), (route) => route.fulfill(answered(history)));
await page.route(apiRoute('quota/history'), (route) =>
  route.fulfill(refused('quota/history', { code: 'Unavailable', message: 'Not now.' })),
);
const outage = await refuseUntilReleased(page, 'sync/fleet', { code: 'Unavailable', message: 'Not now.' });
const asked = askedIn(route.request());
```

Each call is a POST with its question in the body, so a pattern has no `?*` and a question is never in the address.
`refused` gives the status that the operation has for the code, and throws for a code that it never refuses with.

## Move a spec from the server of the TypeScript application

| There | Here |
| --- | --- |
| `**/rpc/sync/fleet?*`, `/rpc/sync/fleet` | `apiRoute('sync/fleet')`, `apiPath('sync/fleet')` |
| `encodeRpcResponseBody(x)` in a `route.fulfill` | `answered(x)` |
| A failure of 503 with `x-ai-usage-expected-error` | `refused(operation, …)`, which marks itself as expected |
| `decodeRpcResponseBody(await response.text())` | `await response.json()` |
| The question read from the address | `askedIn(request)` |
| `/src/lib/…/session-anchor.e2e-fixture.ts` | `/_app/tests/session-anchor.js` |
| `/src/lib/…/part.svelte`, which a page loads late | `await builtModuleRoute('src/lib/…/part.svelte')`, from `built-module.ts` |
| `x-ai-usage-sveltekit-quota-error: once` | Refuse the first `quota/history`. It is the one the page opens with. |
| `x-ai-usage-sveltekit-error: once` | `failReportOpenings(page, 1)`, with the same words on the error page |
| `/skills/projects/project%2Fopaque` | `/skills/projects/%2Ffixture%2Fprojects%2Fopaque-project-source` |
| `__data.json`, and what it held back | The operations that the page asks as it opens or is led to |
| A page without JavaScript | What the reader sees until the answer is there: hold the answer |

- A pattern of the other server never matches here, so a test can pass and see nothing. `rpc`, `__data.json`,
  `/src/lib/` in an address and `sveltekit-` name what is left to move in a file. An import from `../src/lib/` may stay.
- The page reads its opening answers itself. Where the other server had them in the document, a trace has one more
  request for each, and a `page.route` answers the first one too.
- "The server gave an answer this page does not understand (.a.b: expected …)" is the client, about an answer that a
  spec made up. It names the member.
- The first event of the sources refreshes what a collection writes, as a publication does, so the page asks for it again.
  A test that counts requests answers `/api/source-control` with an empty stream.
- The pictures of `visual-regression.spec.ts` and `compact-review.spec.ts` are those of the Chromium that Playwright
  installs, as in the CI. A later Chrome draws the same words some pixels off, and has another name for
  `justify-content: flex-end`. Give `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` the version of Playwright before a picture is
  called wrong.
- An expectation stays as it is. When a page behaves in another way than before, that is a finding about the page.

Run one file, or one test:

```sh
bun run --cwd apps/web test:e2e sources.spec.ts -g 'refused enable'
```
