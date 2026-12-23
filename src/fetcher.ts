import Parser from 'rss-parser';
import { REQUEST_TIMEOUT_MS, SUMMARY_MAX_LENGTH, X_MIN_LIKES } from './config.js';
import type { Article, FeedSource, FetchResult } from './types.js';

const parser = new Parser();

const USER_AGENT = 'Mozilla/5.0 (compatible; ai-news-digest/1.0; +https://github.com/)';

const FEED_ACCEPT = 'application/rss+xml, application/atom+xml, application/xml, text/xml';

/** 失败重试次数 / Number of retries on failure */
const MAX_RETRIES = 2;

/**
 * 去掉 HTML 标签与实体，压缩空白。
 * Strip HTML tags and entities, collapse whitespace.
 * @param html - 原始 HTML / Raw HTML
 * @returns 纯文本 / Plain text
 */
export function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 截取前 N 个字符作为摘要，超出部分用省略号表示。
 * Truncate to the first N characters, appending an ellipsis if cut.
 * @param text - 纯文本 / Plain text
 * @param max - 最大字符数 / Max character count
 * @returns 摘要 / Summary
 */
export function truncate(text: string, max: number = SUMMARY_MAX_LENGTH): string {
  // 用 Array.from 按码点切分，避免截断 emoji 等代理对
  // Split by code points so surrogate pairs (e.g. emoji) are not broken
  const chars = Array.from(text);
  return chars.length <= max ? text : `${chars.slice(0, max).join('').trimEnd()}…`;
}

/**
 * 解析 hnrss 的 description：提取热度、评论数和正文（Ask HN 等自带文字的帖子）。
 * Parse an hnrss description: extract points, comment count and body text (for Ask HN etc.).
 * @param html - description HTML
 * @returns 热度、评论数与正文 / Points, comments and body text
 */
function parseHnDescription(html: string): { points: number; comments: number; text: string } {
  const points = Number(/Points:\s*(\d+)/.exec(html)?.[1] ?? 0);
  const comments = Number(/#\s*Comments:\s*(\d+)/.exec(html)?.[1] ?? 0);
  const text = stripHtml(
    html.replace(/<p>\s*(Article URL|Comments URL|Points|#\s*Comments):[\s\S]*?<\/p>/gi, ''),
  );
  return { points, comments, text };
}

/**
 * 把一条 RSS item 转成标准化的 Article；缺标题、链接或时间的返回 null。
 * Convert an RSS item into a normalized Article; returns null if title, link or date is missing.
 * @param item - rss-parser 的 item / rss-parser item
 * @param feed - 源配置 / Feed config
 * @returns 文章或 null / Article or null
 */
function toArticle(item: Parser.Item & { summary?: string }, feed: FeedSource): Article | null {
  const title = item.title?.trim();
  const link = item.link?.trim();
  const rawDate = item.isoDate ?? item.pubDate;
  if (!title || !link || !rawDate) return null;

  const pubDate = new Date(rawDate);
  if (Number.isNaN(pubDate.getTime())) return null;

  // rss-parser 的分类可能是字符串或 { _: string } 对象
  // rss-parser categories may be strings or { _: string } objects
  const categories = ((item.categories ?? []) as unknown[])
    .map((c) => (typeof c === 'string' ? c : ((c as { _?: string })?._ ?? '')).trim())
    .filter(Boolean);

  const article: Article = {
    title,
    link,
    pubDate,
    source: feed.name,
    region: feed.region ?? 'global',
    categories,
    description: '',
    summary: '',
  };

  if (feed.topByPoints !== undefined) {
    const { points, comments, text } = parseHnDescription(item.content ?? '');
    article.points = points;
    article.comments = comments;
    article.description = text;
  } else {
    const raw = item.contentSnippet || item.summary || item.content || '';
    article.description = stripHtml(raw);
  }
  article.summary = truncate(article.description);

  return article;
}

/**
 * 请求 URL 并返回文本；遇到 5xx 或网络错误时按退避重试。
 * Fetch a URL as text; retry with backoff on 5xx or network errors.
 * @param url - 请求地址 / URL to fetch
 * @param accept - Accept 请求头 / Accept header
 * @param retries - 最大重试次数 / Max retry count
 * @param headers - 额外请求头（如鉴权）/ Extra request headers (e.g. auth)
 * @returns 响应文本 / Response body text
 */
async function fetchWithRetry(
  url: string,
  accept: string = FEED_ACCEPT,
  retries: number = MAX_RETRIES,
  headers: Record<string, string> = {},
): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT, Accept: accept, ...headers },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (res.ok) return await res.text();
      const err = new Error(`HTTP ${res.status} ${res.statusText}`.trim());
      // 4xx 不重试 / Do not retry 4xx
      if (res.status < 500 || attempt >= retries) throw err;
    } catch (err) {
      if (attempt >= retries || (err instanceof Error && /^HTTP 4/.test(err.message))) throw err;
    }
    await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
  }
}

/**
 * 从文章网页提取正文：优先取 meta 描述，再拼接 <p> 段落文字。
 * Extract body text from an article page: the meta description first, then the text of <p> paragraphs.
 * @param html - 网页 HTML / Page HTML
 * @returns 纯文本 / Plain text
 */
export function extractArticleText(html: string): string {
  const meta =
    /<meta[^>]+(?:property|name)=["'](?:og:description|description)["'][^>]+content=["']([^"']*)["']/i.exec(html)?.[1] ??
    /<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["'](?:og:description|description)["']/i.exec(html)?.[1] ??
    '';
  const body = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ');
  // 只保留有一定长度的段落，跳过导航、按钮等碎片
  // Keep only reasonably long paragraphs, skipping nav and button fragments
  const paragraphs = [...body.matchAll(/<p[\s>][\s\S]*?<\/p>/gi)].map((m) => stripHtml(m[0])).filter((p) => p.length >= 40);
  return [stripHtml(meta), ...paragraphs].filter(Boolean).join(' ');
}

/**
 * 抓取文章网页正文，作为 AI 摘要的补充上下文；失败时返回空字符串。
 * Fetch an article page's body text as extra context for AI summaries; returns an empty string on failure.
 * @param url - 文章链接 / Article URL
 * @returns 正文纯文本 / Body text
 */
export async function fetchArticleText(url: string): Promise<string> {
  try {
    return extractArticleText(await fetchWithRetry(url, 'text/html,application/xhtml+xml', 0));
  } catch {
    return '';
  }
}

/**
 * 抓取选项。
 * Fetch options.
 */
export interface FetchOptions {
  /** 只抓取该时间之后的内容（X API 用）/ Only fetch items after this time (used by the X API) */
  since?: Date;
  /** X API Bearer Token */
  xToken?: string;
}

/**
 * 抓取并解析单个源。
 * Fetch and parse a single source.
 * @param feed - 源配置 / Feed config
 * @param options - 抓取选项 / Fetch options
 * @returns 该源的文章列表 / Articles from the feed
 */
async function fetchFeed(feed: FeedSource, options: FetchOptions): Promise<Article[]> {
  if (feed.kind === 'x') return fetchX(feed, options);
  try {
    const parsed = await parser.parseString(await fetchWithRetry(feed.url));
    return parsed.items
      .map((item) => toArticle(item, feed))
      .filter((a): a is Article => a !== null);
  } catch (err) {
    if (!feed.algoliaFallbackUrl) throw err;
    const reason = err instanceof Error ? err.message : String(err);
    console.log(`  ⚠ ${feed.name}: ${reason}，改用 Algolia API / falling back to Algolia API`);
    try {
      return parseAlgoliaHits(await fetchWithRetry(feed.algoliaFallbackUrl, 'application/json'), feed);
    } catch (fallbackErr) {
      const fallbackReason = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
      throw new Error(`${reason}; Algolia: ${fallbackReason}`);
    }
  }
}

/** HN Algolia 搜索结果中的一条 / A single hit from the HN Algolia search API */
interface AlgoliaHit {
  objectID: string;
  title?: string | null;
  url?: string | null;
  story_text?: string | null;
  created_at?: string;
  points?: number | null;
  num_comments?: number | null;
}

/**
 * 把 HN Algolia 搜索 API 的 JSON 转成文章列表，字段与 hnrss 保持一致。
 * Convert HN Algolia search API JSON into articles, matching the fields produced from hnrss.
 * @param json - API 响应文本 / API response text
 * @param feed - 源配置 / Feed config
 * @returns 文章列表 / Articles
 */
export function parseAlgoliaHits(json: string, feed: FeedSource): Article[] {
  const { hits } = JSON.parse(json) as { hits?: AlgoliaHit[] };
  if (!Array.isArray(hits)) throw new Error('Algolia 响应缺少 hits / Algolia response has no hits');
  return hits.flatMap((hit): Article[] => {
    const title = hit.title?.trim();
    const pubDate = new Date(hit.created_at ?? '');
    if (!title || Number.isNaN(pubDate.getTime())) return [];
    // 与 hnrss 相同：有外链用外链，否则（Ask HN 等）用讨论页
    // Same as hnrss: use the external URL if present, otherwise the discussion page (Ask HN etc.)
    const link = hit.url?.trim() || `https://news.ycombinator.com/item?id=${hit.objectID}`;
    const description = stripHtml(hit.story_text ?? '');
    return [
      {
        title,
        link,
        pubDate,
        source: feed.name,
        region: feed.region ?? 'global',
        categories: [],
        description,
        summary: truncate(description),
        points: hit.points ?? 0,
        comments: hit.num_comments ?? 0,
      },
    ];
  });
}

/** X API 返回的一条推文 / A single tweet from the X API */
interface XTweet {
  id: string;
  text: string;
  created_at?: string;
  author_id?: string;
  public_metrics?: { like_count?: number; retweet_count?: number };
  /** 超过 280 字的长推文全文 / Full text of long tweets beyond 280 characters */
  note_tweet?: { text?: string };
  entities?: { urls?: { url: string; expanded_url?: string }[] };
}

/** X API 搜索响应 / X API search response */
interface XSearchResponse {
  data?: XTweet[];
  includes?: { users?: { id: string; username: string; name?: string }[] };
  errors?: { title?: string; detail?: string }[];
}

/** 推文标题的最大长度（字符）/ Max tweet title length in characters */
const X_TITLE_MAX_LENGTH = 80;

/**
 * 把 X API 搜索结果转成文章列表：去掉 t.co 短链，提取推文中的外链作为摘要上下文，过滤点赞过少的推文。
 * Convert X API search results into articles: drop t.co short links, use the tweet's external link as summary context,
 * and skip tweets with too few likes.
 * @param json - API 响应文本 / API response text
 * @param feed - 源配置 / Feed config
 * @returns 文章列表 / Articles
 */
export function parseXTweets(json: string, feed: FeedSource): Article[] {
  const res = JSON.parse(json) as XSearchResponse;
  if (!res.data) {
    // 没有结果时 X 只返回 meta；带 errors 才是真正的失败
    // With no results X returns only meta; errors mean a real failure
    if (res.errors?.length) throw new Error(res.errors.map((e) => e.detail ?? e.title).join('; '));
    return [];
  }
  const users = new Map((res.includes?.users ?? []).map((u) => [u.id, u.username]));

  return res.data.flatMap((tweet): Article[] => {
    const likes = tweet.public_metrics?.like_count ?? 0;
    const pubDate = new Date(tweet.created_at ?? '');
    const username = users.get(tweet.author_id ?? '');
    if (likes < X_MIN_LIKES || !username || Number.isNaN(pubDate.getTime())) return [];

    const text = stripHtml((tweet.note_tweet?.text ?? tweet.text).replace(/https:\/\/t\.co\/\w+/g, ''));
    if (!text) return [];
    const firstLine = text.split(/(?<=[.!?。！？])\s/)[0];
    // 指向 X 自身的链接（图片、引用）没有额外正文，不作为上下文
    // Links back to X itself (media, quotes) carry no extra text, so they are not used as context
    const external = tweet.entities?.urls
      ?.map((u) => u.expanded_url ?? '')
      .find((u) => u && !/^https?:\/\/(www\.)?(x|twitter)\.com\//i.test(u));

    return [
      {
        title: `@${username}: ${truncate(firstLine, X_TITLE_MAX_LENGTH)}`,
        link: `https://x.com/${username}/status/${tweet.id}`,
        pubDate,
        source: feed.name,
        region: feed.region ?? 'global',
        categories: [],
        description: text,
        summary: truncate(text),
        likes,
        reposts: tweet.public_metrics?.retweet_count ?? 0,
        contextUrl: external ?? '',
      },
    ];
  });
}

/**
 * 调用 X API 最近搜索抓取热门推文。
 * Fetch popular tweets via the X API recent search.
 * @param feed - 源配置 / Feed config
 * @param options - 抓取选项 / Fetch options
 * @returns 文章列表 / Articles
 */
async function fetchX(feed: FeedSource, options: FetchOptions): Promise<Article[]> {
  if (!options.xToken) throw new Error('未设置 X_BEARER_TOKEN / X_BEARER_TOKEN is not set');
  const url = new URL(feed.url);
  // X 要求 RFC 3339 时间且不早于 7 天前，这里去掉毫秒
  // X expects an RFC 3339 time no older than 7 days; drop the milliseconds
  if (options.since) url.searchParams.set('start_time', options.since.toISOString().replace(/\.\d{3}Z$/, 'Z'));
  const json = await fetchWithRetry(url.toString(), 'application/json', MAX_RETRIES, {
    Authorization: `Bearer ${options.xToken}`,
  });
  return parseXTweets(json, feed);
}

/**
 * 并发抓取所有源，单个源失败不影响其他源。
 * Fetch all feeds concurrently; one failing feed does not affect the others.
 * @param feeds - 源配置列表 / Feed configs
 * @param options - 抓取选项 / Fetch options
 * @returns 每个源的抓取结果 / Per-feed fetch results
 */
export async function fetchAll(feeds: FeedSource[], options: FetchOptions = {}): Promise<FetchResult[]> {
  const settled = await Promise.allSettled(feeds.map((feed) => fetchFeed(feed, options)));
  return settled.map((r, i) =>
    r.status === 'fulfilled'
      ? { source: feeds[i].name, articles: r.value }
      : { source: feeds[i].name, articles: [], error: r.reason instanceof Error ? r.reason.message : String(r.reason) },
  );
}
