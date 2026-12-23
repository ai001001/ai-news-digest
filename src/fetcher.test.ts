import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseAlgoliaHits, parseXTweets } from './fetcher.js';

const feed = { name: 'Hacker News', url: 'https://hnrss.org/newest?q=AI', topByPoints: 3 };

test('parseAlgoliaHits 映射字段并为 Ask HN 生成讨论页链接 / maps fields and links Ask HN to the discussion page', () => {
  const json = JSON.stringify({
    hits: [
      { objectID: '1', title: 'Story', url: 'https://example.com/a', created_at: '2026-11-14T10:00:00Z', points: 42, num_comments: 7 },
      { objectID: '2', title: 'Ask HN: AI?', url: null, story_text: '<p>Hello &amp; bye</p>', created_at: '2026-11-14T11:00:00Z', points: null, num_comments: null },
      { objectID: '3', title: null, created_at: '2026-11-14T11:00:00Z' },
    ],
  });
  const articles = parseAlgoliaHits(json, feed);
  assert.equal(articles.length, 2);
  assert.equal(articles[0].link, 'https://example.com/a');
  assert.equal(articles[0].points, 42);
  assert.equal(articles[0].comments, 7);
  assert.equal(articles[1].link, 'https://news.ycombinator.com/item?id=2');
  assert.equal(articles[1].description, 'Hello & bye');
  assert.equal(articles[1].points, 0);
});

test('parseAlgoliaHits 在缺少 hits 时抛错 / throws when hits is missing', () => {
  assert.throws(() => parseAlgoliaHits('{}', feed));
});

test('parseXTweets 生成推文标题与链接，过滤低赞推文 / parseXTweets builds titles and links and skips low-like tweets', () => {
  const feed = { name: 'X', url: 'https://api.x.com/2/tweets/search/recent', kind: 'x' as const, topByPoints: 3 };
  const json = JSON.stringify({
    data: [
      {
        id: '1',
        text: 'Introducing GPT-6. Our most capable model yet &amp; more https://t.co/abc',
        created_at: '2026-12-23T10:00:00.000Z',
        author_id: 'u1',
        public_metrics: { like_count: 5000, retweet_count: 800 },
        entities: { urls: [{ url: 'https://t.co/abc', expanded_url: 'https://openai.com/index/gpt-6' }] },
      },
      { id: '2', text: 'meh AI', created_at: '2026-12-23T10:00:00.000Z', author_id: 'u1', public_metrics: { like_count: 3 } },
    ],
    includes: { users: [{ id: 'u1', username: 'OpenAI' }] },
  });
  const [tweet, ...rest] = parseXTweets(json, feed);
  assert.equal(rest.length, 0);
  assert.equal(tweet.title, '@OpenAI: Introducing GPT-6.');
  assert.equal(tweet.link, 'https://x.com/OpenAI/status/1');
  assert.equal(tweet.description, 'Introducing GPT-6. Our most capable model yet & more');
  assert.equal(tweet.contextUrl, 'https://openai.com/index/gpt-6');
  assert.equal(tweet.likes, 5000);
  assert.equal(tweet.reposts, 800);
});

test('parseXTweets 无结果返回空，带 errors 时抛错 / parseXTweets returns [] on no results and throws on errors', () => {
  const feed = { name: 'X', url: 'https://api.x.com/2/tweets/search/recent', kind: 'x' as const };
  assert.deepEqual(parseXTweets(JSON.stringify({ meta: { result_count: 0 } }), feed), []);
  assert.throws(() => parseXTweets(JSON.stringify({ errors: [{ detail: 'Unauthorized' }] }), feed), /Unauthorized/);
});
