export const REPORT_LAZY_MODULE_E2E_FAILURE_KEY = '__aiUsageE2ELazyReportModuleFailure';
/** A promise the next E2E module import waits for before it decides (the named failure is read after it). */
export const REPORT_LAZY_MODULE_E2E_HOLD_KEY = '__aiUsageE2ELazyReportModuleHold';

export type ReportLazyModuleTarget = 'breakdown' | 'sessions';

export const importReportLazyModule = async <Module>({
  enabled,
  importModule,
  target,
}: {
  readonly enabled: boolean;
  readonly importModule: () => Promise<Module>;
  readonly target: ReportLazyModuleTarget;
}): Promise<Module> => {
  const hold: unknown = enabled ? Reflect.get(globalThis, REPORT_LAZY_MODULE_E2E_HOLD_KEY) : undefined;
  if (hold instanceof Promise) {
    Reflect.deleteProperty(globalThis, REPORT_LAZY_MODULE_E2E_HOLD_KEY);
    await hold;
  }
  if (enabled && Reflect.get(globalThis, REPORT_LAZY_MODULE_E2E_FAILURE_KEY) === target) {
    Reflect.deleteProperty(globalThis, REPORT_LAZY_MODULE_E2E_FAILURE_KEY);
    throw new Error(`Expected ${target} module failure`);
  }
  return await importModule();
};
