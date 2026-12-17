// A local mock of the Apify API v2 endpoints the SDK uses: start a run, read it, abort it and page through its
// dataset. Every request is recorded so tests can check paths, query parameters, headers and bodies.
import http from 'node:http';

export const TOKEN = 'test-token-7f3c9a1b2d4e';

const json = (res, status, body, headers = {}) => {
  const text = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(text);
};

const apiError = (res, status, type, message, headers) => json(res, status, { error: { type, message } }, headers);

const defaultRows = () => [{ n: 1 }, { n: 2 }, { n: 3 }];

/**
 * scenario:
 *   rows(actorId, input) -> dataset rows of each new run (default 3 rows)
 *   pollsToFinish        -> GET polls before the run finishes (default 1)
 *   finalStatus          -> status the run ends with (default SUCCEEDED)
 *   neverFinish          -> the run stays RUNNING until aborted
 *   finishExtras(run)    -> fields merged into the run when it finishes
 *   holdMs               -> how long a waitForFinish poll is held before answering (default 20)
 *   abortStatus          -> status an abort leaves the run in (default ABORTED; SUCCEEDED simulates a run that
 *                           finished on its own just before the abort)
 */
export async function startMock(scenario = {}) {
  const state = {
    scenario: { rows: defaultRows, pollsToFinish: 1, finalStatus: 'SUCCEEDED', neverFinish: false, holdMs: 20, ...scenario },
    requests: [],
    runs: new Map(),
    datasets: new Map(),
    failures: [],
    nextId: 1,
  };

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      handle(req, res, Buffer.concat(chunks).toString('utf8')).catch((err) => {
        json(res, 500, { error: { type: 'mock-crash', message: String(err?.stack || err) } });
      });
    });
  });

  async function handle(req, res, rawBody) {
    const url = new URL(req.url, 'http://mock');
    const query = Object.fromEntries(url.searchParams);
    let body;
    if (rawBody) {
      try { body = JSON.parse(rawBody); } catch { body = rawBody; }
    }
    const entry = { method: req.method, path: url.pathname, query, headers: req.headers, body, url: req.url };
    state.requests.push(entry);

    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      return apiError(res, 401, 'token-not-valid', 'Authentication token is not valid.');
    }
    const failure = state.failures.find((f) => f.remaining > 0 && f.method === req.method && f.path.test(url.pathname));
    if (failure) {
      failure.remaining -= 1;
      if (failure.type) return apiError(res, failure.status, failure.type, failure.message ?? 'Mock failure.', failure.headers);
      return json(res, failure.status, failure.body ?? { error: { type: 'mock-error', message: 'Mock failure.' } }, failure.headers);
    }

    let m;
    if (req.method === 'POST' && (m = url.pathname.match(/^\/v2\/acts\/([^/]+)\/runs$/))) {
      const actorId = decodeURIComponent(m[1]);
      const id = `RUN${String(state.nextId).padStart(14, '0')}`;
      const datasetId = `DS${String(state.nextId).padStart(15, '0')}`;
      state.nextId += 1;
      const options = {
        build: query.build ?? 'latest',
        timeoutSecs: query.timeout !== undefined ? Number(query.timeout) : 3600,
        memoryMbytes: query.memory !== undefined ? Number(query.memory) : 4096,
      };
      if (query.maxTotalChargeUsd !== undefined) options.maxTotalChargeUsd = Number(query.maxTotalChargeUsd);
      const run = {
        id, actId: actorId, status: 'RUNNING', statusMessage: null, startedAt: new Date().toISOString(), finishedAt: null,
        defaultDatasetId: datasetId, defaultKeyValueStoreId: `KV${id.slice(3)}`, options, polls: 0,
      };
      state.runs.set(id, run);
      state.datasets.set(datasetId, state.scenario.rows(actorId, body));
      return json(res, 201, { data: run });
    }
    if (req.method === 'GET' && (m = url.pathname.match(/^\/v2\/actor-runs\/([^/]+)$/))) {
      const run = state.runs.get(decodeURIComponent(m[1]));
      if (!run) return apiError(res, 404, 'record-not-found', 'Actor run was not found');
      run.polls += 1;
      const finishing = !['SUCCEEDED', 'FAILED', 'TIMED-OUT', 'ABORTED'].includes(run.status)
        && !state.scenario.neverFinish && run.polls >= state.scenario.pollsToFinish;
      if (finishing) {
        run.status = state.scenario.finalStatus;
        run.finishedAt = new Date().toISOString();
        Object.assign(run, state.scenario.finishExtras ? state.scenario.finishExtras(run) : {});
      } else if (Number(query.waitForFinish ?? 0) > 0 && run.status === 'RUNNING') {
        await new Promise((r) => setTimeout(r, state.scenario.holdMs));
      }
      return json(res, 200, { data: run });
    }
    if (req.method === 'POST' && (m = url.pathname.match(/^\/v2\/actor-runs\/([^/]+)\/abort$/))) {
      const run = state.runs.get(decodeURIComponent(m[1]));
      if (!run) return apiError(res, 404, 'record-not-found', 'Actor run was not found');
      if (!['SUCCEEDED', 'FAILED', 'TIMED-OUT', 'ABORTED'].includes(run.status)) {
        run.status = state.scenario.abortStatus ?? 'ABORTED';
        run.finishedAt = new Date().toISOString();
      }
      return json(res, 200, { data: run });
    }
    if (req.method === 'GET' && (m = url.pathname.match(/^\/v2\/datasets\/([^/]+)\/items$/))) {
      const rows = state.datasets.get(decodeURIComponent(m[1]));
      if (!rows) return apiError(res, 404, 'record-not-found', 'Dataset was not found');
      const offset = Number(query.offset ?? 0);
      const limit = query.limit !== undefined ? Number(query.limit) : rows.length;
      let page = rows.slice(offset, offset + limit);
      if (query.fields) {
        const keep = query.fields.split(',');
        page = page.map((r) => Object.fromEntries(keep.filter((k) => k in r).map((k) => [k, r[k]])));
      }
      return json(res, 200, page, {
        'X-Apify-Pagination-Total': String(rows.length),
        'X-Apify-Pagination-Offset': String(offset),
        'X-Apify-Pagination-Limit': String(limit),
        'X-Apify-Pagination-Count': String(page.length),
      });
    }
    return apiError(res, 404, 'page-not-found', `No route for ${req.method} ${url.pathname}`);
  }

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    state,
    requests: state.requests,
    /** The next `times` requests matching method and path regex get this answer. */
    fail(method, path, { status, type, message, body, headers, times = 1 }) {
      state.failures.push({ method, path, status, type, message, body, headers, remaining: times });
    },
    find(method, pathPattern) {
      return state.requests.filter((r) => r.method === method && pathPattern.test(r.path));
    },
    close() {
      server.closeAllConnections?.();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}
