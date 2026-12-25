// Offline test suite for @preternix/sdk against a real local mock of the Apify API.
// Every test id (T01..T23) has a twin with the same id and title in python/tests/test_sdk.py.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ACTORS,
  COMPAT_SHA256,
  DEFAULTS,
  PREVIOUS_ACTORS,
  PreternixApiError,
  PreternixAuthError,
  PreternixBudgetError,
  PreternixClient,
  PreternixError,
  PreternixRunError,
  PreternixTimeoutError,
  PreternixValidationError,
  VERSION,
  estimateUsd,
} from '../dist/index.js';
import * as mapper from '@preternix/sdk/compat';
import { TOKEN, startMock } from './mock-apify.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG = join(HERE, '..');
const SOURCE = join(PKG, '..', '..', 't7501-dropin-migrator-v2');
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
const CASES = readJson(join(HERE, 'fixtures/cases.json'));
const GOLDEN = readJson(join(HERE, 'fixtures/golden.json'));

// The 23 Preternix Actors: SDK method, Store name, immutable Actor ID, list price per 1,000 rows (Free, Business).
const EXPECTED = [
  ['googleMaps', 'search', 'google-maps-scraper', 'tCSAxbHnQ5BBxJOFK', 0.07, 0.05],
  ['googleMaps', 'reviews', 'google-maps-reviews-scraper', 'ncYI1IULrE3QcWDZj', 0.035, 0.025],
  ['instagram', 'scrape', 'instagram-scraper', 'wUmOKV5HV0IaQ4r4d', 0.08, 0.08],
  ['instagramReels', 'search', 'instagram-reels-search', 'snzcjRT2aFXVctn7N', 0.65, 0.49],
  ['instagram', 'profiles', 'instagram-profile-scraper', '1KZWzXLQKCUEM7zyC', 0.49, 0.45],
  ['instagram', 'related', 'instagram-related-profiles', 'niC7VIZ1k3kvCIDvp', 0.29, 0.25],
  ['tiktok', 'scrape', 'tiktok-scraper', 'vWLDh80tLmggRWba3', 0.17, 0.15],
  ['tiktok', 'search', 'tiktok-search-api', '1SpIR6vF0cL8oUfaU', 0.15, 0.12],
  ['tiktok', 'comments', 'tiktok-comments-scraper', 'ta2wlC3ylMM9Gio8v', 0.15, 0.1],
  ['youtube', 'scrape', 'youtube-scraper', '5VwXmeTWZgeo0fxXf', 0.25, 0.19],
  ['youtube', 'transcripts', 'youtube-transcript-scraper', 'OWaOXhgz5ctv4lyHA', 0.39, 0.29],
  ['youtube', 'captions', 'youtube-captions-api', 'NT1UycXdUM4S3eSxK', 0.39, 0.29],
  ['linkedin', 'jobs', 'linkedin-jobs-search', '0IXbIKrdAJaQ1rQVM', 0.055, 0.049],
  ['jobs', 'google', 'google-jobs-scraper', 'VPN5NmiGYyJmwG9Xd', 0.25, 0.19],
  ['jobs', 'boards', 'all-in-one-job-board-scraper', '3e5hxoFyQQTjDtR0A', 0.19, 0.15],
  ['reddit', 'search', 'reddit-scraper', 'avf0RUdxmNzcfNrQL', 0.07, 0.05],
  ['reddit', 'comments', 'reddit-comments-scraper', 'ahyFINjmc7xFdFeLg', 0.15, 0.12],
  ['reddit', 'subreddits', 'subreddit-scraper', 'sh3I1h9R7jsOPPUOt', 0.07, 0.05],
  ['amazon', 'products', 'amazon-scraper', 'GsN8igy4o34xIpKM8', 0.25, 0.19],
  ['facebook', 'posts', 'facebook-posts-scraper', 'XGivOUAkUfVQgA5h9', 0.45, 0.34],
  ['facebook', 'comments', 'facebook-comments-scraper', 'zr30S8WDFvgRPbIBF', 0.15, 0.12],
  ['metaAds', 'search', 'meta-ad-library', 'wzZZyjZ3cBiGxpCix', 0.13, 0.1],
  ['googleSearch', 'search', 'google-search-scraper', 'uc5ZtP1Rj3ehlCb5K', 0.18, 0.12],
];

const FAST = { retryDelayMs: 1, maxRetryDelayMs: 5 };

async function withMock(scenario, fn, clientOptions = {}) {
  const mock = await startMock(scenario);
  try {
    const client = new PreternixClient({ token: TOKEN, baseUrl: mock.url, ...FAST, ...clientOptions });
    await fn(mock, client);
  } finally {
    await mock.close();
  }
}

const starts = (mock) => mock.find('POST', /^\/v2\/acts\/[^/]+\/runs$/);
const polls = (mock) => mock.find('GET', /^\/v2\/actor-runs\/[^/]+$/);
const aborts = (mock) => mock.find('POST', /^\/v2\/actor-runs\/[^/]+\/abort$/);
const pages = (mock) => mock.find('GET', /^\/v2\/datasets\/[^/]+\/items$/);

/** Rows that fill every column a column map reads, so each map entry is exercised. */
function sampleRows(pairId) {
  const pair = mapper.PAIRS.pairs[pairId];
  const row = {};
  for (const key of pair.output.keep ?? []) row[key] = `${key}-value`;
  for (const [, source] of pair.output.map ?? []) {
    const candidates = source === '*' ? [] : typeof source === 'string' ? [source] : source.map((c) => (Array.isArray(c) ? c[0] : c));
    for (const path of candidates) {
      const parts = path.split('.');
      let cur = row;
      for (const part of parts.slice(0, -1)) cur = cur[part] && typeof cur[part] === 'object' ? cur[part] : (cur[part] = {});
      if (!(parts.at(-1) in cur)) cur[parts.at(-1)] = 42;
    }
  }
  return [row, { ...row, extraColumn: 'kept in merge mode' }];
}

test('T01 sends the token as a Bearer header and never in the URL', async () => {
  await withMock({}, async (mock, client) => {
    const run = await client.googleMaps.search({ searchStringsArray: ['dentist'], locationQuery: 'Austin, TX' });
    await run.collect();
    assert.ok(mock.requests.length >= 3);
    for (const r of mock.requests) {
      assert.equal(r.headers.authorization, `Bearer ${TOKEN}`);
      assert.ok(!r.url.includes(TOKEN), `token leaked in ${r.url}`);
      assert.ok(!('token' in r.query));
    }
  });
});

test('T02 refuses to start without a token and reads APIFY_TOKEN', async () => {
  const saved = process.env.APIFY_TOKEN;
  try {
    delete process.env.APIFY_TOKEN;
    assert.throws(() => new PreternixClient(), PreternixAuthError);
    assert.throws(() => new PreternixClient({ token: '' }), PreternixAuthError);
    for (const token of ['  ', 'Bearer sample', 'two\nlines']) {
      assert.throws(() => new PreternixClient({ token }), PreternixAuthError);
    }
    process.env.APIFY_TOKEN = '  ' + TOKEN + '\n';
    const mock = await startMock();
    try {
      const run = await new PreternixClient({ baseUrl: mock.url }).tiktok.search({ keywords: ['skincare'] });
      assert.equal(run.status, 'SUCCEEDED');
      assert.equal(starts(mock)[0].headers.authorization, `Bearer ${TOKEN}`);
    } finally {
      await mock.close();
    }
  } finally {
    if (saved === undefined) delete process.env.APIFY_TOKEN;
    else process.env.APIFY_TOKEN = saved;
  }
});

test('T03 maps HTTP 401 and 403 to PreternixAuthError without retries and hides the token', async () => {
  const mock = await startMock();
  try {
    const bad = new PreternixClient({ token: 'wrong-token', baseUrl: mock.url, ...FAST });
    await assert.rejects(bad.reddit.search({ searches: ['rust'] }), (err) => {
      assert.ok(err instanceof PreternixAuthError && err instanceof PreternixError);
      assert.equal(err.httpStatus, 401);
      return true;
    });
    assert.equal(mock.requests.length, 1);
    mock.fail('POST', /\/runs$/, { status: 403, type: 'insufficient-permissions', message: `Token ${TOKEN} cannot run this Actor` });
    const client = new PreternixClient({ token: TOKEN, baseUrl: mock.url, ...FAST });
    await assert.rejects(client.reddit.search({ searches: ['rust'] }), (err) => {
      assert.ok(err instanceof PreternixAuthError);
      assert.equal(err.httpStatus, 403);
      assert.ok(!err.message.includes(TOKEN));
      assert.ok(err.message.includes('***'));
      return true;
    });
    assert.equal(mock.requests.length, 2);
  } finally {
    await mock.close();
  }
});

test('T04 every method starts its Actor by immutable Actor ID', async () => {
  await withMock({}, async (mock, client) => {
    for (const [res, method, , id] of EXPECTED) {
      const input = (method === 'search' && res === 'googleSearch') || (res === 'jobs' && method === 'google') ? { queries: ['coffee'] } : {};
      const run = await client[res][method](input, { waitSecs: 0 });
      assert.equal(run.actorId, id);
      assert.equal(starts(mock).at(-1).path, `/v2/acts/${id}/runs`);
    }
    assert.equal(starts(mock).length, 23);
    for (const ref of ['google-maps-scraper', 'deepmine/google-maps-scraper', 'deepmine~google-maps-scraper', 'tCSAxbHnQ5BBxJOFK', 'https://apify.com/deepmine/google-maps-scraper']) {
      await client.actor(ref).start({ searchStringsArray: ['cafe'] });
      assert.equal(starts(mock).at(-1).path, '/v2/acts/tCSAxbHnQ5BBxJOFK/runs');
    }
    assert.ok(mock.requests.every((r) => !r.path.includes('~') && !r.path.includes('deepmine')));
    assert.throws(() => client.actor('compass/crawler-google-places'), PreternixValidationError);
  });
});

test('T05 catalog matches the 23 Actor IDs, 20 previous Actors and live prices', () => {
  assert.equal(Object.keys(ACTORS).length, 23);
  assert.equal(Object.keys(PREVIOUS_ACTORS).length, 20);
  for (const [res, method, name, id, free, business] of EXPECTED) {
    const a = ACTORS[name];
    assert.equal(a.id, id);
    assert.equal(a.method, `${res}.${method}`);
    assert.equal(a.storeName, `deepmine/${name}`);
    assert.equal(a.defaultMemoryMbytes, 512);
    assert.equal(a.pricePer1000Usd.FREE, free);
    assert.equal(a.pricePer1000Usd.GOLD, business);
  }
  for (const p of Object.values(PREVIOUS_ACTORS)) {
    assert.equal(ACTORS[p.replacedBy].id, p.replacedById);
    assert.ok(ACTORS[p.replacedBy].compatActors.includes(p.actor));
  }
  for (const a of Object.values(ACTORS)) assert.doesNotMatch(`${a.name} ${a.title}`, /onlyfans|fansly|adult|nsfw/i);
  if (!existsSync(SOURCE)) return;
  const catalog = readJson(join(SOURCE, 'data/catalog.json'));
  const snap = readJson(join(SOURCE, 'data/live-snapshot.json'));
  assert.equal(catalog.rivals.length, 20);
  for (const r of catalog.rivals) {
    const p = PREVIOUS_ACTORS[r.rival];
    assert.deepEqual([p.actorId, p.replacedById, ACTORS[p.replacedBy].storeName], [r.rivalId, r.targetId, r.target]);
  }
  const native = readJson(join(PKG, '..', 'tools', 'native-snapshot.json'));
  for (const a of Object.values(ACTORS)) {
    const live = snap.actors[a.storeName] ?? native.actors[a.storeName];
    assert.equal(a.compatActors.length === 0, a.storeName in native.actors, a.storeName);
    assert.equal(live.id, a.id);
    for (const [event, info] of Object.entries(live.pricing.events)) {
      for (const tier of ['FREE', 'BRONZE', 'SILVER', 'GOLD']) assert.equal(a.events[event].usd[tier], Number(info.usd[tier]));
    }
  }
  const table = readFileSync(join(SOURCE, 'README.md'), 'utf8').split('<!-- BEGIN SUPPORTED -->')[1].split('<!-- END SUPPORTED -->')[0];
  for (const line of table.split('\n').filter((l) => l.startsWith('| ') && l.includes('`deepmine/'))) {
    const cells = line.split('|').map((c) => c.trim());
    const id = cells[4].replaceAll('`', '');
    const [free, business] = cells[6].replaceAll('*', '').split(' / ').map((s) => Number(s.replace('$', '')));
    const a = Object.values(ACTORS).find((x) => x.id === id);
    assert.deepEqual([a.pricePer1000Usd.FREE, a.pricePer1000Usd.GOLD], [free, business], line);
  }
});

test('the README opening table quotes the catalog prices', () => {
  const lead = readFileSync(new URL('../README.md', import.meta.url), 'utf8').split('## Install')[0];
  const rows = [...lead.matchAll(/^\| [^|]+ \| `([^`]+)` \| `client\.([\w.]+)\(\)` \| \$[\d.]+ to \*\*\$([\d.]+)\*\* \| \$[\d.]+ to \*\*\$([\d.]+)\*\* \| \*\*\d+x\*\* \|$/gm)];
  assert.equal(rows.length, 10);
  for (const [line, previous, method, starter, business] of rows) {
    const actor = ACTORS[PREVIOUS_ACTORS[previous.toLowerCase()].replacedBy];
    assert.equal(actor.method, method, line);
    assert.deepEqual([actor.pricePer1000Usd.BRONZE, actor.pricePer1000Usd.GOLD], [Number(starter), Number(business)], line);
  }
});

test('T06 sends 512 MB memory, a 5 USD spend cap and the input as JSON by default', async () => {
  await withMock({}, async (mock, client) => {
    const input = { keywords: 'data engineer', location: 'Berlin', maxResults: 50 };
    await client.linkedin.jobs(input);
    const [start] = starts(mock);
    assert.deepEqual(start.query, { memory: '512', maxTotalChargeUsd: '5' });
    assert.deepEqual(start.body, input);
    assert.match(start.headers['content-type'], /^application\/json/);
    assert.equal(DEFAULTS.memoryMbytes, 512);
    assert.equal(DEFAULTS.maxTotalChargeUsd, 5);
  });
});

test('T07 per-call and client options override the defaults', async () => {
  await withMock({}, async (mock, client) => {
    await client.amazon.products({ keywords: ['usb c hub'] }, { maxTotalChargeUsd: 2.5, memoryMbytes: 1024, timeoutSecs: 120, build: 'beta' });
    assert.deepEqual(starts(mock).at(-1).query, { memory: '1024', timeout: '120', maxTotalChargeUsd: '2.5', build: 'beta' });
    await client.amazon.products({}, { maxTotalChargeUsd: null });
    assert.deepEqual(starts(mock).at(-1).query, { memory: '512' });
    await client.amazon.products({}, { maxTotalChargeUsd: Infinity });
    assert.deepEqual(starts(mock).at(-1).query, { memory: '512' });
    const tuned = new PreternixClient({ token: TOKEN, baseUrl: mock.url, maxTotalChargeUsd: 1, memoryMbytes: 256, timeoutSecs: 60 });
    await tuned.amazon.products({});
    assert.deepEqual(starts(mock).at(-1).query, { memory: '256', timeout: '60', maxTotalChargeUsd: '1' });
    const uncapped = new PreternixClient({ token: TOKEN, baseUrl: mock.url, maxTotalChargeUsd: null });
    await uncapped.amazon.products({});
    assert.deepEqual(starts(mock).at(-1).query, { memory: '512' });
  });
});

test('T08 rejects bad options before sending anything', async () => {
  await withMock({}, async (mock, client) => {
    const bad = [
      [{}, { memoryMbytes: 300 }], [{}, { memoryMbytes: 64 }], [{}, { memoryMbytes: 65536 }],
      [{}, { maxTotalChargeUsd: 0 }], [{}, { maxTotalChargeUsd: -1 }], [{}, { maxTotalChargeUsd: NaN }], [{}, { maxTotalChargeUsd: '5' }],
      [{}, { timeoutSecs: 0 }], [{}, { waitSecs: -1 }], [{}, { compat: 'bogus' }],
      [{}, { compat: 'rival', compatActor: 'apify/instagram-scraper' }], [['not', 'an', 'object'], {}],
    ];
    for (const [input, options] of bad) {
      await assert.rejects(client.googleMaps.search(input, options), PreternixValidationError, JSON.stringify(options));
    }
    assert.throws(() => new PreternixClient({ token: TOKEN, memoryMbytes: 100 }), PreternixValidationError);
    assert.throws(() => new PreternixClient({ token: TOKEN, maxTotalChargeUsd: 0 }), PreternixValidationError);
    assert.equal(mock.requests.length, 0);
  });
});

test('T09 maps HTTP 402 and usage-limit refusals to PreternixBudgetError without retries', async () => {
  await withMock({}, async (mock, client) => {
    mock.fail('POST', /\/runs$/, { status: 402, type: 'not-enough-usage-to-run-paid-actor', message: 'You do not have enough usage left.' });
    await assert.rejects(client.youtube.transcripts({ urls: ['https://www.youtube.com/watch?v=IELMSD2kdmk'] }), (err) => {
      assert.ok(err instanceof PreternixBudgetError);
      assert.equal(err.httpStatus, 402);
      assert.equal(err.type, 'not-enough-usage-to-run-paid-actor');
      return true;
    });
    assert.equal(starts(mock).length, 1);
    mock.fail('POST', /\/runs$/, { status: 400, type: 'max-total-charge-usd-below-minimum', message: 'The spend cap is below the minimum.' });
    await assert.rejects(client.youtube.transcripts({}), PreternixBudgetError);
    assert.equal(starts(mock).length, 2);
    assert.equal(mock.state.runs.size, 0);
  });
});

test('T10 reports charged USD and whether the spend cap stopped the run', async () => {
  const pricing = { pricingModel: 'PAY_PER_EVENT', pricingPerEvent: { actorChargeEvents: { 'apify-default-dataset-item': { eventTitle: 'Place', eventPriceUsd: 0.00007 } } } };
  let count = 71428;
  await withMock({ finishExtras: () => ({ chargedEventCounts: { 'apify-default-dataset-item': count }, pricingInfo: pricing }) }, async (mock, client) => {
    const capped = await client.googleMaps.search({ searchStringsArray: ['dentist'] });
    assert.equal(capped.maxTotalChargeUsd, 5);
    assert.equal(capped.chargedUsd, 4.99996);
    assert.equal(capped.budgetReached, true);
    count = 1000;
    const small = await client.googleMaps.search({ searchStringsArray: ['dentist'] });
    assert.equal(small.chargedUsd, 0.07);
    assert.equal(small.budgetReached, false);
    const uncapped = await client.googleMaps.search({}, { maxTotalChargeUsd: null });
    assert.equal(uncapped.maxTotalChargeUsd, undefined);
    assert.equal(uncapped.budgetReached, false);
  });
});

test('T11 pages through every dataset row with offset and limit', async () => {
  const rows = Array.from({ length: 2345 }, (_, i) => ({ i }));
  await withMock({ rows: () => rows }, async (mock, client) => {
    const run = await client.tiktok.scrape({ hashtags: ['fyp'] });
    const seen = [];
    for await (const row of run.items()) seen.push(row.i);
    assert.deepEqual(seen, rows.map((r) => r.i));
    assert.deepEqual(pages(mock).map((p) => [p.query.offset, p.query.limit, p.query.skipHidden]), [['0', '1000', 'true'], ['1000', '1000', 'true'], ['2000', '1000', 'true']]);
    const before = pages(mock).length;
    const limited = await run.collect({ limit: 1500, pageSize: 1000 });
    assert.equal(limited.length, 1500);
    assert.deepEqual(pages(mock).slice(before).map((p) => [p.query.offset, p.query.limit]), [['0', '1000'], ['1000', '500']]);
    const tail = await run.collect({ offset: 2300, pageSize: 100 });
    assert.deepEqual(tail.map((r) => r.i), rows.slice(2300).map((r) => r.i));
    const picked = await run.collect({ limit: 2, fields: ['i'] });
    assert.equal(pages(mock).at(-1).query.fields, 'i');
    assert.equal(picked.length, 2);
  });
});

test('T12 waits with waitForFinish polls until the run succeeds', async () => {
  await withMock({ pollsToFinish: 3 }, async (mock, client) => {
    const run = await client.facebook.posts({ startUrls: [{ url: 'https://www.facebook.com/nasa' }] });
    assert.equal(run.status, 'SUCCEEDED');
    assert.equal(run.succeeded, true);
    assert.equal(polls(mock).length, 3);
    for (const p of polls(mock)) assert.equal(p.query.waitForFinish, '60');
    const started = await client.facebook.comments({ startUrls: [{ url: 'https://www.facebook.com/nasa/posts/1' }] }, { waitSecs: 0 });
    assert.equal(started.status, 'RUNNING');
    await started.wait();
    assert.equal(started.status, 'SUCCEEDED');
  });
});

test('T13 aborts the run when the wait times out', async () => {
  await withMock({ neverFinish: true }, async (mock, client) => {
    const began = Date.now();
    await assert.rejects(client.metaAds.search({ searchQueries: ['running shoes'] }, { waitSecs: 0.3 }), (err) => {
      assert.ok(err instanceof PreternixTimeoutError && err instanceof PreternixRunError);
      assert.equal(err.aborted, true);
      assert.equal(err.run.status, 'ABORTED');
      assert.equal(err.runStatus, 'ABORTED');
      return true;
    });
    assert.ok(Date.now() - began < 5000);
    assert.equal(aborts(mock).length, 1);
    assert.equal(aborts(mock)[0].query.gracefully, undefined);
  });
  await withMock({ neverFinish: true, abortStatus: 'SUCCEEDED' }, async (mock, client) => {
    const run = await client.metaAds.search({ searchQueries: ['trail shoes'] }, { waitSecs: 0.2 });
    assert.equal(run.status, 'SUCCEEDED');
    assert.equal(aborts(mock).length, 1);
  });
});

test('T14 keeps the run going when abortOnTimeout is false and can reattach to it', async () => {
  await withMock({ neverFinish: true }, async (mock, client) => {
    let runId;
    await assert.rejects(client.instagramReels.search({ keywords: ['latte art'] }, { waitSecs: 0.2, abortOnTimeout: false }), (err) => {
      assert.ok(err instanceof PreternixTimeoutError);
      assert.equal(err.aborted, false);
      assert.equal(err.run.status, 'RUNNING');
      runId = err.run.id;
      return true;
    });
    assert.equal(aborts(mock).length, 0);
    const again = await client.run(runId);
    assert.equal(again.status, 'RUNNING');
    assert.equal(again.actorName, 'instagram-reels-search');
    await again.abort();
    assert.equal(again.status, 'ABORTED');
  }, { abortOnTimeout: true });
});

test('T15 run.abort() aborts a running run, gracefully when asked', async () => {
  await withMock({ neverFinish: true }, async (mock, client) => {
    const run = await client.youtube.scrape({ searchQueries: ['espresso'] }, { waitSecs: 0 });
    assert.equal(run.finished, false);
    await run.abort({ gracefully: true });
    assert.equal(run.status, 'ABORTED');
    assert.equal(run.finished, true);
    assert.deepEqual(aborts(mock).map((a) => [a.path, a.query.gracefully]), [[`/v2/actor-runs/${run.id}/abort`, 'true']]);
  });
});

test('T16 throws PreternixRunError for FAILED and TIMED-OUT runs and keeps their rows readable', async () => {
  for (const status of ['FAILED', 'TIMED-OUT']) {
    await withMock({ finalStatus: status, finishExtras: () => ({ statusMessage: 'Something broke' }) }, async (mock, client) => {
      const err = await client.reddit.search({ searches: ['espresso'] }).then(() => undefined, (e) => e);
      assert.ok(err instanceof PreternixRunError && !(err instanceof PreternixTimeoutError));
      assert.equal(err.runStatus, status);
      assert.match(err.message, /Something broke/);
      assert.deepEqual(await err.run.collect(), [{ n: 1 }, { n: 2 }, { n: 3 }]);
    });
  }
});

test('T17 retries reads and rate limits but never repeats a run start that may have reached Apify', async () => {
  await withMock({}, async (mock, client) => {
    mock.fail('GET', /^\/v2\/actor-runs\/[^/]+$/, { status: 500, times: 1 });
    mock.fail('GET', /^\/v2\/actor-runs\/[^/]+$/, { status: 503, times: 1 });
    const run = await client.googleSearch.search({ queries: ['coffee'] });
    assert.equal(run.status, 'SUCCEEDED');
    assert.equal(polls(mock).length, 3);

    mock.fail('GET', /\/items$/, { status: 429, type: 'rate-limit-exceeded', headers: { 'Retry-After': '1' } });
    const began = Date.now();
    assert.equal((await run.collect()).length, 3);
    assert.ok(Date.now() - began >= 900, 'Retry-After was not honored');

    mock.fail('POST', /\/runs$/, { status: 500 });
    await assert.rejects(client.googleSearch.search({ queries: ['tea'] }), (err) => {
      assert.ok(err instanceof PreternixApiError);
      assert.match(err.message, /may have started/);
      return true;
    });
    assert.equal(starts(mock).length, 2);

    mock.fail('POST', /\/runs$/, { status: 429, type: 'rate-limit-exceeded' });
    const before = mock.state.runs.size;
    await client.googleSearch.search({ queries: ['matcha'] });
    assert.equal(starts(mock).length, 4);
    assert.equal(mock.state.runs.size, before + 1);
  });

  const mock = await startMock();
  try {
    let calls = 0;
    const refusedOnce = async (url, init) => {
      calls += 1;
      if (calls === 1) throw new TypeError('fetch failed', { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) });
      return fetch(url, init);
    };
    const client = new PreternixClient({ token: TOKEN, baseUrl: mock.url, fetch: refusedOnce, ...FAST });
    await client.tiktok.comments({ videos: ['https://www.tiktok.com/@a/video/1'] }, { waitSecs: 0 });
    assert.equal(mock.state.runs.size, 1);

    const resetOnStart = async (url, init) => {
      if (init.method === 'POST') throw new TypeError('fetch failed', { cause: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }) });
      return fetch(url, init);
    };
    const flaky = new PreternixClient({ token: TOKEN, baseUrl: mock.url, fetch: resetOnStart, ...FAST });
    await assert.rejects(flaky.tiktok.comments({}), (err) => err instanceof PreternixApiError && /may have started/.test(err.message));
    assert.equal(mock.state.runs.size, 1);
  } finally {
    await mock.close();
  }
});

test('T18 maps invalid input and unknown runs to PreternixApiError with the Apify message', async () => {
  await withMock({}, async (mock, client) => {
    mock.fail('POST', /\/runs$/, { status: 400, type: 'invalid-input', message: 'Input is not valid: Field input.queries is required' });
    await assert.rejects(client.googleSearch.search({ queries: [] }), (err) => {
      assert.ok(err instanceof PreternixApiError);
      assert.equal(err.httpStatus, 400);
      assert.equal(err.type, 'invalid-input');
      assert.match(err.message, /Field input\.queries is required/);
      return true;
    });
    assert.equal(starts(mock).length, 1);
    await assert.rejects(client.run('NOPE0000000000000'), (err) => err instanceof PreternixApiError && err.httpStatus === 404);
  });
});

test('T19 compat returns the exact golden columns of the Actor used before', async () => {
  const rowsFor = { current: [] };
  await withMock({ rows: () => rowsFor.current }, async (mock, client) => {
    assert.equal(Object.keys(GOLDEN).length, 11);
    for (const [pairId, cs] of Object.entries(CASES)) {
      const previous = mapper.PAIRS.pairs[pairId].rival;
      const name = PREVIOUS_ACTORS[previous].replacedBy;
      rowsFor.current = cs.ourRows;
      const run = await client.actor(name).call({}, { compat: 'rival', compatActor: previous });
      assert.deepEqual(await run.collect(), GOLDEN[pairId].rivalRows, `${pairId} rival`);
      assert.deepEqual(await run.collect({ compat: 'merge' }), GOLDEN[pairId].mergeRows, `${pairId} merge`);
      assert.deepEqual(await run.collect({ compat: false }), cs.ourRows, `${pairId} plain`);
    }
    rowsFor.current = CASES['curious-coder-linkedin-jobs-scraper'].ourRows;
    const plain = await client.linkedin.jobs({ keywords: 'data' });
    assert.deepEqual(await plain.collect(), rowsFor.current);
    const byDefault = await client.linkedin.jobs({ keywords: 'data' }, { compat: 'rival' });
    assert.deepEqual(await byDefault.collect(), GOLDEN['curious-coder-linkedin-jobs-scraper'].rivalRows);
  });
});

test('T20 compat matches the bundled column mapper for all 20 previous Actors', async () => {
  const bytes = readFileSync(join(PKG, 'dist/vendor/preternix_compat.mjs'));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), COMPAT_SHA256);
  if (existsSync(SOURCE)) assert.ok(bytes.equals(readFileSync(join(SOURCE, 'compat/preternix_compat.mjs'))));
  assert.equal(mapper.listPairs().length, 20);
  const rowsFor = { current: [] };
  await withMock({ rows: () => rowsFor.current }, async (mock, client) => {
    for (const p of Object.values(PREVIOUS_ACTORS)) {
      rowsFor.current = sampleRows(mapper.pairFor(p.actor));
      const run = await client.actor(p.replacedBy).call({}, { compat: 'rival', compatActor: p.actor });
      const got = await run.collect();
      assert.deepEqual(got, mapper.normalizeRows(p.actor, rowsFor.current), p.actor);
      assert.ok(Object.keys(got[0]).length > 0, `${p.actor} mapped no columns`);
      assert.deepEqual(await run.collect({ compat: 'merge' }), mapper.normalizeRows(p.actor, rowsFor.current, { mode: 'merge' }), `${p.actor} merge`);
    }
  });
});

test('T21 dropIn converts a saved input, runs the replacement by ID and keeps the old columns', async () => {
  const rows = CASES['valig-linkedin-jobs-scraper'].ourRows;
  await withMock({ rows: () => rows }, async (mock, client) => {
    const saved = { title: 'Data Engineer', keywords: 'data engineer', location: 'Berlin', limit: 50, datePosted: 'r86400', companyName: 'Acme', easyApply: true, splitByLocation: true };
    const expected = mapper.toPreternixInput('valig/linkedin-jobs-scraper', saved);
    const dropIn = client.dropIn('valig~linkedin-jobs-scraper');
    assert.equal(dropIn.actor.id, '0IXbIKrdAJaQ1rQVM');
    assert.deepEqual(await dropIn.convertInput(saved), { input: expected.input, warnings: expected.warnings });
    assert.equal(mock.requests.length, 0);
    const run = await dropIn.call(saved);
    const [start] = starts(mock);
    assert.equal(start.path, '/v2/acts/0IXbIKrdAJaQ1rQVM/runs');
    assert.deepEqual(start.body, expected.input);
    assert.deepEqual(start.query, { memory: '512', maxTotalChargeUsd: '5' });
    assert.deepEqual(run.inputWarnings, expected.warnings);
    assert.deepEqual(await run.collect(), mapper.normalizeRows('valig/linkedin-jobs-scraper', rows));
    assert.deepEqual(await (await dropIn.call(saved, { compat: false })).collect(), rows);
    assert.equal(client.dropIn('https://apify.com/compass/crawler-google-places').actor.id, 'tCSAxbHnQ5BBxJOFK');
    assert.throws(() => client.dropIn('someone/unknown-scraper'), PreternixValidationError);
  });
});

test('T22 estimates list prices per plan for spend caps', () => {
  assert.equal(estimateUsd('google-maps-scraper', 100000), 7);
  assert.equal(estimateUsd('google-maps-scraper', 100000, 'business'), 5);
  assert.equal(estimateUsd('linkedin-jobs-search', 100000, 'business'), 4.9);
  assert.equal(estimateUsd('linkedin-jobs-search', 100000, 'starter'), 5.5);
  assert.equal(estimateUsd('google-maps-reviews-scraper', 1234), 0.04319);
  assert.equal(estimateUsd('youtube-transcript-scraper', 0), 0);
  assert.throws(() => estimateUsd('google-maps-scraper', 10, 'gold'), PreternixValidationError);
  assert.throws(() => estimateUsd('google-maps-scraper', -1), PreternixValidationError);
  assert.throws(() => estimateUsd('unknown-actor', 10), PreternixValidationError);
});

test('T23 identifies itself with the SDK version in the User-Agent header', async () => {
  const pkg = readJson(join(PKG, 'package.json'));
  assert.equal(VERSION, pkg.version);
  await withMock({}, async (mock, client) => {
    await client.googleMaps.reviews({ placeIds: ['ChIJN1t_tDeuEmsRUsoyG83frY4'] }, { waitSecs: 0 });
    assert.equal(mock.requests[0].headers['user-agent'], `preternix-sdk-js/${VERSION} my-app/2.1`);
  }, { userAgent: 'my-app/2.1' });
});

test('T24 Actors without a column map run with Preternix columns and refuse compat before starting', async () => {
  await withMock({}, async (mock, client) => {
    for (const name of ['instagram-related-profiles', 'youtube-captions-api', 'reddit-comments-scraper', 'subreddit-scraper', 'google-jobs-scraper', 'all-in-one-job-board-scraper']) {
      assert.deepEqual(ACTORS[name].compatActors, []);
    }
    await assert.rejects(client.reddit.comments({ startUrls: [{ url: 'https://www.reddit.com/r/a/comments/1/' }] }, { compat: 'rival' }), PreternixValidationError);
    await assert.rejects(client.jobs.google({ queries: ['nurse'] }, { compat: 'merge' }), /no column map/);
    assert.equal(starts(mock).length, 0);
    const run = await client.youtube.captions({ urls: ['https://www.youtube.com/watch?v=9bZkp7q19f0'] }, { waitSecs: 0 });
    assert.equal(run.actorId, 'NT1UycXdUM4S3eSxK');
    assert.deepEqual(starts(mock).at(-1).query, { memory: '512', maxTotalChargeUsd: '5' });
  });
});
