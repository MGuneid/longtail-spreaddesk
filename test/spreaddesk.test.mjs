import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { SpreadMarketClient, SOLANA_NATIVE_BASKET } from '../src/marketClient.mjs';
import { computeExecutionSpread, computeSlippageCurve, simulatePaperDca } from '../src/simulator.mjs';
import { compareStrategies, runStrategyBacktest } from '../src/backtester.mjs';
import { createSpreadDeskServer } from '../src/server.mjs';
import { createRateLimiter } from '../src/rateLimit.mjs';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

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
    assert.match(html, /Powered by CoinGecko API/);
    assert.equal(html.includes('Data by CoinGecko API'), false);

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

test('computeSlippageCurve grades DEEP, MODERATE, THIN, and partial ILLIQUID curves across 4 notional tiers', () => {
  const quotesDeep = [100, 1000, 5000, 25000].map((u) => ({
    ok: true,
    usdNotional: u,
    outAmountRaw: String(Math.round((u / 2.005) * 1e6)),
    priceImpactPct: u >= 25000 ? 0.004 : 0.001,
    routeLabels: ['Orca'],
  }));
  const deep = computeSlippageCurve({ coinGeckoPriceUsd: 2.0, tokenDecimals: 6, quotes: quotesDeep });
  assert.equal(deep.valid, true);
  assert.equal(deep.tiers.length, 4);
  assert.equal(deep.liquidityGrade, 'DEEP');
  assert.equal(deep.tiers[0].incrementalSlippageBps, 0);

  const quotesThin = [
    { ok: true, usdNotional: 100, outAmountRaw: String(Math.round((100 / 2.02) * 1e6)), priceImpactPct: 0.01, routeLabels: ['Raydium'] },
    { ok: true, usdNotional: 1000, outAmountRaw: String(Math.round((1000 / 2.08) * 1e6)), priceImpactPct: 0.04, routeLabels: ['Raydium'] },
    { ok: true, usdNotional: 5000, outAmountRaw: String(Math.round((5000 / 2.15) * 1e6)), priceImpactPct: 0.075, routeLabels: ['Raydium'] },
    { ok: false, usdNotional: 25000, error: 'Route too thin' },
  ];
  const thin = computeSlippageCurve({ coinGeckoPriceUsd: 2.0, tokenDecimals: 6, quotes: quotesThin });
  assert.equal(thin.liquidityGrade, 'THIN');
  assert.equal(thin.tiers[3].valid, false);
  assert.ok(thin.tiers[2].incrementalSlippageBps > 0);

  const partialIlliquid = computeSlippageCurve({
    coinGeckoPriceUsd: 2.0,
    tokenDecimals: 6,
    quotes: [{ ok: true, usdNotional: 100, outAmountRaw: '49000000', routeLabels: ['Raydium'] }, { ok: false, usdNotional: 1000, error: 'none' }],
  });
  assert.equal(partialIlliquid.liquidityGrade, 'ILLIQUID');
});

function makeSyntheticCandles(prices) {
  return prices.map((close, idx) => [1700000000 + idx * 3600, close, close, close, close, 1000]);
}

test('runStrategyBacktest supports dca_baseline and penalizes higher fee/slippage bps', () => {
  const ohlcv = makeSyntheticCandles([10, 9, 8, 7, 8, 9, 10, 11, 10, 12, 11, 13]);
  const lowCost = runStrategyBacktest({ ohlcvList: ohlcv, strategy: 'dca_baseline', budgetUsd: 1000, feeBps: 0, slippageBps: 0 });
  const hiCost = runStrategyBacktest({ ohlcvList: ohlcv, strategy: 'dca_baseline', budgetUsd: 1000, feeBps: 50, slippageBps: 100 });
  assert.equal(lowCost.ok, true);
  assert.ok(lowCost.finalUsd > hiCost.finalUsd);
  assert.equal(lowCost.equityCurve.length, 12);
});

test('runStrategyBacktest mean_reversion_zscore buys dip and profits on rebound', () => {
  const prices = [10.1, 9.9, 10.2, 9.8, 10.0, 10.1, 9.9, 10.0, 7.5, 11.5, 11.8];
  const bt = runStrategyBacktest({
    ohlcvList: makeSyntheticCandles(prices),
    strategy: 'mean_reversion_zscore',
    budgetUsd: 1000,
    feeBps: 10,
    slippageBps: 10,
    params: { lookback: 8, entryZ: -1.0, exitZ: 0.5 },
  });
  assert.equal(bt.ok, true);
  assert.ok(bt.tradeCount >= 2);
  assert.ok(bt.finalUsd > 1300);
  assert.ok(bt.winRatePct >= 100);
});

test('runStrategyBacktest ema_crossover captures trend shift and reports Sharpe/Sortino/PF', () => {
  const prices = [20, 19, 18, 17, 16, 15, 16, 18, 20, 22, 24, 26, 28, 30, 32, 34];
  const bt = runStrategyBacktest({
    ohlcvList: makeSyntheticCandles(prices),
    strategy: 'ema_crossover',
    budgetUsd: 1000,
    feeBps: 10,
    slippageBps: 15,
    params: { fast: 3, slow: 8 },
  });
  assert.equal(bt.ok, true);
  assert.ok(bt.finalUsd > 1000);
  assert.ok(Number.isFinite(bt.sharpeRatio));
  assert.ok(Number.isFinite(bt.sortinoRatio));
});

test('compareStrategies returns all three strategies and picks top finalUsd winner', () => {
  const prices = [10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 7.0, 12.0, 11.5, 12.2];
  const cmp = compareStrategies({ ohlcvList: makeSyntheticCandles(prices), budgetUsd: 1000 });
  assert.equal(cmp.ok, true);
  assert.ok(cmp.strategies.dca_baseline);
  assert.ok(cmp.strategies.mean_reversion_zscore);
  assert.ok(cmp.strategies.ema_crossover);
  assert.ok(['dca_baseline', 'mean_reversion_zscore', 'ema_crossover'].includes(cmp.winner));
});

test('SOLANA_NATIVE_BASKET exports verified mint metadata and /api/markets/solana-rwa merges CoinGecko prices', async () => {
  assert.ok(SOLANA_NATIVE_BASKET.length >= 6);
  const fakeFetch = async () => ({
    ok: true,
    status: 200,
    json: async () => [
      { id: 'jito-staked-sol', current_price: 210.5, market_cap: 3_000_000_000, total_volume: 50_000_000, price_change_percentage_24h: 2.1 },
      { id: 'ondo-us-dollar-yield', current_price: 1.07, market_cap: 400_000_000, total_volume: 12_000_000, price_change_percentage_24h: 0.02 },
    ],
  });
  const client = new SpreadMarketClient({ fetchImpl: fakeFetch, apiKey: 'unit-test-key' });
  const server = createSpreadDeskServer({ client });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const out = await (await fetch(`http://127.0.0.1:${server.address().port}/api/markets/solana-rwa`)).json();
    assert.equal(out.ok, true);
    const jito = out.assets.find((a) => a.symbol === 'JITOSOL');
    assert.equal(jito.current_price, 210.5);
    assert.equal(jito.marketDataAvailable, true);
  } finally {
    server.close();
  }
});

test('GET /api/spread/curve returns 4 notional tiers and grade from mocked quotes', async () => {
  const mintAddr = 'MintCurv11111111111111111111111111111111111';
  const fakeFetch = async (url) => {
    const s = String(url);
    if (s.includes(`/tokens/${mintAddr}`)) {
      return { ok: true, status: 200, json: async () => ({ data: { attributes: { symbol: 'CURV', decimals: 6, price_usd: '2.0' } } }) };
    }
    const u = new URL(s);
    const usd = Number(u.searchParams.get('amount')) / 1e6;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        outAmount: String(Math.round((usd / 2.01) * 1e6)),
        priceImpactPct: '0.002',
        routePlan: [{ swapInfo: { label: 'Raydium' } }],
      }),
    };
  };
  const client = new SpreadMarketClient({ fetchImpl: fakeFetch, apiKey: 'unit-test-key' });
  const server = createSpreadDeskServer({ client });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const out = await (await fetch(`http://127.0.0.1:${server.address().port}/api/spread/curve?mint=${mintAddr}&cgPrice=2.0`)).json();
    assert.equal(out.ok, true);
    assert.equal(out.curve.tiers.length, 4);
    assert.equal(out.curve.liquidityGrade, 'DEEP');
  } finally {
    server.close();
  }
});

test('GET /api/backtest/strategy returns all 3 strategies from mocked OHLCV endpoint', async () => {
  const poolAddr = 'Poo1Back11111111111111111111111111111111111';
  const candles = makeSyntheticCandles([10, 10.2, 9.8, 9.5, 9.2, 8.9, 9.6, 10.4, 10.8, 11.2, 11.5, 12.0]);
  const fakeFetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ data: { attributes: { ohlcv_list: candles } } }),
  });
  const client = new SpreadMarketClient({ fetchImpl: fakeFetch, apiKey: 'unit-test-key' });
  const server = createSpreadDeskServer({ client });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const out = await (await fetch(`http://127.0.0.1:${server.address().port}/api/backtest/strategy?pool=${poolAddr}&strategy=all&feeBps=10&slippageBps=15`)).json();
    assert.equal(out.ok, true);
    assert.ok(out.strategies.dca_baseline);
    assert.ok(out.strategies.mean_reversion_zscore);
    assert.ok(out.strategies.ema_crossover);
  } finally {
    server.close();
  }
});

test('Per-IP rate limiter returns 429 + Retry-After and /api/health reports Powered by CoinGecko API', async () => {
  let fakeNow = 500_000;
  const client = new SpreadMarketClient({ apiKey: 'unit-test-key' });
  const server = createSpreadDeskServer({ client, rateLimitRpm: 2, nowFn: () => fakeNow });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const h = await fetch(`${base}/api/health`);
    assert.equal(h.status, 200);
    const hj = await h.json();
    assert.equal(hj.attribution, 'Powered by CoinGecko API');
    assert.equal(hj.version, '2.0.0');

    await fetch(`${base}/api/health`);
    const blocked = await fetch(`${base}/api/health`);
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get('retry-after')) >= 1);
  } finally {
    server.close();
  }
});

test('HTML page matches Powered by CoinGecko API attribution consistently', async () => {
  const client = new SpreadMarketClient({ apiKey: 'unit-test-key' });
  const server = createSpreadDeskServer({ client });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const html = await (await fetch(`http://127.0.0.1:${server.address().port}/`)).text();
    assert.match(html, /Powered by CoinGecko API/);
    assert.equal(html.includes('Data by CoinGecko API'), false);
  } finally {
    server.close();
  }
});

test('Server rejects invalid Solana mint/pool addresses with HTTP 400 cleanly', async () => {
  const client = new SpreadMarketClient({ apiKey: 'unit-test-key' });
  const server = createSpreadDeskServer({ client });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const rCurve = await fetch(`${base}/api/spread/curve?mint=invalid`);
    const rBt = await fetch(`${base}/api/backtest/strategy?pool=not-a-pool`);
    assert.equal(rCurve.status, 400);
    assert.equal(rBt.status, 400);
  } finally {
    server.close();
  }
});

test('Per-IP rate limiter recovers cleanly once window advances via nowFn', async () => {
  let fakeNow = 2_000_000;
  const client = new SpreadMarketClient({ apiKey: 'unit-test-key' });
  const server = createSpreadDeskServer({ client, rateLimitRpm: 1, nowFn: () => fakeNow });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    assert.equal((await fetch(`${base}/api/health`)).status, 200);
    assert.equal((await fetch(`${base}/api/health`)).status, 429);
    fakeNow += 61_000;
    assert.equal((await fetch(`${base}/api/health`)).status, 200);
  } finally {
    server.close();
  }
});

test('USDC_MINT shortcut on /api/spread/curve returns DEEP 0 bps across all four tiers', async () => {
  const client = new SpreadMarketClient({ apiKey: 'unit-test-key' });
  const server = createSpreadDeskServer({ client });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const usdc = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
    const out = await (await fetch(`http://127.0.0.1:${server.address().port}/api/spread/curve?mint=${usdc}`)).json();
    assert.equal(out.ok, true);
    assert.equal(out.curve.liquidityGrade, 'DEEP');
    assert.equal(out.curve.tiers.length, 4);
    assert.ok(out.curve.tiers.every((t) => t.spreadBps === 0));
  } finally {
    server.close();
  }
});

test('computeSlippageCurve caps liquidityGrade to THIN/ILLIQUID when $5,000 tier is missing', () => {
  const missing5k = computeSlippageCurve({
    coinGeckoPriceUsd: 2.0,
    tokenDecimals: 6,
    quotes: [
      { ok: true, usdNotional: 100, outAmountRaw: String(Math.round((100 / 2.001) * 1e6)), routeLabels: ['Orca'] },
      { ok: true, usdNotional: 1000, outAmountRaw: String(Math.round((1000 / 2.002) * 1e6)), routeLabels: ['Orca'] },
      { ok: false, usdNotional: 5000, error: 'Insufficient liquidity at $5k' },
      { ok: false, usdNotional: 25000, error: 'Insufficient liquidity at $25k' },
    ],
  });
  assert.equal(missing5k.valid, true);
  assert.equal(missing5k.liquidityGrade, 'THIN');
  assert.notEqual(missing5k.liquidityGrade, 'DEEP');
  assert.notEqual(missing5k.liquidityGrade, 'MODERATE');

  const missing5kBadSpread = computeSlippageCurve({
    coinGeckoPriceUsd: 2.0,
    tokenDecimals: 6,
    quotes: [
      { ok: true, usdNotional: 100, outAmountRaw: String(Math.round((100 / 2.5) * 1e6)), routeLabels: ['Pool'] },
      { ok: true, usdNotional: 1000, outAmountRaw: String(Math.round((1000 / 2.6) * 1e6)), routeLabels: ['Pool'] },
      { ok: false, usdNotional: 5000, error: 'No route' },
    ],
  });
  assert.equal(missing5kBadSpread.liquidityGrade, 'ILLIQUID');
});

test('Backtester validates finite params and passes tranches to dca_baseline', () => {
  const ohlcv = makeSyntheticCandles([10, 9, 8, 7, 6, 8, 10, 12, 11, 13, 12, 14]);
  assert.equal(runStrategyBacktest({ ohlcvList: ohlcv, budgetUsd: NaN }).ok, false);
  assert.equal(runStrategyBacktest({ ohlcvList: ohlcv, feeBps: Infinity }).ok, false);
  assert.equal(runStrategyBacktest({ ohlcvList: ohlcv, slippageBps: -1 }).ok, false);
  assert.equal(runStrategyBacktest({ ohlcvList: ohlcv, params: { tranches: NaN } }).ok, false);
  assert.equal(compareStrategies({ ohlcvList: ohlcv, params: { tranches: 1 } }).ok, false);

  const cmp2 = compareStrategies({ ohlcvList: ohlcv, budgetUsd: 1000, params: { tranches: 2 } });
  const cmp10 = compareStrategies({ ohlcvList: ohlcv, budgetUsd: 1000, params: { tranches: 10 } });
  assert.equal(cmp2.ok, true);
  assert.equal(cmp10.ok, true);
  assert.equal(cmp2.strategies.dca_baseline.tradeCount, 2);
  assert.equal(cmp10.strategies.dca_baseline.tradeCount, 10);
  assert.notEqual(cmp2.strategies.dca_baseline.finalUsd, cmp10.strategies.dca_baseline.finalUsd);
});

test('Server endpoints handle /api/spread/quote, /api/markets/rwa, /api/markets/solana-pools, POST /api/simulate/dca, and tranches forwarding', async () => {
  const poolValid = 'Poo1Desk11111111111111111111111111111111111';
  const mintValid = 'MintDesk11111111111111111111111111111111111';
  const candles = makeSyntheticCandles([10, 8, 6, 9, 11, 10, 12, 13, 11, 14, 15, 16]);
  const fakeFetch = async (url) => {
    const s = String(url);
    if (s.includes('trending_pools')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: [
            {
              id: `solana_${poolValid}`,
              attributes: {
                address: poolValid,
                name: 'DESK / SOL',
                base_token_price_usd: '2.0',
                reserve_in_usd: '250000',
                volume_usd: { h24: '90000' },
                price_change_percentage: { h24: '4.5' },
              },
              relationships: {
                dex: { data: { id: 'orca' } },
                base_token: { data: { id: `solana_${mintValid}` } },
                quote_token: { data: { id: 'solana_So11111111111111111111111111111111111111112' } },
              },
            },
            {
              id: 'solana_bad-id',
              attributes: { address: 'bad-pool-id', name: 'BAD / SOL' },
              relationships: { base_token: { data: { id: 'solana_bad-mint' } } },
            },
          ],
          included: [{ id: 'orca', attributes: { name: 'Orca' } }],
        }),
      };
    }
    if (s.includes('tokenized-stock')) {
      return { ok: true, status: 200, json: async () => [{ id: 'tsla', symbol: 'tslax', name: 'Tesla xStock', current_price: 250 }] };
    }
    if (s.includes('real-world-assets-rwa')) {
      return { ok: true, status: 200, json: async () => [{ id: 'usdy', symbol: 'usdy', name: 'Ondo USDY', current_price: 1.07 }] };
    }
    if (s.includes('/search/trending')) {
      return { ok: true, status: 200, json: async () => ({ rwas: [], coins: [] }) };
    }
    if (s.includes('solana-ecosystem')) {
      return { ok: true, status: 200, json: async () => [{ id: 'sol', symbol: 'sol', name: 'Solana', current_price: 190 }] };
    }
    if (s.includes(`/tokens/${mintValid}`)) {
      return { ok: true, status: 200, json: async () => ({ data: { attributes: { symbol: 'DESK', decimals: 6, price_usd: '2.0' } } }) };
    }
    if (s.includes('lite-api.jup.ag')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ outAmount: '49000000', priceImpactPct: '0.002', routePlan: [{ swapInfo: { label: 'Orca' } }] }),
      };
    }
    if (s.includes('/ohlcv/')) {
      return { ok: true, status: 200, json: async () => ({ data: { attributes: { ohlcv_list: candles } } }) };
    }
    return { ok: false, status: 404, text: async () => 'not found' };
  };

  const client = new SpreadMarketClient({ fetchImpl: fakeFetch, apiKey: 'unit-test-key' });
  const server = createSpreadDeskServer({ client });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const base = `http://127.0.0.1:${server.address().port}`;

    const pools = await (await fetch(`${base}/api/markets/solana-pools`)).json();
    assert.equal(pools.ok, true);
    assert.equal(pools.pools.length, 1, 'Invalid non-base58 pool should be filtered out');
    assert.equal(pools.pools[0].poolAddress, poolValid);

    const rwa = await (await fetch(`${base}/api/markets/rwa`)).json();
    assert.equal(rwa.ok, true);
    assert.equal(rwa.tokenizedStocks.length, 1);
    assert.equal(rwa.rwaMarkets.length, 1);

    const quote = await (await fetch(`${base}/api/spread/quote?mint=${mintValid}&cgPrice=2.0&usd=100`)).json();
    assert.equal(quote.ok, true);
    assert.equal(quote.spread.valid, true);
    assert.equal(quote.spread.spreadBps, 204);

    const bt2 = await (await fetch(`${base}/api/backtest/strategy?pool=${poolValid}&strategy=all&tranches=2`)).json();
    const bt9 = await (await fetch(`${base}/api/backtest/strategy?pool=${poolValid}&strategy=all&tranches=9`)).json();
    assert.equal(bt2.strategies.dca_baseline.tradeCount, 2);
    assert.equal(bt9.strategies.dca_baseline.tradeCount, 9);

    const simPost = await fetch(`${base}/api/simulate/dca`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pool: poolValid, budget: 1200, tranches: 4, limit: 12 }),
    });
    assert.equal(simPost.status, 200);
    const simJson = await simPost.json();
    assert.equal(simJson.ok, true);
    assert.equal(simJson.budgetUsd, 1200);
    assert.equal(simJson.tranchesExecuted, 4);
  } finally {
    server.close();
  }
});

test('Server rejects NaN query params (400), invalid strategy (400), malformed JSON (400), oversized body (413), and enforces Map caps', async () => {
  const validAddr = 'Poo1BadQ11111111111111111111111111111111111';
  const client = new SpreadMarketClient({ fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({}) }), apiKey: 'unit-test-key' });
  const server = createSpreadDeskServer({ client });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const badUrls = [
      `/api/markets/solana-pools?page=NaN`,
      `/api/spread/quote?mint=${validAddr}&usd=NaN`,
      `/api/spread/quote?mint=${validAddr}&cgPrice=abc`,
      `/api/spread/curve?mint=${validAddr}&cgPrice=Infinity`,
      `/api/spread/curve?mint=${validAddr}&decimals=NaN`,
      `/api/backtest/strategy?pool=${validAddr}&budget=NaN`,
      `/api/backtest/strategy?pool=${validAddr}&feeBps=NaN`,
      `/api/backtest/strategy?pool=${validAddr}&slippageBps=NaN`,
      `/api/backtest/strategy?pool=${validAddr}&tranches=NaN`,
      `/api/backtest/strategy?pool=${validAddr}&limit=abc`,
      `/api/backtest/strategy?pool=${validAddr}&strategy=does_not_exist`,
      `/api/simulate/dca?pool=${validAddr}&budget=NaN`,
    ];
    for (const u of badUrls) {
      const r = await fetch(`${base}${u}`);
      assert.equal(r.status, 400, `Expected 400 for ${u}, got ${r.status}`);
    }

    const badJsonPost = await fetch(`${base}/api/simulate/dca`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{invalid-json',
    });
    assert.equal(badJsonPost.status, 400);

    const wrongCtPost = await fetch(`${base}/api/simulate/dca`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ pool: validAddr, budget: 1200 }),
    });
    assert.equal(wrongCtPost.status, 415);

    const nanJsonPost = await fetch(`${base}/api/simulate/dca`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pool: validAddr, budget: NaN }),
    });
    assert.equal(nanJsonPost.status, 400);

    const hugePost = await fetch(`${base}/api/simulate/dca`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pool: validAddr, note: 'x'.repeat(70 * 1024) }),
    });
    assert.equal(hugePost.status, 413);

    const trav = await fetch(`${base}/..%2fpackage.json`);
    assert.equal(trav.status, 404);
  } finally {
    server.close();
  }

  // Jupiter usdNotional validation + cache cap (500) + rate limiter Map bound (5000)
  const jBad = await client.getJupiterQuoteUsdcToMint(validAddr, NaN);
  assert.equal(jBad.ok, false);
  const jOver = await client.getJupiterQuoteUsdcToMint(validAddr, 2_000_000);
  assert.equal(jOver.ok, false);

  for (let i = 0; i < 520; i += 1) {
    await client.cgRequest(`/test/endpoint/${i}`);
  }
  assert.ok(client.cache.size <= 500);

  let fakeNow = 50_000;
  const limiter = createRateLimiter({ rpm: 5, windowMs: 60_000, nowFn: () => fakeNow });
  for (let i = 0; i < 5200; i += 1) {
    limiter(`10.1.${Math.floor(i / 256)}.${i % 256}`);
  }
  assert.ok(limiter.size() <= 5000);
  fakeNow += 65_000;
  limiter('10.1.2.3');
  assert.equal(limiter.size(), 1);

  const appJs = fs.readFileSync(path.resolve('public/app.js'), 'utf8');
  assert.match(appJs, /tranches=\$\{encodeURIComponent\(tranches\)\}/);
  assert.match(appJs, /data-mint="\$\{esc\(a\.mint\)\}"/);
  assert.match(appJs, /&#39;/);
});

function httpJsonRequest(port, { method = 'GET', reqPath = '/api/health', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: reqPath, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode, text, json: JSON.parse(text) });
      });
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

test('Server allows deployed HTTPS same-origin, SPACE_HOST, RENDER_EXTERNAL_URL, ALLOWED_ORIGINS, and rejects cross/insecure origins', async () => {
  const client = new SpreadMarketClient({ apiKey: 'unit-test-key' });
  const server = createSpreadDeskServer({
    client,
    allowedOrigins: ['https://owner-spreaddesk.hf.space'],
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const prevSpace = process.env.SPACE_HOST;
  const prevRender = process.env.RENDER_EXTERNAL_URL;
  const prevAllowed = process.env.ALLOWED_ORIGINS;
  try {
    const port = server.address().port;

    const sameHttps = await httpJsonRequest(port, {
      method: 'GET',
      reqPath: '/api/health',
      headers: {
        Host: 'longtail-spreaddesk.onrender.com',
        Origin: 'https://longtail-spreaddesk.onrender.com',
      },
    });
    assert.equal(sameHttps.status, 200);

    const sameHttpsPostValidation = await httpJsonRequest(port, {
      method: 'POST',
      reqPath: '/api/simulate/dca',
      headers: {
        Host: 'longtail-spreaddesk.onrender.com',
        Origin: 'https://longtail-spreaddesk.onrender.com',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ pool: 'invalid-pool' }),
    });
    assert.equal(sameHttpsPostValidation.status, 400);

    const crossHttps = await httpJsonRequest(port, {
      method: 'GET',
      reqPath: '/api/health',
      headers: {
        Host: 'longtail-spreaddesk.onrender.com',
        Origin: 'https://evil.tld',
      },
    });
    assert.equal(crossHttps.status, 403);

    const insecureSameHost = await httpJsonRequest(port, {
      method: 'GET',
      reqPath: '/api/health',
      headers: {
        Host: 'longtail-spreaddesk.onrender.com',
        Origin: 'http://longtail-spreaddesk.onrender.com',
      },
    });
    assert.equal(insecureSameHost.status, 403);

    const optAllowed = await httpJsonRequest(port, {
      method: 'GET',
      reqPath: '/api/health',
      headers: {
        Host: `127.0.0.1:${port}`,
        Origin: 'https://owner-spreaddesk.hf.space',
      },
    });
    assert.equal(optAllowed.status, 200);

    process.env.SPACE_HOST = 'space-env-spreaddesk.hf.space';
    process.env.RENDER_EXTERNAL_URL = 'https://env-spreaddesk.onrender.com';
    process.env.ALLOWED_ORIGINS = 'https://custom.spreaddesk.example';

    for (const origin of [
      'https://space-env-spreaddesk.hf.space',
      'https://env-spreaddesk.onrender.com',
      'https://custom.spreaddesk.example',
    ]) {
      const r = await httpJsonRequest(port, {
        method: 'GET',
        reqPath: '/api/health',
        headers: { Host: `127.0.0.1:${port}`, Origin: origin },
      });
      assert.equal(r.status, 200, `Expected ${origin} to be allowed`);
    }
  } finally {
    if (prevSpace === undefined) delete process.env.SPACE_HOST;
    else process.env.SPACE_HOST = prevSpace;
    if (prevRender === undefined) delete process.env.RENDER_EXTERNAL_URL;
    else process.env.RENDER_EXTERNAL_URL = prevRender;
    if (prevAllowed === undefined) delete process.env.ALLOWED_ORIGINS;
    else process.env.ALLOWED_ORIGINS = prevAllowed;
    server.close();
  }
});

test('Trusted-proxy X-Forwarded-For per-IP rate limiting uses rightmost valid IP when SPACE_HOST is set', async () => {
  const client = new SpreadMarketClient({ apiKey: 'unit-test-key' });
  const server = createSpreadDeskServer({ client, rateLimitRpm: 2 });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const prevSpace = process.env.SPACE_HOST;
  process.env.SPACE_HOST = 'longtail-spreaddesk.hf.space';
  try {
    const port = server.address().port;

    const firstIpCall1 = await httpJsonRequest(port, {
      method: 'GET',
      reqPath: '/api/health',
      headers: { 'X-Forwarded-For': '198.51.100.5, ::ffff:203.0.113.10' },
    });
    assert.equal(firstIpCall1.status, 200);

    const secondIpCall = await httpJsonRequest(port, {
      method: 'GET',
      reqPath: '/api/health',
      headers: { 'X-Forwarded-For': '203.0.113.10, 203.0.113.20' },
    });
    assert.equal(secondIpCall.status, 200);

    const firstIpCall2 = await httpJsonRequest(port, {
      method: 'GET',
      reqPath: '/api/health',
      headers: { 'X-Forwarded-For': '198.51.100.99, 203.0.113.10' },
    });
    assert.equal(firstIpCall2.status, 200);

    const firstIpCall3 = await httpJsonRequest(port, {
      method: 'GET',
      reqPath: '/api/health',
      headers: { 'X-Forwarded-For': '203.0.113.10' },
    });
    assert.equal(firstIpCall3.status, 429);
  } finally {
    if (prevSpace === undefined) delete process.env.SPACE_HOST;
    else process.env.SPACE_HOST = prevSpace;
    server.close();
  }
});
