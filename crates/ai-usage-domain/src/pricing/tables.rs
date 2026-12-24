//! The published prices, in US dollars for a million tokens. All are the standard prices of the first party for text,
//! paid by use.
//!
//! The last number of [`rates`] is the price of writing to the cache where one is published. Otherwise it is the input
//! price when a provider counts these tokens apart, or zero when it says that it does not charge them.

use super::{FREE, Period, Rates, utc};

const fn rates(input: f64, output: f64, cache_read: f64, cache_write: f64) -> Rates {
    Rates {
        input,
        output,
        cache_read,
        cache_write,
    }
}

pub(super) const FIXED: &[(&str, Rates)] = &[
    // OpenAI. GPT-5.6 and later publish a distinct cache-write price at 1.25x
    // uncached input; earlier families do not, so their `cw` stays the input rate.
    // Requests above 272k input tokens bill at a long-context tier (2x input) that
    // is not represented. Rates checked 2026-10-15.
    // `codex-auto-review` is deliberately absent: it is an internal Codex routing
    // alias with no published API rate, so its cost stays unknown.
    // Standard short-context rates checked 2026-12-13 at
    // https://developers.openai.com/api/docs/pricing (`cw` is the 30-minute write).
    ("gpt-6.3-astra", rates(8.0, 40.0, 0.4, 10.0)),
    ("gpt-6.2-astra", rates(8.0, 40.0, 0.4, 10.0)),
    ("gpt-6.1-terra", rates(1.0, 5.0, 0.05, 1.25)),
    ("gpt-6.2-sol", rates(2.0, 10.0, 0.1, 2.5)),
    // GPT-6.1 Sol: Standard short-context rates checked 2026-10-06 at
    // https://developers.openai.com/api/docs/pricing (cache reads are 0.05x input).
    ("gpt-6.1-sol", rates(2.0, 10.0, 0.1, 2.5)),
    ("gpt-6-astra", rates(10.0, 50.0, 1.0, 12.5)),
    ("gpt-6-sol", rates(2.0, 10.0, 0.2, 2.5)),
    ("gpt-6-luna", rates(0.1, 0.5, 0.01, 0.125)),
    ("gpt-5.5-pro", rates(30.0, 180.0, 30.0, 30.0)),
    ("gpt-5.5", rates(5.0, 30.0, 0.5, 5.0)),
    ("gpt-5.4-pro", rates(30.0, 180.0, 30.0, 30.0)),
    ("gpt-5.4-mini", rates(0.75, 4.5, 0.075, 0.75)),
    ("gpt-5.4-nano", rates(0.2, 1.25, 0.02, 0.2)),
    ("gpt-5.4", rates(2.5, 15.0, 0.25, 2.5)),
    ("gpt-5.2-pro", rates(21.0, 168.0, 21.0, 21.0)),
    ("gpt-5.3-codex", rates(1.75, 14.0, 0.175, 1.75)),
    ("gpt-5.2-codex", rates(1.75, 14.0, 0.175, 1.75)),
    ("gpt-5.2", rates(1.75, 14.0, 0.175, 1.75)),
    ("gpt-5.1-codex", rates(1.25, 10.0, 0.125, 1.25)),
    ("gpt-5.1", rates(1.25, 10.0, 0.125, 1.25)),
    ("gpt-5-pro", rates(15.0, 120.0, 15.0, 15.0)),
    ("gpt-5-codex", rates(1.25, 10.0, 0.125, 1.25)),
    ("gpt-5-mini", rates(0.25, 2.0, 0.025, 0.25)),
    ("gpt-5-nano", rates(0.05, 0.4, 0.005, 0.05)),
    ("gpt-5", rates(1.25, 10.0, 0.125, 1.25)),
    ("o3-pro", rates(20.0, 80.0, 20.0, 20.0)),
    ("o3", rates(2.0, 8.0, 0.5, 2.0)),
    ("o4-mini", rates(1.1, 4.4, 0.275, 1.1)),
    ("o3-mini", rates(1.1, 4.4, 0.55, 1.1)),
    ("gpt-4.1-mini", rates(0.4, 1.6, 0.1, 0.4)),
    ("gpt-4.1-nano", rates(0.1, 0.4, 0.025, 0.1)),
    ("gpt-4.1", rates(2.0, 8.0, 0.5, 2.0)),
    ("gpt-4o-mini", rates(0.15, 0.6, 0.075, 0.15)),
    ("gpt-4o", rates(2.5, 10.0, 1.25, 2.5)),

    // Anthropic. Cache reads are 0.1x base input, except on Fable and
    // Mythos 5.1 and 5.2 (0.025x) and Opus 5.5 and Sonnet 5.5 (0.05x). `cw` is the
    // 5-minute write price; the 1-hour write price (2x input) and fast mode are
    // not represented.
    ("claude-fable-5-2", rates(8.0, 40.0, 0.2, 10.0)),
    ("claude-mythos-5-2", rates(8.0, 40.0, 0.2, 10.0)),
    ("claude-fable-5-1", rates(10.0, 50.0, 0.25, 12.5)),
    ("claude-mythos-5-1", rates(10.0, 50.0, 0.25, 12.5)),
    ("claude-fable-5", rates(10.0, 50.0, 1.0, 12.5)),
    ("claude-mythos-5", rates(10.0, 50.0, 1.0, 12.5)),
    ("claude-opus-5-5", rates(4.0, 20.0, 0.2, 5.0)),
    ("claude-opus-5", rates(5.0, 25.0, 0.5, 6.25)),
    ("claude-opus-4-8", rates(5.0, 25.0, 0.5, 6.25)),
    ("claude-opus-4-7", rates(5.0, 25.0, 0.5, 6.25)),
    ("claude-opus-4-6", rates(5.0, 25.0, 0.5, 6.25)),
    ("claude-opus-4-5", rates(5.0, 25.0, 0.5, 6.25)),
    ("claude-opus-4-1", rates(15.0, 75.0, 1.5, 18.75)),
    ("claude-opus-4", rates(15.0, 75.0, 1.5, 18.75)),
    // Sonnet 5.5 and Haiku 5.5: checked 2026-10-15 at
    // https://platform.claude.com/docs/en/about-claude/pricing.
    ("claude-sonnet-5-5", rates(2.0, 10.0, 0.1, 2.5)),
    ("claude-sonnet-5", rates(2.0, 10.0, 0.2, 2.5)),
    ("claude-sonnet-4-6", rates(3.0, 15.0, 0.3, 3.75)),
    ("claude-sonnet-4-5", rates(3.0, 15.0, 0.3, 3.75)),
    ("claude-sonnet-4", rates(3.0, 15.0, 0.3, 3.75)),
    // Haiku 5.5 bills prompts over 100k tokens at 5x; only the short-prompt tier
    // is represented because rows aggregate many requests.
    ("claude-haiku-5-5", rates(0.1, 0.5, 0.01, 0.125)),
    ("claude-haiku-4-5", rates(1.0, 5.0, 0.1, 1.25)),
    ("claude-haiku-3-5", rates(0.8, 4.0, 0.08, 1.0)),

    // Z.AI / GLM text
    ("glm-5.3-flashx", rates(0.37, 1.25, 0.075, 0.0)),
    ("glm-5.3-flash", rates(0.15, 0.5, 0.03, 0.0)),
    ("glm-5.4", rates(1.4, 4.4, 0.26, 0.0)),
    ("glm-5.3", rates(1.4, 4.4, 0.26, 0.0)),
    ("glm-5.2", rates(1.4, 4.4, 0.26, 0.0)),
    ("glm-5.1", rates(1.4, 4.4, 0.26, 0.0)),
    ("glm-5-turbo", rates(1.2, 4.0, 0.24, 0.0)),
    ("glm-5", rates(1.0, 3.2, 0.2, 0.0)),
    ("glm-4.7-flashx", rates(0.07, 0.4, 0.01, 0.0)),
    ("glm-4.7-flash", FREE),
    ("glm-4.7", rates(0.6, 2.2, 0.11, 0.0)),
    ("glm-4.6", rates(0.6, 2.2, 0.11, 0.0)),
    ("glm-4.5-airx", rates(1.1, 4.5, 0.22, 0.0)),
    ("glm-4.5-air", rates(0.2, 1.1, 0.03, 0.0)),
    ("glm-4.5-flash", FREE),
    ("glm-4.5-x", rates(2.2, 8.9, 0.45, 0.0)),
    ("glm-4.5", rates(0.6, 2.2, 0.11, 0.0)),
    ("glm-4-32b-0414-128k", rates(0.1, 0.1, 0.0, 0.0)),

    // Z.AI / GLM vision-language
    ("glm-5v-turbo", rates(1.2, 4.0, 0.24, 0.0)),
    ("glm-4.6v-flashx", rates(0.04, 0.4, 0.004, 0.0)),
    ("glm-4.6v-flash", FREE),
    ("glm-4.6v", rates(0.3, 0.9, 0.05, 0.0)),
    ("glm-4.5v", rates(0.6, 1.8, 0.11, 0.0)),
    ("glm-ocr", rates(0.03, 0.03, 0.0, 0.0)),

    // Google Gemini Developer API. Context-cache storage is not included, and the
    // above-200k long-context tier is not represented.
    ("gemini-3.5-flash-lite", rates(0.3, 2.5, 0.03, 0.3)),
    ("gemini-3.5-flash", rates(1.5, 9.0, 0.15, 1.5)),
    ("gemini-3.1-flash-lite", rates(0.25, 1.5, 0.025, 0.25)),
    ("gemini-3.1-pro", rates(2.0, 12.0, 0.2, 2.0)),
    ("gemini-3-flash-preview", rates(0.5, 3.0, 0.05, 0.5)),
    ("gemini-3-pro", rates(2.0, 12.0, 0.2, 2.0)),
    ("gemini-2.5-flash", rates(0.3, 2.5, 0.03, 0.3)),
    ("gemini-2.5-flash-lite", rates(0.1, 0.4, 0.01, 0.1)),

    // xAI. The above-200k long-context tier is not represented.
    ("grok-4.7", rates(2.0, 6.0, 0.5, 2.0)),
    ("grok-4.6", rates(2.0, 6.0, 0.5, 2.0)),
    ("grok-4.5", rates(2.0, 6.0, 0.3, 2.0)),
    ("grok-4.3", rates(1.25, 2.5, 0.2, 1.25)),
    ("grok-4.20", rates(1.25, 2.5, 0.2, 1.25)),
    ("grok-build-0.1", rates(1.0, 2.0, 0.2, 1.0)),
    ("grok-code-fast-1", rates(0.2, 1.5, 0.02, 0.2)),

    // Cursor first-party models. Only the current generation is published; the
    // retired Composer 1, 1.5, and 2 rates are no longer first-party sourceable.
    // Fast is a separately priced tier, so it needs its own exact key — the
    // identity parser would otherwise strip `-fast` down to the standard tier.
    ("composer-2.5-fast", rates(3.0, 15.0, 0.5, 3.0)),
    ("composer-2.5", rates(0.5, 2.5, 0.2, 0.5)),

    // Moonshot AI / Kimi. The K3 family publishes a distinct 5-minute cache-write price.
    ("kimi-k3.1-pro", rates(2.0, 10.0, 0.2, 2.0)),
    ("kimi-k3.1-pro-highspeed", rates(4.0, 20.0, 0.2, 4.0)),
    ("kimi-k3", rates(3.0, 15.0, 0.3, 3.0)),
    ("kimi-k2.7-code-highspeed", rates(1.9, 8.0, 0.38, 1.9)),
    ("kimi-k2.7-code", rates(0.95, 4.0, 0.19, 0.95)),
    ("kimi-k2.6", rates(0.95, 4.0, 0.16, 0.95)),
    ("kimi-k2.5", rates(0.6, 3.0, 0.1, 0.6)),
    ("moonshot-v1-8k", rates(0.2, 2.0, 0.0, 0.2)),
    ("moonshot-v1-32k", rates(1.0, 3.0, 0.0, 1.0)),
    ("moonshot-v1-128k", rates(2.0, 5.0, 0.0, 2.0)),

    // Alibaba Qwen (Model Studio international). List prices; limited-time
    // discounts are not represented. Qwen 3.8 cache rates are estimates using the general
    // explicit-cache ratios (0.1x read, 1.25x write). Alibaba lists exceptions
    // for these models without publishing all regional rates.
    ("qwen3.8-max", rates(2.0, 6.0, 0.2, 2.5)),
    ("qwen3.8-flash", rates(0.15, 0.47, 0.015, 0.1875)),
    ("qwen3.7-max", rates(2.5, 7.5, 0.25, 3.125)),
    ("qwen3.7-plus", rates(0.4, 1.6, 0.04, 0.5)),

    // MiniMax
    ("minimax-m4", rates(0.8, 3.1, 0.05, 0.8)),
    ("minimax-m3.1-flash", rates(0.15, 0.6, 0.015, 0.15)),
    ("minimax-m3", rates(0.3, 1.2, 0.06, 0.3)),
    ("minimax-m2.7-highspeed", rates(0.6, 2.4, 0.06, 0.375)),
    ("minimax-m2.7", rates(0.3, 1.2, 0.06, 0.375)),
    ("minimax-m2.5-highspeed", rates(0.6, 2.4, 0.03, 0.375)),
    ("minimax-m2.5", rates(0.3, 1.2, 0.03, 0.375)),
    ("minimax-m2.1-highspeed", rates(0.6, 2.4, 0.03, 0.375)),
    ("minimax-m2.1", rates(0.3, 1.2, 0.03, 0.375)),
    ("minimax-m2", rates(0.3, 1.2, 0.03, 0.375)),
];

const fn from_the_start(rates: Rates) -> Period {
    Period {
        from_ms: None,
        rates,
        peak: None,
    }
}

const fn from(from_ms: i64, rates: Rates) -> Period {
    Period {
        from_ms: Some(from_ms),
        rates,
        peak: None,
    }
}

const fn from_with_peak(from_ms: i64, rates: Rates, peak: Rates) -> Period {
    Period {
        from_ms: Some(from_ms),
        rates,
        peak: Some(peak),
    }
}

const DEEPSEEK_PEAK_PRICES_FROM: i64 = utc(2026, 8, 16, 16);

// DeepSeek-V4.1-Flash, served as `deepseek-flash` and, since its retirement, behind the older name `deepseek-v4-flash`.
// DeepSeek does not charge cache writes apart, so they cost the input price.
const DEEPSEEK_V4_1_FLASH: Period = from_with_peak(
    utc(2026, 9, 10, 4),
    rates(0.15, 0.6, 0.003, 0.15),
    rates(0.3, 1.2, 0.006, 0.3),
);

// The launch price is published through 2026-12-31, the standard one from 2027-01-01.
const GEMINI_FLASH_LAUNCH: Rates = rates(0.75, 3.75, 0.075, 0.75);
const GEMINI_FLASH_STANDARD: Period = from(utc(2027, 1, 1, 0), rates(1.5, 7.5, 0.15, 1.5));
const GEMINI_FLASH: &[Period] = &[from_the_start(GEMINI_FLASH_LAUNCH), GEMINI_FLASH_STANDARD];

// https://ai.google.dev/gemini-api/docs/changelog (December 1 and 11, 2026).
// Cache writes cost 1.25 times the input from January 12 on, for all Gemini 4 models.
const GEMINI_4_CACHE_WRITES_FROM: i64 = utc(2027, 1, 12, 0);
const GEMINI_ARGON_CARBON: &[Period] = &[
    from_the_start(rates(2.0, 10.0, 0.1, 2.0)),
    from(utc(2026, 12, 1, 0), rates(4.0, 20.0, 0.2, 4.0)),
    from(GEMINI_4_CACHE_WRITES_FROM, rates(4.0, 20.0, 0.2, 5.0)),
];

/// The models whose price changes on a date.
pub(super) const DATED: &[(&str, &[Period])] = &[
    ("gemini-4-argon", GEMINI_ARGON_CARBON),
    ("gemini-4-carbon", GEMINI_ARGON_CARBON),
    (
        "gemini-4-neon",
        &[
            from_the_start(rates(3.0, 15.0, 0.15, 3.0)),
            from(GEMINI_4_CACHE_WRITES_FROM, rates(3.0, 15.0, 0.15, 3.75)),
        ],
    ),
    (
        "gemini-4-hydrogen",
        &[
            from_the_start(rates(1.5, 7.5, 0.075, 1.5)),
            from(GEMINI_4_CACHE_WRITES_FROM, rates(1.5, 7.5, 0.075, 1.875)),
        ],
    ),
    // Cut on 2026-08-21, promised to hold at least through 2026-11-21.
    (
        "gpt-5.6-sol",
        &[
            from_the_start(rates(5.0, 30.0, 0.5, 6.25)),
            from(utc(2026, 8, 21, 0), rates(4.0, 20.0, 0.4, 5.0)),
        ],
    ),
    (
        "gpt-5.6-terra",
        &[
            from_the_start(rates(2.5, 15.0, 0.25, 3.125)),
            from(utc(2026, 7, 30, 0), rates(2.0, 12.0, 0.2, 2.5)),
        ],
    ),
    (
        "gpt-5.6-luna",
        &[
            from_the_start(rates(1.0, 6.0, 0.1, 1.25)),
            from(utc(2026, 7, 30, 0), rates(0.2, 1.2, 0.02, 0.25)),
        ],
    ),
    (
        "deepseek-v4-flash",
        &[
            from_the_start(rates(0.14, 0.28, 0.0028, 0.14)),
            from_with_peak(
                DEEPSEEK_PEAK_PRICES_FROM,
                rates(0.22, 0.66, 0.007, 0.22),
                rates(0.44, 1.32, 0.014, 0.44),
            ),
            DEEPSEEK_V4_1_FLASH,
        ],
    ),
    ("deepseek-flash", &[DEEPSEEK_V4_1_FLASH]),
    (
        "deepseek-v4-pro",
        &[
            from_the_start(rates(0.435, 0.87, 0.003_625, 0.435)),
            from_with_peak(
                DEEPSEEK_PEAK_PRICES_FROM,
                rates(0.66, 1.98, 0.022, 0.66),
                rates(1.32, 3.96, 0.044, 1.32),
            ),
        ],
    ),
    // Google sends 2.5 Pro to 3.8 Flash from December 1, at the price of the latter.
    (
        "gemini-2.5-pro",
        &[
            from_the_start(rates(1.25, 10.0, 0.125, 1.25)),
            from(utc(2026, 12, 1, 0), GEMINI_FLASH_LAUNCH),
            GEMINI_FLASH_STANDARD,
        ],
    ),
    ("gemini-3.8-flash", GEMINI_FLASH),
    ("gemini-3.7-flash", GEMINI_FLASH),
    ("gemini-3.6-flash", GEMINI_FLASH),
];

/// Other names of priced models.
pub(super) const ALIASES: &[(&str, &str)] = &[
    ("gpt-5.6", "gpt-5.6-sol"),
    ("claude-5.5-opus", "claude-opus-5-5"),
    ("claude-opus-5.5", "claude-opus-5-5"),
    ("claude-4.8-opus", "claude-opus-4-8"),
    ("claude-opus-4.8", "claude-opus-4-8"),
    ("claude-4.7-opus", "claude-opus-4-7"),
    ("claude-opus-4.7", "claude-opus-4-7"),
    ("claude-4.6-opus", "claude-opus-4-6"),
    ("claude-opus-4.6", "claude-opus-4-6"),
    ("claude-4.5-opus", "claude-opus-4-5"),
    ("claude-opus-4.5", "claude-opus-4-5"),
    ("claude-4.1-opus", "claude-opus-4-1"),
    ("claude-opus-4.1", "claude-opus-4-1"),
    ("claude-4-opus", "claude-opus-4"),
    ("claude-5.5-sonnet", "claude-sonnet-5-5"),
    ("claude-sonnet-5.5", "claude-sonnet-5-5"),
    ("claude-4.6-sonnet", "claude-sonnet-4-6"),
    ("claude-sonnet-4.6", "claude-sonnet-4-6"),
    ("claude-4.5-sonnet", "claude-sonnet-4-5"),
    ("claude-sonnet-4.5", "claude-sonnet-4-5"),
    ("claude-4-sonnet", "claude-sonnet-4"),
    ("claude-5.5-haiku", "claude-haiku-5-5"),
    ("claude-haiku-5.5", "claude-haiku-5-5"),
    ("claude-4.5-haiku", "claude-haiku-4-5"),
    ("claude-haiku-4.5", "claude-haiku-4-5"),
    ("claude-3.5-haiku", "claude-haiku-3-5"),
    ("claude-haiku-3.5", "claude-haiku-3-5"),
    ("claude-fable-5.2", "claude-fable-5-2"),
    ("claude-mythos-5.2", "claude-mythos-5-2"),
    ("claude-fable-5.1", "claude-fable-5-1"),
    ("claude-mythos-5.1", "claude-mythos-5-1"),
    ("grok-4.20-0309-reasoning", "grok-4.20"),
    ("grok-4.20-0309-non-reasoning", "grok-4.20"),
    ("grok-4.20-multi-agent-0309", "grok-4.20"),
    ("gemini-3.1-pro-preview-customtools", "gemini-3.1-pro"),
    ("gemini-2.5-flash-lite-preview-09-2025", "gemini-2.5-flash-lite"),
    ("qwen3.8-max-0902", "qwen3.8-max"),
    ("moonshot-v1-8k-vision-preview", "moonshot-v1-8k"),
    ("moonshot-v1-32k-vision-preview", "moonshot-v1-32k"),
    ("moonshot-v1-128k-vision-preview", "moonshot-v1-128k"),
];
