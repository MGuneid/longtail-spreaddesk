import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SpreadMarketClient, USDC_MINT } from './marketClient.mjs';
import { computeExecutionSpread, simulatePaperDca } from './simulator.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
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

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const p = url.pathname;

      if (req.method === 'GET' && p === '/api/health') {
        return sendJson(res, 200, {
          ok: true,
          service: 'LongTail SpreadDesk',
          attribution: 'Data by CoinGecko API',
          tierStatus: client.statusSummary(),
          utc: new Date().toISOString(),
        });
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
    console.log(`LongTail SpreadDesk listening on http://${host}:${port} (Data by CoinGecko API)`);
  });
}
