import type { FeedSource, StoredArticle } from './types.js';

/**
 * 综合科技站的 AI 关键词：标题或简介命中才收录。
 * AI keywords for general tech sites: an article is collected only when its title or description matches.
 */
const AI_KEYWORDS =
  /\bAI\b|AIGC|人工智能|大模型|智能体|具身智能|\bAgent|\bLLM|\bGPT|OpenAI|Anthropic|Claude|Gemini|DeepSeek|深度求索|通义|千问|Qwen|文心|豆包|Kimi|月之暗面|智谱|MiniMax|阶跃星辰|英伟达|Nvidia/i;

/**
 * X 搜索关键词：AI 相关的英文原创推文，排除转发、回复、引用和加密货币广告。
 * X search query: original English AI tweets, excluding reposts, replies, quotes and crypto spam.
 */
const X_QUERY =
  '(AI OR LLM OR OpenAI OR Anthropic OR Claude OR Gemini OR DeepSeek OR "GPT-6" OR "AI model") lang:en -is:retweet -is:reply -is:quote -crypto -airdrop -giveaway -nft';

/**
 * 要抓取的新闻源列表。
 * List of news sources to fetch.
 *
 * Hacker News 没有官方 AI 标签，这里用 hnrss.org 按关键词 "AI" 搜索，
 * 拉取最新 100 条后按热度（points）取前 3。
 * Hacker News has no official AI tag, so we use hnrss.org keyword search for "AI",
 * fetch the latest 100 items, and keep the top 3 by points.
 */
export const FEEDS: FeedSource[] = [
  {
    name: 'TechCrunch',
    url: 'https://techcrunch.com/category/artificial-intelligence/feed/',
  },
  {
    name: 'The Verge',
    url: 'https://www.theverge.com/rss/ai-artificial-intelligence/index.xml',
  },
  {
    name: 'Hacker News',
    url: 'https://hnrss.org/newest?q=AI&count=100',
    topByPoints: 3,
    // hnrss.org 偶尔 502，失败时直接查它背后的 Algolia API
    // hnrss.org occasionally returns 502; fall back to the Algolia API it is built on
    algoliaFallbackUrl: 'https://hn.algolia.com/api/v1/search_by_date?query=AI&tags=story&hitsPerPage=100',
  },
  {
    // X API v2 最近搜索，按相关度取 100 条后按互动量（点赞 + 2×转发）取前 3；需要 X_BEARER_TOKEN
    // X API v2 recent search: fetch 100 by relevancy, keep the top 3 by engagement (likes + 2×reposts); requires X_BEARER_TOKEN
    name: 'X',
    kind: 'x',
    url: `https://api.x.com/2/tweets/search/recent?${new URLSearchParams({
      query: X_QUERY,
      max_results: '100',
      sort_order: 'relevancy',
      'tweet.fields': 'created_at,public_metrics,entities,note_tweet',
      expansions: 'author_id',
      'user.fields': 'username,name',
    })}`,
    topByPoints: 3,
  },
  {
    // 量子位以 AI 为主但也报道航天、消费电子，同样按关键词过滤
    // QbitAI is mostly AI but also covers space and gadgets, so it is filtered by keyword too
    name: '量子位',
    url: 'https://www.qbitai.com/feed',
    region: 'cn',
    include: AI_KEYWORDS,
  },
  {
    name: '雷峰网',
    url: 'https://www.leiphone.com/feed',
    region: 'cn',
    include: AI_KEYWORDS,
  },
  {
    name: 'IT之家',
    url: 'https://www.ithome.com/rss/',
    region: 'cn',
    include: AI_KEYWORDS,
  },
];

/**
 * X 推文的最低点赞数，低于它视为噪音。
 * Minimum likes for a tweet; anything below is treated as noise.
 */
export const X_MIN_LIKES = 100;

/**
 * 每日精选的保底名额：候选中有符合条件的文章时，至少选入 min 篇。
 * Guaranteed slots in the daily picks: when matching candidates exist, at least `min` of them are selected.
 */
export const DAILY_QUOTAS: { label: string; min: number; match: (a: StoredArticle) => boolean }[] = [
  // 国内外各 5 条；某一边候选不够时由另一边补足 / 5 from China and 5 global; either side fills in when the other runs short
  { label: '国内 / China', min: 5, match: (a) => a.region === 'cn' },
  { label: '国外 / Global', min: 5, match: (a) => a.region !== 'cn' },
  // 国外的 5 条里至少 1 条来自 X / At least 1 of the global picks comes from X
  { label: 'X', min: 1, match: (a) => a.source === 'X' },
];

/**
 * 每天同一来源最多入选几篇，避免日报被单个高产来源占满。
 * Max picks per source per day, so one prolific source cannot fill the whole digest.
 */
export const DAILY_MAX_PER_SOURCE = 3;

/**
 * 没有话题标签时的兜底相似度阈值（字符二元组 Jaccard），达到即视为相似。
 * Fallback similarity threshold (character-bigram Jaccard) used when topic labels are missing.
 */
export const SIMILARITY_THRESHOLD = 0.5;

/** 默认时间窗口（小时）/ Default time window in hours */
export const DEFAULT_HOURS = 24;

/** 默认输出目录（GitHub Pages 从这里发布）/ Default output directory (published by GitHub Pages) */
export const DEFAULT_OUT_DIR = 'docs';

/** 每天只保留热度最高的前 N 篇 / Keep only the top N articles by heat per day */
export const DAILY_TOP_N = 10;

/** 摘要最小长度（字符）/ Min summary length in characters */
export const SUMMARY_MIN_LENGTH = 50;

/** 摘要最大长度（字符）/ Max summary length in characters */
export const SUMMARY_MAX_LENGTH = 100;

/**
 * RSS 简介短于该长度时，抓取原文网页补充上下文，让摘要更具体。
 * When the RSS description is shorter than this, fetch the article page for extra context so summaries are more specific.
 */
export const ARTICLE_CONTEXT_MIN_LENGTH = 400;

/**
 * HN 热度在综合热度中的权重（其余为 AI 评分）。
 * Weight of HN points in the overall heat score (the rest is the AI rating).
 */
export const HN_HEAT_WEIGHT = 0.4;

/** 单个请求超时（毫秒）/ Per-request timeout in milliseconds */
export const REQUEST_TIMEOUT_MS = 10_000;

/** DeepSeek API 地址（OpenAI 兼容格式）/ DeepSeek API base URL (OpenAI-compatible) */
export const DEEPSEEK_BASE_URL = 'https://api.deepseek.com';

/** AI 摘要使用的 DeepSeek 模型 / DeepSeek model used for AI summaries */
export const SUMMARY_MODEL = 'deepseek-flash';

/** AI 摘要的最大并发请求数 / Max concurrent requests for AI summaries */
export const SUMMARY_CONCURRENCY = 5;

/** 送给 AI 的 description 最大长度（字符），防止超长正文浪费 token / Max description length sent to AI, to avoid wasting tokens */
export const SUMMARY_INPUT_MAX_LENGTH = 3000;

/**
 * 命中任一分类即视为推广稿（活动宣传、赞助内容）并排除。
 * Posts with any matching category are treated as promotional (event marketing, sponsored) and excluded.
 */
export const EXCLUDE_CATEGORY_PATTERNS: RegExp[] = [
  /^TechCrunch (Disrupt|Founder Summit|Sessions|All Stage)\b/i,
  /^TC Sessions\b/i,
  /^StrictlyVC\b/i,
  /\b(Sponsored|Partner Content)\b/i,
];

/**
 * 命中任一标题规则即视为推广稿并排除（兜底没有分类的源）。
 * Posts whose title matches any rule are treated as promotional and excluded (fallback for feeds without categories).
 */
export const EXCLUDE_TITLE_PATTERNS: RegExp[] = [
  /\b\d+ days? left\b/i,
  /\blast chance to (save|register|connect)\b/i,
  /\bearly[- ]bird\b/i,
  /\bsave (up to )?\$\d/i,
  /\bregister (now|today)\b/i,
  /^sponsored\b/i,
  /报名|限时|优惠|福利|直播预告|招聘|赞助/,
];

/**
 * 定时模式的 cron 表达式：每天 22:00。
 * Cron expression for scheduled mode: every day at 22:00.
 */
export const CRON_SCHEDULE = '0 22 * * *';

/**
 * 定时模式使用的时区（美国东部时间，自动处理夏令时）。
 * Timezone for scheduled mode (US Eastern Time, DST handled automatically).
 */
export const CRON_TIMEZONE = 'America/New_York';

/**
 * 页面日期分组与时间显示使用的时区（中国时间）。
 * Timezone for day grouping and time display on the page (China Standard Time).
 */
export const DISPLAY_TIMEZONE = 'Asia/Shanghai';
