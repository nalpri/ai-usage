import { parseModelIdentity } from './model-identity';
import type { Rates } from './types';

export interface PricingContext {
  /** Session/request time used for prices with a published validity window. */
  at?: Date | null;
}

/** One leg of a published price schedule. `from: null` is the launch price. */
interface PricePeriod {
  readonly from: string | null;
  /** Time-of-day surcharge: `rates` is the off-peak price while this is set. */
  readonly peak?: { readonly isPeak: (timestamp: number) => boolean; readonly rates: Rates };
  readonly rates: Rates;
}

const UNKNOWN: Rates = { in: 0, out: 0, cr: 0, cw: 0 };
const FREE: Rates = { in: 0, out: 0, cr: 0, cw: 0 };

// Standard first-party pay-as-you-go text-token prices in USD per 1M tokens.
// `cw` is the cache-creation rate when one is published. Otherwise it is the
// ordinary input rate when cache-write tokens are reported separately, or zero
// for providers that explicitly do not bill cache creation tokens.
const PRICING: Readonly<Record<string, Rates>> = {
  // OpenAI. GPT-5.6 and later publish a distinct cache-write price at 1.25x
  // uncached input; earlier families do not, so their `cw` stays the input rate.
  // Requests above 272k input tokens bill at a long-context tier (2x input) that
  // is not represented. Rates checked 2026-10-15.
  // `codex-auto-review` is deliberately absent: it is an internal Codex routing
  // alias with no published API rate, so its cost stays unknown.
  // Standard short-context rates checked 2026-12-13 at
  // https://developers.openai.com/api/docs/pricing (`cw` is the 30-minute write).
  'gpt-6.3-astra': { in: 8, out: 40, cr: 0.4, cw: 10 },
  'gpt-6.2-astra': { in: 8, out: 40, cr: 0.4, cw: 10 },
  'gpt-6.1-terra': { in: 1, out: 5, cr: 0.05, cw: 1.25 },
  'gpt-6.2-sol': { in: 2, out: 10, cr: 0.1, cw: 2.5 },
  // GPT-6.1 Sol: Standard short-context rates checked 2026-10-06 at
  // https://developers.openai.com/api/docs/pricing (cache reads are 0.05x input).
  'gpt-6.1-sol': { in: 2, out: 10, cr: 0.1, cw: 2.5 },
  'gpt-6-astra': { in: 10, out: 50, cr: 1, cw: 12.5 },
  'gpt-6-sol': { in: 2, out: 10, cr: 0.2, cw: 2.5 },
  'gpt-6-luna': { in: 0.1, out: 0.5, cr: 0.01, cw: 0.125 },
  'gpt-5.5-pro': { in: 30, out: 180, cr: 30, cw: 30 },
  'gpt-5.5': { in: 5, out: 30, cr: 0.5, cw: 5 },
  'gpt-5.4-pro': { in: 30, out: 180, cr: 30, cw: 30 },
  'gpt-5.4-mini': { in: 0.75, out: 4.5, cr: 0.075, cw: 0.75 },
  'gpt-5.4-nano': { in: 0.2, out: 1.25, cr: 0.02, cw: 0.2 },
  'gpt-5.4': { in: 2.5, out: 15, cr: 0.25, cw: 2.5 },
  'gpt-5.2-pro': { in: 21, out: 168, cr: 21, cw: 21 },
  'gpt-5.3-codex': { in: 1.75, out: 14, cr: 0.175, cw: 1.75 },
  'gpt-5.2-codex': { in: 1.75, out: 14, cr: 0.175, cw: 1.75 },
  'gpt-5.2': { in: 1.75, out: 14, cr: 0.175, cw: 1.75 },
  'gpt-5.1-codex': { in: 1.25, out: 10, cr: 0.125, cw: 1.25 },
  'gpt-5.1': { in: 1.25, out: 10, cr: 0.125, cw: 1.25 },
  'gpt-5-pro': { in: 15, out: 120, cr: 15, cw: 15 },
  'gpt-5-codex': { in: 1.25, out: 10, cr: 0.125, cw: 1.25 },
  'gpt-5-mini': { in: 0.25, out: 2, cr: 0.025, cw: 0.25 },
  'gpt-5-nano': { in: 0.05, out: 0.4, cr: 0.005, cw: 0.05 },
  'gpt-5': { in: 1.25, out: 10, cr: 0.125, cw: 1.25 },
  'o3-pro': { in: 20, out: 80, cr: 20, cw: 20 },
  o3: { in: 2, out: 8, cr: 0.5, cw: 2 },
  'o4-mini': { in: 1.1, out: 4.4, cr: 0.275, cw: 1.1 },
  'o3-mini': { in: 1.1, out: 4.4, cr: 0.55, cw: 1.1 },
  'gpt-4.1-mini': { in: 0.4, out: 1.6, cr: 0.1, cw: 0.4 },
  'gpt-4.1-nano': { in: 0.1, out: 0.4, cr: 0.025, cw: 0.1 },
  'gpt-4.1': { in: 2, out: 8, cr: 0.5, cw: 2 },
  'gpt-4o-mini': { in: 0.15, out: 0.6, cr: 0.075, cw: 0.15 },
  'gpt-4o': { in: 2.5, out: 10, cr: 1.25, cw: 2.5 },

  // Anthropic. Cache reads are 0.1x base input, except on Fable and
  // Mythos 5.1 and 5.2 (0.025x) and Opus 5.5 and Sonnet 5.5 (0.05x). `cw` is the
  // 5-minute write price; the 1-hour write price (2x input) and fast mode are
  // not represented.
  'claude-fable-5-2': { in: 8, out: 40, cr: 0.2, cw: 10 },
  'claude-mythos-5-2': { in: 8, out: 40, cr: 0.2, cw: 10 },
  'claude-fable-5-1': { in: 10, out: 50, cr: 0.25, cw: 12.5 },
  'claude-mythos-5-1': { in: 10, out: 50, cr: 0.25, cw: 12.5 },
  'claude-fable-5': { in: 10, out: 50, cr: 1, cw: 12.5 },
  'claude-mythos-5': { in: 10, out: 50, cr: 1, cw: 12.5 },
  'claude-opus-5-5': { in: 4, out: 20, cr: 0.2, cw: 5 },
  'claude-opus-5': { in: 5, out: 25, cr: 0.5, cw: 6.25 },
  'claude-opus-4-8': { in: 5, out: 25, cr: 0.5, cw: 6.25 },
  'claude-opus-4-7': { in: 5, out: 25, cr: 0.5, cw: 6.25 },
  'claude-opus-4-6': { in: 5, out: 25, cr: 0.5, cw: 6.25 },
  'claude-opus-4-5': { in: 5, out: 25, cr: 0.5, cw: 6.25 },
  'claude-opus-4-1': { in: 15, out: 75, cr: 1.5, cw: 18.75 },
  'claude-opus-4': { in: 15, out: 75, cr: 1.5, cw: 18.75 },
  // Sonnet 5.5 and Haiku 5.5: checked 2026-10-15 at
  // https://platform.claude.com/docs/en/about-claude/pricing.
  'claude-sonnet-5-5': { in: 2, out: 10, cr: 0.1, cw: 2.5 },
  'claude-sonnet-5': { in: 2, out: 10, cr: 0.2, cw: 2.5 },
  'claude-sonnet-4-6': { in: 3, out: 15, cr: 0.3, cw: 3.75 },
  'claude-sonnet-4-5': { in: 3, out: 15, cr: 0.3, cw: 3.75 },
  'claude-sonnet-4': { in: 3, out: 15, cr: 0.3, cw: 3.75 },
  // Haiku 5.5 bills prompts over 100k tokens at 5x; only the short-prompt tier
  // is represented because rows aggregate many requests.
  'claude-haiku-5-5': { in: 0.1, out: 0.5, cr: 0.01, cw: 0.125 },
  'claude-haiku-4-5': { in: 1, out: 5, cr: 0.1, cw: 1.25 },
  'claude-haiku-3-5': { in: 0.8, out: 4, cr: 0.08, cw: 1 },

  // Z.AI / GLM text
  'glm-5.3-flashx': { in: 0.37, out: 1.25, cr: 0.075, cw: 0 },
  'glm-5.3-flash': { in: 0.15, out: 0.5, cr: 0.03, cw: 0 },
  'glm-5.4': { in: 1.4, out: 4.4, cr: 0.26, cw: 0 },
  'glm-5.3': { in: 1.4, out: 4.4, cr: 0.26, cw: 0 },
  'glm-5.2': { in: 1.4, out: 4.4, cr: 0.26, cw: 0 },
  'glm-5.1': { in: 1.4, out: 4.4, cr: 0.26, cw: 0 },
  'glm-5-turbo': { in: 1.2, out: 4, cr: 0.24, cw: 0 },
  'glm-5': { in: 1, out: 3.2, cr: 0.2, cw: 0 },
  'glm-4.7-flashx': { in: 0.07, out: 0.4, cr: 0.01, cw: 0 },
  'glm-4.7-flash': FREE,
  'glm-4.7': { in: 0.6, out: 2.2, cr: 0.11, cw: 0 },
  'glm-4.6': { in: 0.6, out: 2.2, cr: 0.11, cw: 0 },
  'glm-4.5-airx': { in: 1.1, out: 4.5, cr: 0.22, cw: 0 },
  'glm-4.5-air': { in: 0.2, out: 1.1, cr: 0.03, cw: 0 },
  'glm-4.5-flash': FREE,
  'glm-4.5-x': { in: 2.2, out: 8.9, cr: 0.45, cw: 0 },
  'glm-4.5': { in: 0.6, out: 2.2, cr: 0.11, cw: 0 },
  'glm-4-32b-0414-128k': { in: 0.1, out: 0.1, cr: 0, cw: 0 },

  // Z.AI / GLM vision-language
  'glm-5v-turbo': { in: 1.2, out: 4, cr: 0.24, cw: 0 },
  'glm-4.6v-flashx': { in: 0.04, out: 0.4, cr: 0.004, cw: 0 },
  'glm-4.6v-flash': FREE,
  'glm-4.6v': { in: 0.3, out: 0.9, cr: 0.05, cw: 0 },
  'glm-4.5v': { in: 0.6, out: 1.8, cr: 0.11, cw: 0 },
  'glm-ocr': { in: 0.03, out: 0.03, cr: 0, cw: 0 },

  // Google Gemini Developer API. Context-cache storage is not included, and the
  // above-200k long-context tier is not represented.
  'gemini-3.5-flash-lite': { in: 0.3, out: 2.5, cr: 0.03, cw: 0.3 },
  'gemini-3.5-flash': { in: 1.5, out: 9, cr: 0.15, cw: 1.5 },
  'gemini-3.1-flash-lite': { in: 0.25, out: 1.5, cr: 0.025, cw: 0.25 },
  'gemini-3.1-pro': { in: 2, out: 12, cr: 0.2, cw: 2 },
  'gemini-3-flash-preview': { in: 0.5, out: 3, cr: 0.05, cw: 0.5 },
  'gemini-3-pro': { in: 2, out: 12, cr: 0.2, cw: 2 },
  'gemini-2.5-flash': { in: 0.3, out: 2.5, cr: 0.03, cw: 0.3 },
  'gemini-2.5-flash-lite': { in: 0.1, out: 0.4, cr: 0.01, cw: 0.1 },

  // xAI. The above-200k long-context tier is not represented.
  'grok-4.7': { in: 2, out: 6, cr: 0.5, cw: 2 },
  'grok-4.6': { in: 2, out: 6, cr: 0.5, cw: 2 },
  'grok-4.5': { in: 2, out: 6, cr: 0.3, cw: 2 },
  'grok-4.3': { in: 1.25, out: 2.5, cr: 0.2, cw: 1.25 },
  'grok-4.20': { in: 1.25, out: 2.5, cr: 0.2, cw: 1.25 },
  'grok-build-0.1': { in: 1, out: 2, cr: 0.2, cw: 1 },
  'grok-code-fast-1': { in: 0.2, out: 1.5, cr: 0.02, cw: 0.2 },

  // Cursor first-party models. Only the current generation is published; the
  // retired Composer 1, 1.5, and 2 rates are no longer first-party sourceable.
  // Fast is a separately priced tier, so it needs its own exact key — the
  // identity parser would otherwise strip `-fast` down to the standard tier.
  'composer-2.5-fast': { in: 3, out: 15, cr: 0.5, cw: 3 },
  'composer-2.5': { in: 0.5, out: 2.5, cr: 0.2, cw: 0.5 },

  // Moonshot AI / Kimi. The K3 family publishes a distinct 5-minute cache-write price.
  'kimi-k3.1-pro': { in: 2, out: 10, cr: 0.2, cw: 2 },
  'kimi-k3.1-pro-highspeed': { in: 4, out: 20, cr: 0.2, cw: 4 },
  'kimi-k3': { in: 3, out: 15, cr: 0.3, cw: 3 },
  'kimi-k2.7-code-highspeed': { in: 1.9, out: 8, cr: 0.38, cw: 1.9 },
  'kimi-k2.7-code': { in: 0.95, out: 4, cr: 0.19, cw: 0.95 },
  'kimi-k2.6': { in: 0.95, out: 4, cr: 0.16, cw: 0.95 },
  'kimi-k2.5': { in: 0.6, out: 3, cr: 0.1, cw: 0.6 },
  'moonshot-v1-8k': { in: 0.2, out: 2, cr: 0, cw: 0.2 },
  'moonshot-v1-32k': { in: 1, out: 3, cr: 0, cw: 1 },
  'moonshot-v1-128k': { in: 2, out: 5, cr: 0, cw: 2 },

  // Alibaba Qwen (Model Studio international). List prices; limited-time
  // discounts are not represented. Qwen 3.8 cache rates are estimates using the general
  // explicit-cache ratios (0.1x read, 1.25x write). Alibaba lists exceptions
  // for these models without publishing all regional rates.
  'qwen3.8-max': { in: 2, out: 6, cr: 0.2, cw: 2.5 },
  'qwen3.8-flash': { in: 0.15, out: 0.47, cr: 0.015, cw: 0.1875 },
  'qwen3.7-max': { in: 2.5, out: 7.5, cr: 0.25, cw: 3.125 },
  'qwen3.7-plus': { in: 0.4, out: 1.6, cr: 0.04, cw: 0.5 },

  // MiniMax
  'minimax-m4': { in: 0.8, out: 3.1, cr: 0.05, cw: 0.8 },
  'minimax-m3.1-flash': { in: 0.15, out: 0.6, cr: 0.015, cw: 0.15 },
  'minimax-m3': { in: 0.3, out: 1.2, cr: 0.06, cw: 0.3 },
  'minimax-m2.7-highspeed': { in: 0.6, out: 2.4, cr: 0.06, cw: 0.375 },
  'minimax-m2.7': { in: 0.3, out: 1.2, cr: 0.06, cw: 0.375 },
  'minimax-m2.5-highspeed': { in: 0.6, out: 2.4, cr: 0.03, cw: 0.375 },
  'minimax-m2.5': { in: 0.3, out: 1.2, cr: 0.03, cw: 0.375 },
  'minimax-m2.1-highspeed': { in: 0.6, out: 2.4, cr: 0.03, cw: 0.375 },
  'minimax-m2.1': { in: 0.3, out: 1.2, cr: 0.03, cw: 0.375 },
  'minimax-m2': { in: 0.3, out: 1.2, cr: 0.03, cw: 0.375 },
};

// DeepSeek peak hours: 01:00-04:00 and 06:00-10:00 UTC, Monday to Friday.
// Chinese public holidays are off-peak but not modeled, so they price as peak.
const isDeepSeekPeak = (timestamp: number): boolean => {
  const at = new Date(timestamp);
  const day = at.getUTCDay();
  const hour = at.getUTCHours();
  return day >= 1 && day <= 5 && ((hour >= 1 && hour < 4) || (hour >= 6 && hour < 10));
};

const DEEPSEEK_PEAK_PRICING_FROM = '2026-08-16T16:00:00.000Z';

// DeepSeek-V4.1-Flash, served as `deepseek-flash` and, since its retirement,
// behind the legacy `deepseek-v4-flash` name. DeepSeek bills no cache writes
// separately, so `cw` is the input rate.
const DEEPSEEK_V4_1_FLASH_PERIOD: PricePeriod = {
  from: '2026-09-10T04:00:00.000Z',
  rates: { in: 0.15, out: 0.6, cr: 0.003, cw: 0.15 },
  peak: { isPeak: isDeepSeekPeak, rates: { in: 0.3, out: 1.2, cr: 0.006, cw: 0.3 } },
};

const GEMINI_FLASH_LAUNCH_SCHEDULE: readonly PricePeriod[] = [
  { from: null, rates: { in: 0.75, out: 3.75, cr: 0.075, cw: 0.75 } },
  { from: '2027-01-01T00:00:00.000Z', rates: { in: 1.5, out: 7.5, cr: 0.15, cw: 1.5 } },
];

// https://ai.google.dev/gemini-api/docs/changelog (December 1 and 11, 2026).
// Cache writes cost 1.25x input from January 12 on all Gemini 4 models.
const gemini4Schedule = (rates: Rates, from: string | null = null): readonly PricePeriod[] => [
  { from, rates },
  { from: '2027-01-12T00:00:00.000Z', rates: { ...rates, cw: rates.in * 1.25 } },
];

const GEMINI_ARGON_CARBON_SCHEDULE: readonly PricePeriod[] = [
  { from: null, rates: { in: 2, out: 10, cr: 0.1, cw: 2 } },
  ...gemini4Schedule({ in: 4, out: 20, cr: 0.2, cw: 4 }, '2026-12-01T00:00:00.000Z'),
];

// Models whose published price changes on a dated boundary. Periods are ordered
// oldest first; a session is priced with the last period in effect at its time,
// so historical rows keep the rate they were actually billed at.
const PRICE_SCHEDULES: Readonly<Record<string, readonly PricePeriod[]>> = {
  'gemini-4-argon': GEMINI_ARGON_CARBON_SCHEDULE,
  'gemini-4-carbon': GEMINI_ARGON_CARBON_SCHEDULE,
  'gemini-4-neon': gemini4Schedule({ in: 3, out: 15, cr: 0.15, cw: 3 }),
  'gemini-4-hydrogen': gemini4Schedule({ in: 1.5, out: 7.5, cr: 0.075, cw: 1.5 }),
  // Cut on 2026-08-21, promised held at least through 2026-11-21.
  'gpt-5.6-sol': [
    { from: null, rates: { in: 5, out: 30, cr: 0.5, cw: 6.25 } },
    { from: '2026-08-21T00:00:00.000Z', rates: { in: 4, out: 20, cr: 0.4, cw: 5 } },
  ],
  'gpt-5.6-terra': [
    { from: null, rates: { in: 2.5, out: 15, cr: 0.25, cw: 3.125 } },
    { from: '2026-07-30T00:00:00.000Z', rates: { in: 2, out: 12, cr: 0.2, cw: 2.5 } },
  ],
  'gpt-5.6-luna': [
    { from: null, rates: { in: 1, out: 6, cr: 0.1, cw: 1.25 } },
    { from: '2026-07-30T00:00:00.000Z', rates: { in: 0.2, out: 1.2, cr: 0.02, cw: 0.25 } },
  ],
  'deepseek-v4-flash': [
    { from: null, rates: { in: 0.14, out: 0.28, cr: 0.0028, cw: 0.14 } },
    {
      from: DEEPSEEK_PEAK_PRICING_FROM,
      rates: { in: 0.22, out: 0.66, cr: 0.007, cw: 0.22 },
      peak: { isPeak: isDeepSeekPeak, rates: { in: 0.44, out: 1.32, cr: 0.014, cw: 0.44 } },
    },
    DEEPSEEK_V4_1_FLASH_PERIOD,
  ],
  'deepseek-flash': [DEEPSEEK_V4_1_FLASH_PERIOD],
  'deepseek-v4-pro': [
    { from: null, rates: { in: 0.435, out: 0.87, cr: 0.003_625, cw: 0.435 } },
    {
      from: DEEPSEEK_PEAK_PRICING_FROM,
      rates: { in: 0.66, out: 1.98, cr: 0.022, cw: 0.66 },
      peak: { isPeak: isDeepSeekPeak, rates: { in: 1.32, out: 3.96, cr: 0.044, cw: 1.32 } },
    },
  ],
  // Launch price published through 2026-12-31, standard rate from 2027-01-01.
  // Google routes 2.5 Pro to 3.8 Flash at the target's rates from December 1.
  'gemini-2.5-pro': [
    { from: null, rates: { in: 1.25, out: 10, cr: 0.125, cw: 1.25 } },
    ...GEMINI_FLASH_LAUNCH_SCHEDULE.map((period) => ({ ...period, from: period.from ?? '2026-12-01T00:00:00.000Z' })),
  ],
  'gemini-3.8-flash': GEMINI_FLASH_LAUNCH_SCHEDULE,
  'gemini-3.7-flash': GEMINI_FLASH_LAUNCH_SCHEDULE,
  'gemini-3.6-flash': GEMINI_FLASH_LAUNCH_SCHEDULE,
};

const ALIASES: Readonly<Record<string, string>> = {
  'gpt-5.6': 'gpt-5.6-sol',
  'claude-5.5-opus': 'claude-opus-5-5',
  'claude-opus-5.5': 'claude-opus-5-5',
  'claude-4.8-opus': 'claude-opus-4-8',
  'claude-opus-4.8': 'claude-opus-4-8',
  'claude-4.7-opus': 'claude-opus-4-7',
  'claude-opus-4.7': 'claude-opus-4-7',
  'claude-4.6-opus': 'claude-opus-4-6',
  'claude-opus-4.6': 'claude-opus-4-6',
  'claude-4.5-opus': 'claude-opus-4-5',
  'claude-opus-4.5': 'claude-opus-4-5',
  'claude-4.1-opus': 'claude-opus-4-1',
  'claude-opus-4.1': 'claude-opus-4-1',
  'claude-4-opus': 'claude-opus-4',
  'claude-5.5-sonnet': 'claude-sonnet-5-5',
  'claude-sonnet-5.5': 'claude-sonnet-5-5',
  'claude-4.6-sonnet': 'claude-sonnet-4-6',
  'claude-sonnet-4.6': 'claude-sonnet-4-6',
  'claude-4.5-sonnet': 'claude-sonnet-4-5',
  'claude-sonnet-4.5': 'claude-sonnet-4-5',
  'claude-4-sonnet': 'claude-sonnet-4',
  'claude-5.5-haiku': 'claude-haiku-5-5',
  'claude-haiku-5.5': 'claude-haiku-5-5',
  'claude-4.5-haiku': 'claude-haiku-4-5',
  'claude-haiku-4.5': 'claude-haiku-4-5',
  'claude-3.5-haiku': 'claude-haiku-3-5',
  'claude-haiku-3.5': 'claude-haiku-3-5',
  'claude-fable-5.2': 'claude-fable-5-2',
  'claude-mythos-5.2': 'claude-mythos-5-2',
  'claude-fable-5.1': 'claude-fable-5-1',
  'claude-mythos-5.1': 'claude-mythos-5-1',
  'grok-4.20-0309-reasoning': 'grok-4.20',
  'grok-4.20-0309-non-reasoning': 'grok-4.20',
  'grok-4.20-multi-agent-0309': 'grok-4.20',
  'gemini-3.1-pro-preview-customtools': 'gemini-3.1-pro',
  'gemini-2.5-flash-lite-preview-09-2025': 'gemini-2.5-flash-lite',
  'qwen3.8-max-0902': 'qwen3.8-max',
  'moonshot-v1-8k-vision-preview': 'moonshot-v1-8k',
  'moonshot-v1-32k-vision-preview': 'moonshot-v1-32k',
  'moonshot-v1-128k-vision-preview': 'moonshot-v1-128k',
};

const OPENAI_SNAPSHOT_SUFFIX = /-20\d{2}-\d{2}-\d{2}$/;
const CLAUDE_SNAPSHOT_SUFFIX = /-20\d{6}$/;
const DEEPSEEK_COMPATIBILITY_ALIASES_END_AT = Date.parse('2026-07-24T15:59:00.000Z');

// OpenCode Zen publishes a rotating free catalogue at $0 input and $0 output.
// Membership is carried in the model id itself rather than in a stable list.
const OPENCODE_PROVIDER_PREFIXES = new Set(['opencode', 'opencode-go']);
const OPENCODE_FREE_TIER_SUFFIX = '-free';

const resolveDirectPricingId = (candidate: string): string | null => {
  const aliased = ALIASES[candidate] ?? candidate;
  return PRICING[aliased] || PRICE_SCHEDULES[aliased] ? aliased : null;
};

const resolvePricingId = (model: string): string | null => {
  const identity = parseModelIdentity(model);
  const candidates = [identity.canonicalId, identity.baseId];

  for (const candidate of candidates) {
    const directId = resolveDirectPricingId(candidate);
    if (directId) {
      return directId;
    }

    const withoutSnapshot = candidate.replace(OPENAI_SNAPSHOT_SUFFIX, '').replace(CLAUDE_SNAPSHOT_SUFFIX, '');
    const snapshotId = resolveDirectPricingId(withoutSnapshot);
    if (snapshotId) {
      return snapshotId;
    }
  }

  return null;
};

const timestampFor = (context?: PricingContext): number => {
  const timestamp = context?.at?.getTime();
  return timestamp !== undefined && Number.isFinite(timestamp) ? timestamp : Date.now();
};

const ratesInEffect = (periods: readonly PricePeriod[], timestamp: number): Rates | null => {
  let current: PricePeriod | null = null;

  for (const period of periods) {
    if (period.from === null || Date.parse(period.from) <= timestamp) {
      current = period;
    }
  }

  if (!current) {
    return null;
  }
  return current.peak?.isPeak(timestamp) ? current.peak.rates : current.rates;
};

export const priceFor = (model: string, context?: PricingContext): { rates: Rates; known: boolean } => {
  const identity = parseModelIdentity(model);
  const timestamp = timestampFor(context);

  if (identity.baseId === 'deepseek-chat' || identity.baseId === 'deepseek-reasoner') {
    if (timestamp < DEEPSEEK_COMPATIBILITY_ALIASES_END_AT) {
      const flash = PRICE_SCHEDULES['deepseek-v4-flash'];
      return { rates: (flash && ratesInEffect(flash, timestamp)) ?? UNKNOWN, known: true };
    }
    return { rates: UNKNOWN, known: false };
  }

  if (
    identity.providerPrefix !== null &&
    OPENCODE_PROVIDER_PREFIXES.has(identity.providerPrefix) &&
    identity.canonicalId.endsWith(OPENCODE_FREE_TIER_SUFFIX)
  ) {
    return { rates: FREE, known: true };
  }

  const pricingId = resolvePricingId(model);
  if (!pricingId) {
    return { rates: UNKNOWN, known: false };
  }

  const schedule = PRICE_SCHEDULES[pricingId];
  if (schedule) {
    const scheduled = ratesInEffect(schedule, timestamp);
    return scheduled ? { rates: scheduled, known: true } : { rates: UNKNOWN, known: false };
  }

  const rates = PRICING[pricingId];
  return rates ? { rates, known: true } : { rates: UNKNOWN, known: false };
};

export const approxCost = (rates: Rates, tokens: { in: number; out: number; cr: number; cw: number }) =>
  (tokens.in * rates.in + tokens.out * rates.out + tokens.cr * rates.cr + tokens.cw * rates.cw) / 1_000_000;
