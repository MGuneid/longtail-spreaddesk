import http from 'node:http';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BASE58_RE, SpreadMarketClient, USDC_MINT } from './marketClient.mjs';
import { computeExecutionSpread, computeSlippageCurve, simulatePaperDca } from './simulator.mjs';
import { compareStrategies, runStrategyBacktest } from './backtester.mjs';
import { createRateLimiter } from './rateLimit.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../public');
const PUBLIC_REAL = fs.realpathSync(PUBLIC_DIR);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

function makeHttpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function sendJson(res, status, payload, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload));
}

function normalizeIp(raw) {
  const trimmed = String(raw || '').trim();
  const normalized = trimmed.startsWith('::ffff:') ? trimmed.slice(7) : trimmed;
  return net.isIP(normalized) ? normalized : null;
}

function getClientIp(req) {
  const behindTrustedProxy = Boolean(
    String(process.env.SPACE_HOST || process.env.RENDER_EXTERNAL_URL || process.env.RENDER || '').trim(),
  );
  if (behindTrustedProxy) {
    const xff = req?.headers?.['x-forwarded-for'];
    const xffStr = Array.isArray(xff) ? xff.join(',') : String(xff || '');
    if (xffStr) {
      const parts = xffStr.split(',');
      for (let i = parts.length - 1; i >= 0; i -= 1) {
        const ip = normalizeIp(parts[i]);
        if (ip) return ip;
      }
    }
  }
  return normalizeIp(req?.socket?.remoteAddress) || 'unknown';
}

function parseHttpOrigin(raw) {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed;
  } catch {
    return null;
  }
}

function isAllowedOrigin(req, extraAllowedOrigins = []) {
  const originHeader = req?.headers?.origin;
  if (originHeader === undefined) return true;
  const val = Array.isArray(originHeader) ? originHeader[0] : String(originHeader);
  const parsed = parseHttpOrigin(val);
  if (!parsed) return false;

  if (parsed.protocol === 'http:' && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')) {
    return true;
  }

  const hostHeader = req?.headers?.host;
  if (parsed.protocol === 'https:' && typeof hostHeader === 'string' && hostHeader.trim()) {
    try {
      const reqHostUrl = new URL(`https://${hostHeader.trim()}`);
      if (
        !reqHostUrl.username &&
        !reqHostUrl.password &&
        reqHostUrl.pathname === '/' &&
        !reqHostUrl.search &&
        !reqHostUrl.hash &&
        parsed.host.toLowerCase() === reqHostUrl.host.toLowerCase()
      ) {
        return true;
      }
    } catch {
      // Ignore malformed Host header and fall through to explicit allowlists.
    }
  }

  const spaceHostRaw = String(process.env.SPACE_HOST || '').trim();
  if (spaceHostRaw && parsed.protocol === 'https:') {
    try {
      const spaceUrl = new URL(spaceHostRaw.includes('://') ? spaceHostRaw : `https://${spaceHostRaw}`);
      if (
        !spaceUrl.username &&
        !spaceUrl.password &&
        spaceUrl.pathname === '/' &&
        parsed.host.toLowerCase() === spaceUrl.host.toLowerCase()
      ) {
        return true;
      }
    } catch {
      // Ignore malformed SPACE_HOST.
    }
  }

  const candidates = [];
  if (process.env.RENDER_EXTERNAL_URL) candidates.push(process.env.RENDER_EXTERNAL_URL);
  if (process.env.ALLOWED_ORIGINS) {
    candidates.push(
      ...String(process.env.ALLOWED_ORIGINS)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    );
  }
  if (Array.isArray(extraAllowedOrigins)) {
    candidates.push(...extraAllowedOrigins);
  }
  for (const item of candidates) {
    const allowed = parseHttpOrigin(item);
    if (allowed && parsed.origin === allowed.origin) {
      return true;
    }
  }
  return false;
}

function queryParam(url, key) {
  return url.searchParams.has(key) ? url.searchParams.get(key) : undefined;
}

function parseNumParam(raw, fallback, { min = -Infinity, max = Infinity, integer = false, name = 'parameter' } = {}) {
  if (raw === undefined) return { ok: true, value: fallback };
  if (raw === null || typeof raw === 'boolean' || (typeof raw === 'string' && raw.trim() === '')) {
    return { ok: false, error: `${name} must be a finite number` };
  }
  const num = Number(raw);
  if (!Number.isFinite(num) || num < min || num > max || (integer && !Number.isInteger(num))) {
    const bounds =
      min !== -Infinity && max !== Infinity
        ? ` between ${min} and ${max}`
        : min !== -Infinity
          ? ` >= ${min}`
          : '';
    return { ok: false, error: `${name} must be a finite${integer ? ' integer' : ''} number${bounds}` };
  }
  return { ok: true, value: num };
}

async function readJsonBody(req) {
  const chunks = [];
  let len = 0;
  for await (const c of req) {
    len += c.length;
    if (len > 64 * 1024) throw makeHttpError(413, 'Request body too large');
    chunks.push(c);
  }
  const buf = Buffer.concat(chunks);
  let s;
  try {
    s = new TextDecoder('utf-8', { fatal: true }).decode(buf).trim();
  } catch {
    throw makeHttpError(400, 'Invalid UTF-8 in request body');
  }
  if (!s) return {};
  try {
    return JSON.parse(s);
  } catch {
    throw makeHttpError(400, 'Invalid JSON in request body');
  }
}

function serveStatic(reqPath, res) {
  let decoded;
  try {
    decoded = decodeURIComponent(reqPath);
  } catch {
    return sendJson(res, 400, { ok: false, error: 'Invalid request path' });
  }
  if (decoded.includes('\0')) {
    return sendJson(res, 400, { ok: false, error: 'Invalid request path' });
  }
  const safePath = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  const candidate = path.resolve(PUBLIC_REAL, safePath);
  if (!candidate.startsWith(PUBLIC_REAL + path.sep)) {
    return sendJson(res, 404, { ok: false, error: 'Not found' });
  }
  let realFile;
  try {
    realFile = fs.realpathSync(candidate);
  } catch {
    return sendJson(res, 404, { ok: false, error: 'Not found' });
  }
  if (!realFile.startsWith(PUBLIC_REAL + path.sep) || fs.statSync(realFile).isDirectory()) {
    return sendJson(res, 404, { ok: false, error: 'Not found' });
  }
  const ext = path.extname(realFile).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
  fs.createReadStream(realFile).pipe(res);
}

export function createSpreadDeskServer(options = {}) {
  const client = options.client || new SpreadMarketClient();
  const checkLimit = createRateLimiter({
    rpm: options.rateLimitRpm ?? Number(process.env.RATE_LIMIT_RPM || 120),
    nowFn: options.nowFn,
  });

  return http.createServer(async (req, res) => {
    try {
      let url;
      try {
        url = new URL(req.url || '/', 'http://127.0.0.1');
      } catch {
        return sendJson(res, 400, { ok: false, error: 'Invalid request URL' });
      }
      const p = url.pathname;

      if (p.startsWith('/api/')) {
        if (!isAllowedOrigin(req, options.allowedOrigins)) {
          return sendJson(res, 403, { ok: false, error: 'Cross-origin request rejected' });
        }
        const ip = getClientIp(req);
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
        const pageParsed = parseNumParam(queryParam(url, 'page'), 1, { min: 1, max: 100, integer: true, name: 'page' });
        if (!pageParsed.ok) return sendJson(res, 400, pageParsed);
        const data = await client.getSolanaPools(pageParsed.value);
        return sendJson(res, data.ok ? 200 : data.status || 502, data);
      }

      if (req.method === 'GET' && p === '/api/spread/quote') {
        const mint = (url.searchParams.get('mint') || '').trim();
        if (!BASE58_RE.test(mint)) {
          return sendJson(res, 400, { ok: false, error: 'Valid Solana token mint is required' });
        }
        const usdParsed = parseNumParam(queryParam(url, 'usd'), 100, { min: 1, max: 1_000_000, name: 'usd' });
        if (!usdParsed.ok) return sendJson(res, 400, usdParsed);
        const cgParsed = parseNumParam(queryParam(url, 'cgPrice'), 0, { min: 0, name: 'cgPrice' });
        if (!cgParsed.ok) return sendJson(res, 400, cgParsed);

        const usdNotional = usdParsed.value;
        let cgPrice = cgParsed.value;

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
        if (!BASE58_RE.test(mint)) {
          return sendJson(res, 400, { ok: false, error: 'Valid Solana token mint is required' });
        }
        const rawCg = url.searchParams.has('cgPrice') ? queryParam(url, 'cgPrice') : queryParam(url, 'priceUsd');
        const cgParsed = parseNumParam(rawCg, 0, { min: 0, name: 'cgPrice' });
        if (!cgParsed.ok) return sendJson(res, 400, cgParsed);
        const decParsed = parseNumParam(queryParam(url, 'decimals'), null, { min: 0, max: 18, integer: true, name: 'decimals' });
        if (!decParsed.ok) return sendJson(res, 400, decParsed);

        let cgPrice = cgParsed.value;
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
        const decimals = decParsed.value !== null ? decParsed.value : attr.decimals != null ? Number(attr.decimals) : 6;
        if (cgPrice <= 0 && attr.price_usd) cgPrice = Number(attr.price_usd);

        const curve = computeSlippageCurve({ coinGeckoPriceUsd: cgPrice, tokenDecimals: decimals, quotes: jupCurve.quotes });
        return sendJson(res, 200, { ok: true, mint, symbol: attr.symbol || '', decimals, curve, quotes: jupCurve.quotes });
      }

      if (req.method === 'GET' && p === '/api/backtest/strategy') {
        const pool = (url.searchParams.get('pool') || '').trim();
        if (!BASE58_RE.test(pool)) {
          return sendJson(res, 400, { ok: false, error: 'Valid Solana pool address is required' });
        }
        const strategy = String(url.searchParams.get('strategy') || 'all');
        const validStrategies = ['all', 'dca_baseline', 'mean_reversion_zscore', 'ema_crossover'];
        if (!validStrategies.includes(strategy)) {
          return sendJson(res, 400, {
            ok: false,
            error: `Unsupported strategy ${strategy}. Expected one of: ${validStrategies.join(', ')}`,
          });
        }

        const budgetParsed = parseNumParam(queryParam(url, 'budget'), 1000, { min: 10, name: 'budget' });
        if (!budgetParsed.ok) return sendJson(res, 400, budgetParsed);
        const feeParsed = parseNumParam(queryParam(url, 'feeBps'), 10, { min: 0, max: 2500, name: 'feeBps' });
        if (!feeParsed.ok) return sendJson(res, 400, feeParsed);
        const slipParsed = parseNumParam(queryParam(url, 'slippageBps'), 15, { min: 0, max: 2500, name: 'slippageBps' });
        if (!slipParsed.ok) return sendJson(res, 400, slipParsed);
        const tranchesParsed = parseNumParam(queryParam(url, 'tranches'), 8, { min: 2, max: 200, name: 'tranches' });
        if (!tranchesParsed.ok) return sendJson(res, 400, tranchesParsed);
        const limitParsed = parseNumParam(queryParam(url, 'limit'), 48, { min: 2, max: 168, integer: true, name: 'limit' });
        if (!limitParsed.ok) return sendJson(res, 400, limitParsed);

        const timeframe = String(url.searchParams.get('timeframe') || 'hour');
        const ohlcvRes = await client.getPoolOhlcv(pool, timeframe, limitParsed.value);
        if (!ohlcvRes.ok) {
          return sendJson(res, ohlcvRes.status || 502, { ok: false, error: ohlcvRes.error });
        }
        const ohlcvList = ohlcvRes.data?.data?.attributes?.ohlcv_list || [];
        const params = { tranches: tranchesParsed.value };
        const result =
          strategy === 'all'
            ? compareStrategies({
                ohlcvList,
                budgetUsd: budgetParsed.value,
                feeBps: feeParsed.value,
                slippageBps: slipParsed.value,
                params,
              })
            : runStrategyBacktest({
                ohlcvList,
                strategy,
                budgetUsd: budgetParsed.value,
                feeBps: feeParsed.value,
                slippageBps: slipParsed.value,
                params,
              });

        return sendJson(res, result.ok ? 200 : 400, {
          ...result,
          poolAddress: pool,
          timeframe,
          endpoint: ohlcvRes.endpoint,
          fetchedAtUtc: ohlcvRes.fetchedAtUtc,
        });
      }

      if ((req.method === 'GET' || req.method === 'POST') && p === '/api/simulate/dca') {
        if (req.method === 'POST') {
          const ct = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
          if (ct !== 'application/json') {
            return sendJson(res, 415, { ok: false, error: 'Content-Type must be application/json' });
          }
        }
        const params = req.method === 'POST' ? await readJsonBody(req) : Object.fromEntries(url.searchParams);
        if (!params || typeof params !== 'object' || Array.isArray(params)) {
          return sendJson(res, 400, { ok: false, error: 'Request body must be a JSON object' });
        }
        const pool = String(params.pool || '').trim();
        if (!BASE58_RE.test(pool)) {
          return sendJson(res, 400, { ok: false, error: 'Valid Solana pool address is required' });
        }
        const budgetParsed = parseNumParam(params.budget, 1000, { min: 10, name: 'budget' });
        if (!budgetParsed.ok) return sendJson(res, 400, budgetParsed);
        const tranchesParsed = parseNumParam(params.tranches, 8, { min: 2, max: 200, name: 'tranches' });
        if (!tranchesParsed.ok) return sendJson(res, 400, tranchesParsed);
        const limitParsed = parseNumParam(params.limit, 48, { min: 2, max: 168, integer: true, name: 'limit' });
        if (!limitParsed.ok) return sendJson(res, 400, limitParsed);

        const timeframe = String(params.timeframe || 'hour');
        const ohlcvRes = await client.getPoolOhlcv(pool, timeframe, limitParsed.value);
        if (!ohlcvRes.ok) {
          return sendJson(res, ohlcvRes.status || 502, { ok: false, error: ohlcvRes.error });
        }

        const ohlcvList = ohlcvRes.data?.data?.attributes?.ohlcv_list || [];
        const sim = simulatePaperDca({
          ohlcvList,
          budgetUsd: budgetParsed.value,
          tranches: tranchesParsed.value,
        });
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
      const status = Number.isInteger(err?.status) && err.status >= 400 && err.status < 600 ? err.status : 500;
      return sendJson(res, status, { ok: false, error: err?.message || 'Internal error' });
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
