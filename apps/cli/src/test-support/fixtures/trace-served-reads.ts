import { setServedReportReadFaultInjectorForTesting } from '@ai-usage/usage-store/testing';

// Count only the CLI reads. Its foreground engine collects and publishes in another process.
process.env.BUN_OPTIONS = '';
setServedReportReadFaultInjectorForTesting((phase) => {
  process.stderr.write(`served-read:${phase}\n`);
});
