interface ImportMetaEnv {
  /**
   * What these pages show. The build writes it in the place of the name (`vite.static.config.ts`), so nothing in a browser
   * changes it, and the pages of the application have nothing that makes up a report.
   */
  readonly RUNTIME_MODE: 'demo' | 'e2e' | 'live';
}
