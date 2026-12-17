// Compile-time checks of the public types. `npm run typecheck` fails if any line marked @ts-expect-error compiles,
// or if any other line does not.
import {
  ACTORS,
  PreternixClient,
  PreternixRunError,
  estimateUsd,
  type ActorName,
  type DatasetItem,
  type GoogleSearchInput,
  type LinkedInJobsInput,
  type Run,
} from '../src/index.js';

declare const client: PreternixClient;

export async function typeChecks(): Promise<void> {
  const run: Run<DatasetItem> = await client.googleMaps.search({
    searchStringsArray: ['dentist'],
    locationQuery: 'Austin, TX, USA',
    maxCrawledPlacesPerSearch: 50,
    website: 'withWebsite',
    proxyConfiguration: { useApifyProxy: true, apifyProxyGroups: ['RESIDENTIAL'] },
  }, { maxTotalChargeUsd: 2, timeoutSecs: 600, waitSecs: 900, abortOnTimeout: true });
  for await (const row of run.items({ pageSize: 500 })) {
    const value: unknown = row['title'];
    void value;
  }
  const chargedUsd: number | undefined = run.chargedUsd;
  const reached: boolean = run.budgetReached;
  void chargedUsd;
  void reached;

  await client.linkedin.jobs({ keywords: 'data engineer', workplaceTypes: ['Remote', 'Hybrid'] }, { compat: 'rival', compatActor: 'valig/linkedin-jobs-scraper' });
  await client.reddit.search({ searches: ['espresso'] }, { compat: 'merge', compatActor: 'automation-lab/reddit-scraper' });
  await client.instagramReels.search({ username: 'natgeo' });
  await client.instagramReels.search({ username: ['natgeo', 'nasa'] });
  await client.googleSearch.search({ queries: ['coffee'] }, { maxTotalChargeUsd: null });
  await client.youtube.transcripts({ urls: ['https://www.youtube.com/watch?v=IELMSD2kdmk'] });
  await client.actor('google-maps-scraper').start({ searchStringsArray: ['cafe'] });

  const drop = client.dropIn('valig/linkedin-jobs-scraper');
  const job = await drop.convertInput({ title: 'Data Engineer', limit: 50 });
  const warnings: readonly { field: string; reason: string }[] = job.warnings;
  void warnings;

  const name: ActorName = 'tiktok-search-api';
  const id: string = ACTORS[name].id;
  const cap: number = estimateUsd(name, 5000, 'business');
  void id;
  void cap;

  try {
    await client.tiktok.search({ keywords: ['skincare'] });
  } catch (err) {
    if (err instanceof PreternixRunError) {
      const rows: DatasetItem[] = await err.run.collect();
      void rows;
    }
  }

  // @ts-expect-error not an allowed value of website
  await client.googleMaps.search({ website: 'sometimes' });
  // @ts-expect-error unknown input option (typo of searchStringsArray)
  await client.googleMaps.search({ searchStrings: ['typo'] });
  // @ts-expect-error column map of an Actor this Actor does not replace
  await client.linkedin.jobs({}, { compat: 'rival', compatActor: 'apify/instagram-scraper' });
  // @ts-expect-error Google Search Scraper needs queries
  await client.googleSearch.search();
  // @ts-expect-error queries is required
  const missing: GoogleSearchInput = {};
  void missing;
  // @ts-expect-error not an allowed list value
  const office: LinkedInJobsInput = { workplaceTypes: ['Office'] };
  void office;
  // @ts-expect-error not a compat mode
  await client.tiktok.search({}, { compat: 'yes' });
  // @ts-expect-error not an Apify plan
  estimateUsd('google-maps-scraper', 10, 'gold');
  // @ts-expect-error not a Preternix Actor
  estimateUsd('crawler-google-places', 10);
  // @ts-expect-error maxTotalChargeUsd is a number
  await client.amazon.products({}, { maxTotalChargeUsd: '5' });
}
