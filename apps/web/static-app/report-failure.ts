/** Only in the pages of the browser tests, which make up their report: no server can fail to give it. */
export const REPORT_FAILURES_KEY = '__AI_USAGE_E2E_REPORT_FAILURES__';

/** Whether the report does not come this time. A test wrote how often before the page opened. */
export const isReportFailing = (): boolean => {
  const left: unknown = Reflect.get(globalThis, REPORT_FAILURES_KEY);
  if (typeof left !== 'number' || left < 1) {
    return false;
  }
  Reflect.set(globalThis, REPORT_FAILURES_KEY, left - 1);
  return true;
};
