import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SpreadMarketClient, USDC_MINT } from './marketClient.mjs';
import { computeExecutionSpread, computeSlippageCurve, simulatePaperDca } from './simulator.mjs';
import { compareStrategies, runStrategyBacktest } from './backtester.mjs';
import { createRateLimiter } from './rateLimit.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

function sendJson(res, status, payload, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req) {
  const chunks = [];
  let len = 0;
  for await (const c of req) {
    len += c.length;
    if (len > 64 * 1024) throw new Error('Body too large');
    chunks.push(c);
  }
  const s = Buffer.concat(chunks).toString('utf8').trim();
  return s ? JSON.parse(s) : {};
}

function serveStatic(reqPath, res) {
  const safePath = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
  const resolved = path.resolve(PUBLIC_DIR, safePath);
  if (!resolved.startsWith(PUBLIC_DIR) || !fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    return sendJson(res, 404, { ok: false, error: 'Not found' });
  }
  const ext = path.extname(resolved).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
  fs.createReadStream(resolved).pipe(res);
}

export function createSpreadDeskServer(options = {}) {
  const client = options.client || new SpreadMarketClient();
  const checkLimit = createRateLimiter({
    rpm: options.rateLimitRpm ?? Number(process.env.RATE_LIMIT_RPM || 120),
    nowFn: options.nowFn,
  });

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const p = url.pathname;

      if (p.startsWith('/api/')) {
        const ip = req.socket?.remoteAddress || '127.0.0.1';
        const rl = checkLimit(ip);
        const rlHeaders = {
          'X-RateLimit-Limit': String(rl.limit),
          'X-RateLimit-Remaining': String(rl.remaining === Infinity ? 'unlimited' : rl.remaining),
        };
        if (!rl.allowed) {
          return sendJson(
            res,
            429,
            { ok: false, error: 'Rate limit exceeded', retryAfterSec: rl.retryAfterSec },
            { ...rlHeaders, 'Retry-After': String(rl.retryAfterSec) },
          );
        }
        res.setHeader('X-RateLimit-Limit', rlHeaders['X-RateLimit-Limit']);
        res.setHeader('X-RateLimit-Remaining', rlHeaders['X-RateLimit-Remaining']);
      }

      if (req.method === 'GET' && p === '/api/health') {
        return sendJson(res, 200, {
          ok: true,
          service: 'LongTail SpreadDesk',
          version: '2.0.0',
          attribution: 'Powered by CoinGecko API',
          tierStatus: client.statusSummary(),
          utc: new Date().toISOString(),
        });
      }

      if (req.method === 'GET' && p === '/api/markets/solana-rwa') {
        const data = await client.getSolanaNativeRwaBasket();
        return sendJson(res, data.ok ? 200 : data.status || 502, data);
      }

      if (req.method === 'GET' && p === '/api/markets/rwa') {
        const data = await client.getRwaAndTokenizedStocks();
        return sendJson(res, data.ok ? 200 : 502, data);
      }

      if (req.method === 'GET' && p === '/api/markets/solana-pools') {
        const page = Number(url.searchParams.get('page') || 1);
        const data = await client.getSolanaPools(page);
        return sendJson(res, data.ok ? 200 : data.status || 502, data);
      }

      if (req.method === 'GET' && p === '/api/spread/quote') {
        const mint = (url.searchParams.get('mint') || '').trim();
        const usdNotional = Number(url.searchParams.get('usd') || 100);
        let cgPrice = Number(url.searchParams.get('cgPrice') || 0);
        if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) {
          return sendJson(res, 400, { ok: false, error: 'Valid Solana token mint is required' });
        }
        if (mint === USDC_MINT) {
          return sendJson(res, 200, {
            ok: true,
            mint,
            spread: { valid: true, coinGeckoPriceUsd: 1, jupiterEffectivePriceUsd: 1, spreadBps: 0, direction: 'AT_PAR' },
          });
        }

        const [tokRes, jupRes] = await Promise.all([
          client.getTokenData(mint),
          client.getJupiterQuoteUsdcToMint(mint, usdNotional),
        ]);
        const attr = tokRes.ok ? tokRes.data?.data?.attributes || {} : {};
        const decimals = attr.decimals != null ? Number(attr.decimals) : 6;
        if (cgPrice <= 0 && attr.price_usd) cgPrice = Number(attr.price_usd);

        if (!jupRes.ok) {
          return sendJson(res, 200, {
            ok: true,
            mint,
            symbol: attr.symbol || '',
            decimals,
            jupiter: jupRes,
            spread: { valid: false, coinGeckoPriceUsd: cgPrice, direction: 'UNAVAILABLE' },
          });
        }

        const spread = computeExecutionSpread({
          coinGeckoPriceUsd: cgPrice,
          usdNotional: jupRes.usdNotional,
          outAmountRaw: jupRes.outAmountRaw,
          tokenDecimals: decimals,
        });

        return sendJson(res, 200, {
          ok: true,
          mint,
          symbol: attr.symbol || '',
          decimals,
          jupiter: jupRes,
          spread,
        });
      }

      if (req.method === 'GET' && p === '/api/spread/curve') {
        const mint = (url.searchParams.get('mint') || '').trim();
        let cgPrice = Number(url.searchParams.get('cgPrice') || url.searchParams.get('priceUsd') || 0);
        const decimalsParam = url.searchParams.get('decimals');
        if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) {
          return sendJson(res, 400, { ok: false, error: 'Valid Solana token mint is required' });
        }
        if (mint === USDC_MINT) {
          const tiers = [100, 1000, 5000, 25000].map((usdNotional) => ({
            usdNotional,
            valid: true,
            tokensOut: usdNotional,
            effectivePriceUsd: 1,
            spreadBps: 0,
            priceImpactBps: 0,
            incrementalSlippageBps: 0,
            routeLabels: ['USDC-Par'],
            error: null,
          }));
          return sendJson(res, 200, {
            ok: true,
            mint,
            decimals: 6,
            curve: { valid: true, coinGeckoPriceUsd: 1, tiers, maxSpreadBps: 0, liquidityGrade: 'DEEP' },
          });
        }

        const [tokRes, jupCurve] = await Promise.all([
          client.getTokenData(mint),
          client.getJupiterSlippageCurve(mint, [100, 1000, 5000, 25000]),
        ]);
        const attr = tokRes.ok ? tokRes.data?.data?.attributes || {} : {};
        const decimals = decimalsParam != null ? Number(decimalsParam) : attr.decimals != null ? Number(attr.decimals) : 6;
        if (cgPrice <= 0 && attr.price_usd) cgPrice = Number(attr.price_usd);

        const curve = computeSlippageCurve({ coinGeckoPriceUsd: cgPrice, tokenDecimals: decimals, quotes: jupCurve.quotes });
        return sendJson(res, 200, { ok: true, mint, symbol: attr.symbol || '', decimals, curve, quotes: jupCurve.quotes });
      }

      if (req.method === 'GET' && p === '/api/backtest/strategy') {
        const pool = (url.searchParams.get('pool') || '').trim();
        if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(pool)) {
          return sendJson(res, 400, { ok: false, error: 'Valid Solana pool address is required' });
        }
        const strategy = String(url.searchParams.get('strategy') || 'all');
        const budgetUsd = Number(url.searchParams.get('budget') || 1000);
        const feeBps = Number(url.searchParams.get('feeBps') || 10);
        const slippageBps = Number(url.searchParams.get('slippageBps') || 15);
        const timeframe = String(url.searchParams.get('timeframe') || 'hour');
        const limit = Number(url.searchParams.get('limit') || 48);

        const ohlcvRes = await client.getPoolOhlcv(pool, timeframe, limit);
        if (!ohlcvRes.ok) {
          return sendJson(res, ohlcvRes.status || 502, { ok: false, error: ohlcvRes.error });
        }
        const ohlcvList = ohlcvRes.data?.data?.attributes?.ohlcv_list || [];
        const result =
          strategy === 'all'
            ? compareStrategies({ ohlcvList, budgetUsd, feeBps, slippageBps })
            : runStrategyBacktest({ ohlcvList, strategy, budgetUsd, feeBps, slippageBps });

        return sendJson(res, result.ok ? 200 : 400, {
          ...result,
          poolAddress: pool,
          timeframe,
          endpoint: ohlcvRes.endpoint,
          fetchedAtUtc: ohlcvRes.fetchedAtUtc,
        });
      }

      if ((req.method === 'GET' || req.method === 'POST') && p === '/api/simulate/dca') {
        const params = req.method === 'POST' ? await readJsonBody(req) : Object.fromEntries(url.searchParams);
        const pool = String(params.pool || '').trim();
        if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(pool)) {
          return sendJson(res, 400, { ok: false, error: 'Valid Solana pool address is required' });
        }
        const budgetUsd = Number(params.budget || 1000);
        const tranches = Number(params.tranches || 8);
        const timeframe = String(params.timeframe || 'hour');
        const limit = Number(params.limit || 48);

        const ohlcvRes = await client.getPoolOhlcv(pool, timeframe, limit);
        if (!ohlcvRes.ok) {
          return sendJson(res, ohlcvRes.status || 502, { ok: false, error: ohlcvRes.error });
        }

        const ohlcvList = ohlcvRes.data?.data?.attributes?.ohlcv_list || [];
        const sim = simulatePaperDca({ ohlcvList, budgetUsd, tranches });
        return sendJson(res, sim.ok ? 200 : 400, {
          ...sim,
          poolAddress: pool,
          timeframe,
          endpoint: ohlcvRes.endpoint,
          fetchedAtUtc: ohlcvRes.fetchedAtUtc,
        });
      }

      if (req.method === 'GET') {
        return serveStatic(p, res);
      }
      return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: err?.message || 'Internal error' });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 3102);
  const server = createSpreadDeskServer();
  // Local default is loopback only. Set HOST=0.0.0.0 when running inside a container or on a host.
  const host = process.env.HOST || '127.0.0.1';
  server.listen(port, host, () => {
    console.log(`LongTail SpreadDesk v2 listening on http://${host}:${port} (Powered by CoinGecko API)`);
  });
}
