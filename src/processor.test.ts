import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  compareByHeat,
  computeHeat,
  hnHeat,
  isPromotional,
  isSimilar,
  normalizeUrl,
  popularity,
  processArticles,
  selectDiverse,
} from './processor.js';
import type { Article, FeedSource, StoredArticle } from './types.js';

const NOW = new Date('2026-11-01T00:00:00Z');

/**
 * 构造测试文章。
 * Build a test article.
 * @param overrides - 覆盖字段 / Fields to override
 * @returns 文章 / Article
 */
function makeArticle(overrides: Partial<Article>): Article {
  return {
    title: 'OpenAI reportedly lowers funding target for new round',
    link: 'https://techcrunch.com/2026/10/31/openai-funding/',
    pubDate: new Date('2026-10-31T12:00:00Z'),
    source: 'TechCrunch',
    categories: ['AI', 'Fundraising'],
    description: '',
    summary: '',
    ...overrides,
  };
}

test('普通新闻不被视为推广稿 / regular news is not promotional', () => {
  assert.equal(isPromotional(makeArticle({})), false);
  assert.equal(isPromotional(makeArticle({ title: 'Ollie, a privacy-focused AI assistant, is shutting down' })), false);
  assert.equal(isPromotional(makeArticle({ title: 'The biggest names in AI are backing a new way to opt out of scraping', categories: [] })), false);
});

test('按分类识别活动推广稿 / detects event promos by category', () => {
  const promo = makeArticle({
    title: 'Skip the small talk: Make game-changing connections at TechCrunch Founder Summit with Braindate',
    categories: ['TC', 'Startups', 'TechCrunch Founder Summit 2026'],
  });
  assert.equal(isPromotional(promo), true);
  assert.equal(isPromotional(makeArticle({ categories: ['TechCrunch Disrupt 2026'] })), true);
  assert.equal(isPromotional(makeArticle({ categories: ['StrictlyVC'] })), true);
});

test('按标题识别推广稿（无分类的源）/ detects promos by title for feeds without categories', () => {
  for (const title of [
    '4 days left: How TechCrunch Founder Summit helps you make more useful connections to scale',
    '1 day left to grab your pass',
    'Your last chance to save on passes',
    'Early-bird pricing ends tonight',
    'Save up to $400 before Friday',
    'Sponsored: The future of AI infrastructure',
  ]) {
    assert.equal(isPromotional(makeArticle({ title, categories: [] })), true, title);
  }
});

test('processArticles 排除推广稿 / processArticles drops promotional posts', () => {
  const news = makeArticle({});
  const promo = makeArticle({
    title: '4 days left: How TechCrunch Founder Summit helps you make more useful connections to scale',
    link: 'https://techcrunch.com/2026/10/31/4-days-left/',
    categories: ['TechCrunch Founder Summit 2026'],
  });
  const result = processArticles([{ source: 'TechCrunch', articles: [news, promo] }], [], 24, NOW);
  assert.deepEqual(result.map((a) => a.title), [news.title]);
});

test('normalizeUrl 忽略协议、www、锚点、末尾斜杠和追踪参数 / normalizeUrl ignores protocol, www, hash, trailing slash and tracking params', () => {
  const base = normalizeUrl('https://techcrunch.com/2026/10/31/openai-funding/');
  for (const url of [
    'http://www.techcrunch.com/2026/10/31/openai-funding',
    'https://TechCrunch.com/2026/10/31/openai-funding/#comments',
    'https://techcrunch.com/2026/10/31/openai-funding/?utm_source=hn&utm_medium=rss',
  ]) {
    assert.equal(normalizeUrl(url), base, url);
  }
});

test('normalizeUrl 保留有意义的查询参数 / normalizeUrl keeps meaningful query params', () => {
  assert.notEqual(
    normalizeUrl('https://news.ycombinator.com/item?id=1'),
    normalizeUrl('https://news.ycombinator.com/item?id=2'),
  );
  assert.equal(normalizeUrl('https://a.com/x?b=2&a=1'), normalizeUrl('https://a.com/x?a=1&b=2'));
});

test('processArticles 跨源按 URL 去重，保留先出现的 / processArticles dedupes across sources by URL, keeping the first', () => {
  const tc = makeArticle({});
  const hn = makeArticle({ source: 'Hacker News', link: 'https://techcrunch.com/2026/10/31/openai-funding?utm_source=hn', points: 50 });
  const result = processArticles(
    [
      { source: 'TechCrunch', articles: [tc] },
      { source: 'Hacker News', articles: [hn] },
    ],
    [],
    24,
    NOW,
  );
  assert.deepEqual(result.map((a) => a.source), ['TechCrunch']);
});

test('hnHeat 按对数刻度换算 points / hnHeat maps points on a log scale', () => {
  assert.equal(hnHeat(0), 0);
  assert.equal(hnHeat(99), 50);
  assert.equal(hnHeat(999), 75);
  assert.equal(hnHeat(1e9), 100);
});

test('computeHeat 加权合并 AI 评分与 HN 热度 / computeHeat blends the AI rating with HN heat', () => {
  assert.equal(computeHeat(80, undefined), 80);
  assert.equal(computeHeat(undefined, 99), 50);
  assert.equal(computeHeat(undefined, undefined), undefined);
  assert.equal(computeHeat(80, 99), 68);
});

test('compareByHeat 热度从高到低，同分按时间倒序 / compareByHeat sorts hottest first, then newest', () => {
  const list = [
    { id: 'a', heat: 40, pubDate: '2026-10-31T10:00:00Z' },
    { id: 'b', pubDate: '2026-10-31T12:00:00Z' },
    { id: 'c', heat: 90, pubDate: '2026-10-31T08:00:00Z' },
    { id: 'd', heat: 40, pubDate: '2026-10-31T11:00:00Z' },
  ];
  assert.deepEqual(list.sort(compareByHeat).map((x) => x.id), ['c', 'd', 'a', 'b']);
});

/**
 * 构造存储格式的测试文章。
 * Build a stored test article.
 * @param overrides - 覆盖字段 / Fields to override
 * @returns 存储格式的文章 / Stored article
 */
function makeStored(overrides: Partial<StoredArticle>): StoredArticle {
  return { title: 'title', link: 'https://a.com/', pubDate: '2026-10-31T12:00:00.000Z', source: 'TechCrunch', summary: '', ...overrides };
}

test('popularity 把 X 互动量换算到 HN points 量级 / popularity maps X engagement onto the HN points scale', () => {
  assert.equal(popularity({ points: 42 }), 42);
  assert.equal(popularity({ likes: 900, reposts: 50 }), 100);
  assert.equal(popularity({}), undefined);
});

test('processArticles 按 include 规则过滤综合站 / processArticles filters general sites with include', () => {
  const feeds: FeedSource[] = [{ name: 'IT之家', url: 'https://www.ithome.com/rss/', region: 'cn', include: /大模型|\bAI\b/ }];
  const results = [
    {
      source: 'IT之家',
      articles: [
        makeArticle({ source: 'IT之家', title: '小米发布新款扫地机', link: 'https://ithome.com/1' }),
        makeArticle({ source: 'IT之家', title: '阿里通义发布新一代大模型', link: 'https://ithome.com/2' }),
      ],
    },
  ];
  assert.deepEqual(
    processArticles(results, feeds, 24, NOW).map((a) => a.link),
    ['https://ithome.com/2'],
  );
});

test('isSimilar 优先比较话题，否则比较文字 / isSimilar compares topics first, then text', () => {
  assert.equal(isSimilar(makeStored({ title: 'A', topic: '黄仁勋' }), makeStored({ title: 'B', topic: '黄仁勋' })), true);
  assert.equal(
    isSimilar(makeStored({ title: 'The unfolding Jensen Huang scandal: a timeline', topic: 'x' }), makeStored({ title: 'The unfolding Jensen Huang scandal: a timeline', topic: 'y' })),
    false,
  );
  assert.equal(
    isSimilar(makeStored({ title: 'The unfolding Jensen Huang scandal: a timeline' }), makeStored({ title: 'The unfolding Jensen Huang scandal — a timeline' })),
    true,
  );
  assert.equal(isSimilar(makeStored({ title: 'OpenAI raises $40B' }), makeStored({ title: 'Google launches Gemini 4' })), false);
});

test('selectDiverse 不足时宁缺勿滥，并优先满足保底 / selectDiverse leaves slots empty rather than repeat, and fills quotas', () => {
  const same = [90, 80, 70].map((heat, i) => makeStored({ link: `https://a.com/${i}`, title: `t${i}`, heat, topic: '同一事件' }));
  assert.equal(selectDiverse(same, 5).length, 1);

  const pool = [
    makeStored({ title: 'a', heat: 90, topic: 'a' }),
    makeStored({ title: 'b', heat: 80, topic: 'b' }),
    makeStored({ title: 'c', heat: 70, topic: 'c' }),
    makeStored({ title: 'x', heat: 20, topic: 'x', source: 'X' }),
    makeStored({ title: 'cn', heat: 10, topic: 'cn', region: 'cn' }),
  ];
  const quotas = [
    { min: 1, match: (a: StoredArticle) => a.region === 'cn' },
    { min: 1, match: (a: StoredArticle) => a.source === 'X' },
  ];
  assert.deepEqual(
    selectDiverse(pool, 3, quotas).map((a) => a.title),
    ['a', 'x', 'cn'],
  );

  // 国内外各 2 条、其中 1 条 X：国内热度再高也只占 2 条，X 不会被热度更高的国外新闻挤掉
  // 2 China + 2 global incl. 1 from X: hotter China news still gets only 2 slots, and X is not crowded out
  const regional = [
    makeStored({ title: 'cn1', heat: 95, topic: 'cn1', region: 'cn', source: '量子位' }),
    makeStored({ title: 'cn2', heat: 94, topic: 'cn2', region: 'cn', source: '雷峰网' }),
    makeStored({ title: 'cn3', heat: 93, topic: 'cn3', region: 'cn', source: 'IT之家' }),
    makeStored({ title: 'g1', heat: 60, topic: 'g1' }),
    makeStored({ title: 'g2', heat: 50, topic: 'g2', source: 'The Verge' }),
    makeStored({ title: 'x1', heat: 30, topic: 'x1', source: 'X' }),
  ];
  const regionQuotas = [
    { min: 2, match: (a: StoredArticle) => a.region === 'cn' },
    { min: 2, match: (a: StoredArticle) => a.region !== 'cn' },
    { min: 1, match: (a: StoredArticle) => a.source === 'X' },
  ];
  assert.deepEqual(
    selectDiverse(regional, 4, regionQuotas).map((a) => a.title),
    ['cn1', 'cn2', 'g1', 'x1'],
  );
  // 国外候选不够时由国内补足 / China fills in when global candidates run short
  assert.equal(selectDiverse(regional.slice(0, 4), 4, regionQuotas).length, 4);

  const prolific = [90, 85, 80].map((heat, i) => makeStored({ title: `p${i}`, heat, topic: `p${i}`, source: 'IT之家' }));
  assert.deepEqual(
    selectDiverse([...prolific, makeStored({ title: 'tc', heat: 10, topic: 'tc' })], 3, [], 2).map((a) => a.title),
    ['p0', 'p1', 'tc'],
  );
});
