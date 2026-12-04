import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { SpreadMarketClient } from '../src/marketClient.mjs';
import { computeExecutionSpread, simulatePaperDca } from '../src/simulator.mjs';
import { createSpreadDeskServer } from '../src/server.mjs';

test('computeExecutionSpread computes bps premium and discount accurately', () => {
  // 100 USDC buys 49 tokens (6 decimals) -> effective $2.0408 vs $2.00 spot -> ~+204 bps premium
  const res = computeExecutionSpread({
    coinGeckoPriceUsd: 2.0,
    usdNotional: 100,
    outAmountRaw: '49000000',
    tokenDecimals: 6,
  });
  assert.equal(res.valid, true);
  assert.equal(res.tokensOut, 49);
  assert.equal(res.spreadBps, 204);
  assert.equal(res.direction, 'DEX_PREMIUM');
});

test('simulatePaperDca computes lump sum vs DCA on dip-and-recovery OHLCV candles', () => {
  // Price starts at $10, dips to $5 mid-window, recovers to $10
  const ohlcv = [
    [1700000000, 10, 10, 10, 10, 100],
    [1700003600, 10, 10, 5, 5, 200],
    [1700007200, 5, 6, 5, 5, 200],
    [1700010800, 5, 10, 5, 10, 300],
  ];
  const sim = simulatePaperDca({ ohlcvList: ohlcv, budgetUsd: 1000, tranches: 4 });
  assert.equal(sim.ok, true);
  assert.equal(sim.lumpSum.finalUsd, 1000);
  assert.equal(sim.lumpSum.maxDrawdownPct, 50);
  assert.ok(sim.dca.finalUsd > sim.lumpSum.finalUsd, 'DCA should beat lump sum across dip-and-recovery');
  assert.ok(sim.dcaEdgeUsd > 0);
  assert.equal(sim.curve.length, 4);
});

const liveClient = new SpreadMarketClient();
const LIVE_SKIP = liveClient.apiKey ? false : 'COINGECKO_API_KEY not set (live integration test skipped)';

test('live HTTP integration serves CoinGecko RWA markets, Solana OHLCV simulation, and attribution without secret leaks', { skip: LIVE_SKIP }, async () => {
  const client = liveClient;
  const server = createSpreadDeskServer({ client });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  try {
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;

    const htmlRes = await fetch(`${base}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /Data by CoinGecko API/);

    const rwaRes = await fetch(`${base}/api/markets/rwa`);
    assert.equal(rwaRes.status, 200);
    const rwaText = await rwaRes.text();
    if (client.apiKey) assert.equal(rwaText.includes(client.apiKey), false);
    assert.equal(rwaText.includes('CG-'), false);
    const rwaJson = JSON.parse(rwaText);
    assert.equal(rwaJson.ok, true);
    assert.ok(rwaJson.tokenizedStocks.length > 0 || rwaJson.rwaMarkets.length > 0);

    const poolsRes = await fetch(`${base}/api/markets/solana-pools`);
    assert.equal(poolsRes.status, 200);
    const poolsJson = await poolsRes.json();
    assert.equal(poolsJson.ok, true);
    assert.ok(poolsJson.pools.length > 0);

    const poolAddr = poolsJson.pools[0].poolAddress;
    const simRes = await fetch(`${base}/api/simulate/dca?pool=${encodeURIComponent(poolAddr)}&budget=1000&tranches=6&limit=24`);
    assert.equal(simRes.status, 200);
    const simJson = await simRes.json();
    assert.equal(simJson.ok, true);
    assert.ok(simJson.candlesUsed >= 2);
  } finally {
    server.close();
  }
});
