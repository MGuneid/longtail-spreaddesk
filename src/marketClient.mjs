import fs from 'node:fs';
import path from 'node:path';

export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const SOL_MINT = 'So11111111111111111111111111111111111111112';
export const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export const SOLANA_NATIVE_BASKET = [
  { id: 'jito-staked-sol', symbol: 'JITOSOL', name: 'Jito Staked SOL', category: 'Solana LST', mint: 'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn', decimals: 9 },
  { id: 'msol', symbol: 'MSOL', name: 'Marinade Staked SOL', category: 'Solana LST', mint: 'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So', decimals: 9 },
  { id: 'blazestake-staked-sol', symbol: 'BSOL', name: 'BlazeStake Staked SOL', category: 'Solana LST', mint: 'bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1', decimals: 9 },
  { id: 'jupiter-staked-sol', symbol: 'JUPSOL', name: 'Jupiter Staked SOL', category: 'Solana LST', mint: 'jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v', decimals: 9 },
  { id: 'socean-staked-sol', symbol: 'INF', name: 'Sanctum Infinity', category: 'Solana LST', mint: '5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm', decimals: 9 },
  { id: 'ondo-us-dollar-yield', symbol: 'USDY', name: 'Ondo US Dollar Yield', category: 'Solana RWA', mint: 'A1KLoBrKBde8Ty9qtNQUtq3C2ortoC3u7twggz7sEto6', decimals: 6 },
  { id: 'paypal-usd', symbol: 'PYUSD', name: 'PayPal USD', category: 'Solana Stable/RWA', mint: '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo', decimals: 6 },
  { id: 'ondo-finance', symbol: 'ONDO', name: 'Ondo Finance', category: 'RWA Governance', mint: null, decimals: 18 },
];

export function loadLocalEnv(cwd = process.cwd()) {
  const envPath = path.join(cwd, '.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const k = trimmed.slice(0, eq).trim();
    let v = trimmed.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    if (!process.env[k]) process.env[k] = v;
  }
}

export class SpreadMarketClient {
  constructor(options = {}) {
    loadLocalEnv();
    this.tier = (options.tier || process.env.COINGECKO_API_TIER || 'demo').toLowerCase() === 'pro' ? 'pro' : 'demo';
    this.apiKey = (options.apiKey ?? process.env.COINGECKO_API_KEY ?? '').trim();
    this.baseUrl = this.tier === 'pro' ? 'https://pro-api.coingecko.com/api/v3' : 'https://api.coingecko.com/api/v3';
    this.authHeader = this.tier === 'pro' ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key';
    this.cacheTtlMs = options.cacheTtlMs ?? 60_000;
    const cap = Number(options.maxCacheEntries ?? 500);
    this.maxCacheEntries = Number.isFinite(cap) && cap >= 1 ? Math.trunc(cap) : 500;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.cache = new Map();
  }

  _setCache(key, entry, now = Date.now()) {
    if (this.cache.has(key)) {
      this.cache.delete(key);
    }
    if (this.cache.size >= this.maxCacheEntries) {
      for (const k of [...this.cache.keys()]) {
        const v = this.cache.get(k);
        if (v && v.expiresAt <= now) {
          this.cache.delete(k);
        }
      }
      while (this.cache.size >= this.maxCacheEntries) {
        const oldestKey = this.cache.keys().next().value;
        if (oldestKey === undefined) break;
        this.cache.delete(oldestKey);
      }
    }
    this.cache.set(key, entry);
  }

  statusSummary() {
    return {
      tier: this.tier,
      baseUrl: this.baseUrl,
      keyConfigured: this.apiKey.length > 0,
    };
  }

  async cgRequest(endpointPath) {
    const url = `${this.baseUrl}${endpointPath}`;
    const now = Date.now();
    const hit = this.cache.get(url);
    if (hit) {
      if (hit.expiresAt > now) {
        this.cache.delete(url);
        this.cache.set(url, hit);
        return { ...hit.value, cached: true };
      }
      this.cache.delete(url);
    }

    const headers = { Accept: 'application/json', 'User-Agent': 'LongTailSpreadDesk/1.0' };
    if (this.apiKey) headers[this.authHeader] = this.apiKey;

    let lastStatus = 0;
    let lastError = '';
    for (let i = 0; i < 3; i += 1) {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 15_000);
      try {
        const res = await this.fetchImpl(url, { headers, signal: ac.signal });
        clearTimeout(timer);
        lastStatus = res.status;
        if (res.status === 200) {
          const data = await res.json();
          const result = {
            ok: true,
            status: 200,
            endpoint: endpointPath,
            fetchedAtUtc: new Date().toISOString(),
            data,
          };
          this._setCache(url, { expiresAt: Date.now() + this.cacheTtlMs, value: result });
          return { ...result, cached: false };
        }
        lastError = `HTTP ${res.status}: ${(await res.text()).slice(0, 160)}`;
        if (res.status !== 429 && res.status < 500) break;
      } catch (err) {
        clearTimeout(timer);
        lastError = err?.name === 'AbortError' ? 'Timeout (15s)' : (err?.message || 'Fetch failed');
      }
      if (i < 2) await new Promise((r) => setTimeout(r, 500 * 2 ** i));
    }
    return {
      ok: false,
      status: lastStatus,
      endpoint: endpointPath,
      fetchedAtUtc: new Date().toISOString(),
      error: lastError,
      data: null,
      cached: false,
    };
  }

  async getRwaAndTokenizedStocks() {
    const [stocksRes, rwaRes, trendingRes, solEcoRes] = await Promise.all([
      this.cgRequest('/coins/markets?vs_currency=usd&category=tokenized-stock&order=market_cap_desc&per_page=15&page=1'),
      this.cgRequest('/coins/markets?vs_currency=usd&category=real-world-assets-rwa&order=market_cap_desc&per_page=15&page=1'),
      this.cgRequest('/search/trending'),
      this.cgRequest('/coins/markets?vs_currency=usd&category=solana-ecosystem&order=volume_desc&per_page=15&page=1'),
    ]);

    return {
      ok: stocksRes.ok || rwaRes.ok || solEcoRes.ok,
      fetchedAtUtc: new Date().toISOString(),
      tokenizedStocks: stocksRes.ok ? stocksRes.data : [],
      rwaMarkets: rwaRes.ok ? rwaRes.data : [],
      solanaEcosystem: solEcoRes.ok ? solEcoRes.data : [],
      trendingRwas: trendingRes.ok ? (trendingRes.data?.rwas || []) : [],
      trendingCoins: trendingRes.ok ? (trendingRes.data?.coins || []).slice(0, 10) : [],
    };
  }

  async getSolanaPools(page = 1) {
    const res = await this.cgRequest(`/onchain/networks/solana/trending_pools?include=base_token,quote_token,dex&page=${page}`);
    if (!res.ok) return res;

    const incMap = new Map();
    for (const item of res.data?.included || []) {
      if (item?.id) incMap.set(item.id, item.attributes || {});
    }

    const pools = (res.data?.data || [])
      .map((p) => {
        const a = p.attributes || {};
        const rel = p.relationships || {};
        const baseId = rel.base_token?.data?.id || '';
        const quoteId = rel.quote_token?.data?.id || '';
        const dexId = rel.dex?.data?.id || '';
        const baseAttr = incMap.get(baseId) || {};
        const quoteAttr = incMap.get(quoteId) || {};
        const dexAttr = incMap.get(dexId) || {};

        const strip = (s) => (s.includes('_') ? s.split('_').slice(1).join('_') : s);
        const poolAddress = String(a.address || strip(p.id || '')).trim();
        const baseMint = String(baseAttr.address || strip(baseId)).trim();
        return {
          poolAddress,
          name: a.name || `${baseAttr.symbol || 'TOKEN'} / ${quoteAttr.symbol || 'SOL'}`,
          dex: dexAttr.name || dexId || 'unknown',
          baseMint,
          baseSymbol: baseAttr.symbol || (a.name ? a.name.split('/')[0].trim() : 'TOKEN'),
          coingeckoCoinId: baseAttr.coingecko_coin_id || null,
          priceUsd: Number(a.base_token_price_usd || 0),
          reserveUsd: Number(a.reserve_in_usd || 0),
          volume24hUsd: Number(a.volume_usd?.h24 || 0),
          priceChange24hPct: Number(a.price_change_percentage?.h24 || 0),
        };
      })
      .filter((p) => BASE58_RE.test(p.poolAddress) && BASE58_RE.test(p.baseMint));

    return {
      ok: true,
      endpoint: res.endpoint,
      fetchedAtUtc: res.fetchedAtUtc,
      cached: res.cached,
      pools,
    };
  }

  async getTokenData(mint) {
    return this.cgRequest(`/onchain/networks/solana/tokens/${encodeURIComponent(mint)}`);
  }

  async getPoolOhlcv(poolAddress, timeframe = 'hour', limit = 48) {
    const safeTf = ['minute', 'hour', 'day'].includes(timeframe) ? timeframe : 'hour';
    const safeLimit = Math.max(4, Math.min(168, Number(limit) || 48));
    return this.cgRequest(`/onchain/networks/solana/pools/${encodeURIComponent(poolAddress)}/ohlcv/${safeTf}?limit=${safeLimit}`);
  }

  async getJupiterQuoteUsdcToMint(outputMint, usdNotional = 100) {
    const cleanMint = String(outputMint || '').trim();
    if (!BASE58_RE.test(cleanMint)) {
      return { ok: false, status: 400, error: 'Valid Solana token mint is required' };
    }
    const notionalNum = Number(usdNotional);
    if (!Number.isFinite(notionalNum) || notionalNum < 1 || notionalNum > 1_000_000) {
      return {
        ok: false,
        status: 400,
        error: 'usdNotional must be a finite number between 1 and 1,000,000',
      };
    }
    const usdcRaw = Math.round(notionalNum * 1_000_000);
    const qs = new URLSearchParams({
      inputMint: USDC_MINT,
      outputMint: cleanMint,
      amount: String(usdcRaw),
      slippageBps: '50',
    });
    const url = `https://lite-api.jup.ag/swap/v1/quote?${qs.toString()}`;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 10_000);
    try {
      const res = await this.fetchImpl(url, {
        headers: { Accept: 'application/json', 'User-Agent': 'LongTailSpreadDesk/1.0' },
        signal: ac.signal,
      });
      clearTimeout(timer);
      if (!res.ok) {
        return { ok: false, status: res.status, error: `Jupiter HTTP ${res.status}` };
      }
      const data = await res.json();
      return {
        ok: true,
        usdNotional: usdcRaw / 1_000_000,
        outAmountRaw: data.outAmount,
        priceImpactPct: Number(data.priceImpactPct || 0),
        routeHops: Array.isArray(data.routePlan) ? data.routePlan.length : 0,
        routeLabels: (data.routePlan || []).map((r) => r?.swapInfo?.label).filter(Boolean),
      };
    } catch (err) {
      clearTimeout(timer);
      return { ok: false, status: 0, error: err?.message || 'Jupiter request failed' };
    }
  }

  async getSolanaNativeRwaBasket() {
    const ids = SOLANA_NATIVE_BASKET.map((x) => x.id).join(',');
    const res = await this.cgRequest(
      `/coins/markets?vs_currency=usd&ids=${encodeURIComponent(ids)}&order=market_cap_desc&per_page=20&page=1`,
    );
    const byId = new Map((Array.isArray(res.data) ? res.data : []).map((row) => [row.id, row]));
    const assets = SOLANA_NATIVE_BASKET.map((item) => {
      const m = byId.get(item.id) || {};
      return {
        ...item,
        current_price: m.current_price ?? null,
        market_cap: m.market_cap ?? null,
        total_volume: m.total_volume ?? null,
        price_change_percentage_24h: m.price_change_percentage_24h ?? null,
        marketDataAvailable: Boolean(m.id),
      };
    });
    return {
      ok: res.ok,
      status: res.status,
      endpoint: res.endpoint,
      fetchedAtUtc: res.fetchedAtUtc,
      cached: res.cached,
      assets,
    };
  }

  async getJupiterSlippageCurve(outputMint, notionals = [100, 1000, 5000, 25000]) {
    const cleanTiers = (Array.isArray(notionals) ? notionals : [100, 1000, 5000, 25000])
      .map((n) => Number(n))
      .filter((n) => Number.isFinite(n) && n > 0);
    const quotes = await Promise.all(cleanTiers.map((usd) => this.getJupiterQuoteUsdcToMint(outputMint, usd)));
    return { mint: outputMint, notionals: cleanTiers, quotes };
  }
}
