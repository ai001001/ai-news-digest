import { EXCLUDE_CATEGORY_PATTERNS, EXCLUDE_TITLE_PATTERNS, HN_HEAT_WEIGHT, SIMILARITY_THRESHOLD } from './config.js';
import type { Article, FeedSource, FetchResult, StoredArticle } from './types.js';

/**
 * 判断文章是否为推广稿（活动宣传、赞助内容等）。
 * Check whether an article is promotional (event marketing, sponsored content, etc.).
 * @param article - 文章 / Article
 * @returns 是否为推广稿 / Whether it is promotional
 */
export function isPromotional(article: Article): boolean {
  return (
    article.categories.some((c) => EXCLUDE_CATEGORY_PATTERNS.some((re) => re.test(c))) ||
    EXCLUDE_TITLE_PATTERNS.some((re) => re.test(article.title))
  );
}

/**
 * 过滤时间窗口、排除推广稿、按热度截取、去重并按时间倒序排序。
 * Filter by time window, drop promotional posts, trim by popularity, dedupe, and sort newest first.
 * @param results - 各源抓取结果 / Per-feed fetch results
 * @param feeds - 源配置（用于读取 topByPoints）/ Feed configs (for topByPoints)
 * @param hours - 时间窗口（小时）/ Time window in hours
 * @param now - 当前时间，便于测试 / Current time, injectable for tests
 * @returns 处理后的文章 / Processed articles
 */
export function processArticles(
  results: FetchResult[],
  feeds: FeedSource[],
  hours: number,
  now: Date = new Date(),
): Article[] {
  const since = now.getTime() - hours * 60 * 60 * 1000;

  const perSource = results.flatMap(({ source, articles }) => {
    const feed = feeds.find((f) => f.name === source);
    const recent = articles.filter((a) => {
      const t = a.pubDate.getTime();
      return (
        t >= since &&
        t <= now.getTime() &&
        !isPromotional(a) &&
        (!feed?.include || feed.include.test(`${a.title} ${a.description}`))
      );
    });

    // 配置了 topByPoints 的源（HN、X）先按热度取前 N
    // For sources with topByPoints (HN, X), keep the top N by popularity first
    const top = feed?.topByPoints;
    if (top === undefined) return recent;
    return [...recent].sort((a, b) => (popularity(b) ?? 0) - (popularity(a) ?? 0)).slice(0, top);
  });

  // 按链接去重，保留先出现的（原站优先于 HN 转载）
  // Dedupe by link, keeping the first occurrence (original sites before HN reposts)
  const seen = new Set<string>();
  const unique = perSource.filter((a) => {
    const key = normalizeUrl(a.link);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  return unique.sort((a, b) => b.pubDate.getTime() - a.pubDate.getTime());
}

/**
 * 常见的追踪参数，去重时忽略。
 * Common tracking parameters, ignored when deduping.
 */
const TRACKING_PARAM = /^(utm_\w+|fbclid|gclid|mc_cid|mc_eid|ref|ref_src|guccounter|guce_\w+)$/i;

/**
 * 规范化 URL 用于去重：忽略协议、www、锚点、末尾斜杠和追踪参数，保留其余查询参数
 * （例如 HN 的 item?id=，否则所有 Ask HN 帖子会被视为同一篇）。
 * Normalize a URL for deduping: ignore protocol, www, hash, trailing slash and tracking params,
 * while keeping other query params (e.g. HN's item?id=, otherwise all Ask HN posts would collide).
 * @param url - 原始链接 / Raw URL
 * @returns 规范化后的键 / Normalized key
 */
export function normalizeUrl(url: string): string {
  try {
    const u = new URL(url);
    for (const key of [...u.searchParams.keys()]) {
      if (TRACKING_PARAM.test(key)) u.searchParams.delete(key);
    }
    u.searchParams.sort();
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    return `${host}${u.pathname.replace(/\/+$/, '')}${u.search}`;
  } catch {
    return url.trim().toLowerCase();
  }
}

/**
 * 把 HN points 换算成 0-100 的热度（对数刻度：10 分≈26，100 分≈50，1000 分≈75）。
 * Convert HN points into a 0-100 heat score on a log scale (10 → ~26, 100 → ~50, 1000 → ~75).
 * @param points - HN 热度分数 / HN points
 * @returns 热度 / Heat score
 */
export function hnHeat(points: number): number {
  return Math.min(100, Math.round(25 * Math.log10(Math.max(0, points) + 1)));
}

/**
 * 社区热度，统一换算成 HN points 的量级：HN 直接用 points，X 用（点赞 + 2×转发）÷ 10。
 * Community popularity on the HN points scale: points for HN, (likes + 2×reposts) ÷ 10 for X.
 * @param a - 文章 / Article
 * @returns 换算后的热度，没有社区数据时为 undefined / Normalized popularity, or undefined without community data
 */
export function popularity(a: { points?: number; likes?: number; reposts?: number }): number | undefined {
  if (a.points !== undefined) return a.points;
  if (a.likes !== undefined) return Math.round((a.likes + 2 * (a.reposts ?? 0)) / 10);
  return undefined;
}

/**
 * 计算综合热度：有 AI 评分和 HN points 时加权平均，只有其一时直接使用，都没有时返回 undefined。
 * Compute the overall heat: a weighted average when both the AI rating and HN points exist,
 * either one alone otherwise, or undefined when neither is available.
 * @param aiHeat - AI 热度评分 / AI heat rating
 * @param points - HN 热度分数 / HN points
 * @returns 综合热度 / Overall heat score
 */
export function computeHeat(aiHeat: number | undefined, points: number | undefined): number | undefined {
  if (points === undefined) return aiHeat;
  if (aiHeat === undefined) return hnHeat(points);
  return Math.round((1 - HN_HEAT_WEIGHT) * aiHeat + HN_HEAT_WEIGHT * hnHeat(points));
}

/**
 * 排序比较函数：热度从高到低，热度相同（或都没有）时按发布时间从新到旧。
 * Sort comparator: hottest first, falling back to newest first when heat is equal or missing.
 * @param a - 文章 A / Article A
 * @param b - 文章 B / Article B
 * @returns 比较结果 / Comparison result
 */
export function compareByHeat(a: { heat?: number; pubDate: string }, b: { heat?: number; pubDate: string }): number {
  return (b.heat ?? 0) - (a.heat ?? 0) || b.pubDate.localeCompare(a.pubDate);
}

/**
 * 把文本切成字符二元组集合（忽略大小写、空白和标点），用于粗略比较相似度。
 * Split text into a set of character bigrams (ignoring case, whitespace and punctuation) for a rough similarity check.
 * @param text - 文本 / Text
 * @returns 二元组集合 / Bigram set
 */
function bigrams(text: string): Set<string> {
  const chars = Array.from(text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ''));
  const set = new Set<string>();
  for (let i = 0; i + 1 < chars.length; i++) set.add(chars[i] + chars[i + 1]);
  return set;
}

/**
 * 两段文本的字符二元组 Jaccard 相似度（0-1）。
 * Character-bigram Jaccard similarity of two texts (0-1).
 * @param a - 文本 A / Text A
 * @param b - 文本 B / Text B
 * @returns 相似度 / Similarity
 */
export function textSimilarity(a: string, b: string): number {
  const x = bigrams(a);
  const y = bigrams(b);
  if (x.size === 0 || y.size === 0) return 0;
  let shared = 0;
  for (const g of x) if (y.has(g)) shared++;
  return shared / (x.size + y.size - shared);
}

/**
 * 判断两篇文章是否相似：都有话题标签时比较标签，否则比较标题和摘要的文字相似度。
 * Check whether two articles are similar: compare topic labels when both have one, otherwise the text similarity of titles and summaries.
 * @param a - 文章 A / Article A
 * @param b - 文章 B / Article B
 * @returns 是否相似 / Whether they are similar
 */
export function isSimilar(a: StoredArticle, b: StoredArticle): boolean {
  if (a.topic && b.topic) return a.topic === b.topic;
  return (
    textSimilarity(a.title, b.title) >= SIMILARITY_THRESHOLD || textSimilarity(a.summary, b.summary) >= SIMILARITY_THRESHOLD
  );
}

/**
 * 保底名额规则。
 * A guaranteed-slot rule.
 */
export interface Quota {
  /** 至少选入的篇数 / Minimum number to select */
  min: number;
  /** 是否符合该名额 / Whether an article counts toward the quota */
  match: (a: StoredArticle) => boolean;
}

/**
 * 按热度挑选最多 n 篇互不相似的文章，并尽量满足保底名额。
 * 依次取热度最高、且与已选文章都不相似的候选；剩余名额只够填保底时，优先选满足未达成名额最多的文章。
 * Pick up to n mutually dissimilar articles by heat while honoring guaranteed slots where possible.
 * Takes the hottest candidate not similar to any already picked; once the remaining slots are only enough for the
 * unmet quotas, the candidates filling the most of those quotas go first.
 * @param articles - 候选文章 / Candidate articles
 * @param n - 最多选几篇 / Max number to pick
 * @param quotas - 保底名额 / Guaranteed slots
 * @param maxPerSource - 同一来源最多选几篇 / Max picks from the same source
 * @returns 选中的文章（按热度从高到低）/ Picked articles, hottest first
 */
export function selectDiverse(
  articles: StoredArticle[],
  n: number,
  quotas: Quota[] = [],
  maxPerSource: number = Infinity,
): StoredArticle[] {
  const pool = [...articles].sort(compareByHeat);
  const picked: StoredArticle[] = [];

  while (picked.length < n) {
    const candidates = pool.filter(
      (a) =>
        !picked.includes(a) &&
        !picked.some((p) => isSimilar(a, p)) &&
        picked.filter((p) => p.source === a.source).length < maxPerSource,
    );
    if (candidates.length === 0) break;
    const unmet = quotas.filter(
      (q) => picked.filter(q.match).length < q.min && candidates.some(q.match),
    );
    const needed = unmet.reduce((sum, q) => sum + q.min - picked.filter(q.match).length, 0);
    let pick = candidates[0];
    if (n - picked.length <= needed) {
      // 候选已按热度排序，同样满足最多名额时取热度最高的 / Candidates are sorted by heat, so ties go to the hottest
      let best = 0;
      for (const a of candidates) {
        const filled = unmet.filter((q) => q.match(a)).length;
        if (filled > best) [best, pick] = [filled, a];
      }
    }
    picked.push(pick);
  }

  return picked.sort(compareByHeat);
}
