# SUBMISSION: LongTail SpreadDesk v2

Track: **Trading & Financial Markets** (CoinGecko "Long Tail" on Solana, Superteam Earn)
Deadline: 15 Dec 2026 23:59 UTC (4:59 PM Calgary)
Attribution: [Powered by CoinGecko API](https://www.coingecko.com/en/api)
Live demo slot: `<LIVE_URL>`
Demo video slot: https://youtu.be/D5_9ECmVIGs

## Summary

Quoted token prices on Solana hide non-linear slippage across trade sizes and realistic strategy execution costs. LongTail SpreadDesk v2 queries CoinGecko Solana onchain pool/OHLCV telemetry alongside four-tier Jupiter USDC quotes (`$100`, `$1,000`, `$5,000`, `$25,000`), grading pool liquidity depth (`DEEP` / `MODERATE` / `THIN` / `ILLIQUID`) and benchmarking DCA, Z-Score Mean Reversion, and EMA Crossover strategies with explicit fee and slippage bps drag. A dedicated Solana LST & RWA Desk pairs verified Solana mint metadata (`JitoSOL`, `mSOL`, `bSOL`, `jupSOL`, `INF`, `USDY`, `PYUSD`) with live CoinGecko market data.

## Implemented Capabilities

- Multi-size Jupiter Slippage Curve (`$100`, `$1k`, `$5k`, `$25k`) with incremental slippage bps vs `$100` and liquidity grade (`src/simulator.mjs`, `GET /api/spread/curve`).
- Three-strategy quantitative OHLCV backtester (`dca_baseline`, `mean_reversion_zscore`, `ema_crossover`) reporting return, Sharpe, Sortino, Max Drawdown, Win Rate, and Profit Factor (`src/backtester.mjs`, `GET /api/backtest/strategy`).
- Solana-native LST & RWA Basket endpoint (`GET /api/markets/solana-rwa`) alongside tokenized stocks and RWA categories (`Powered by CoinGecko API`).
- Per-IP sliding-window rate limiter (`RATE_LIMIT_RPM`, HTTP 429 + `Retry-After`) and HTTPS same-origin + `RENDER_EXTERNAL_URL` / `SPACE_HOST` / `ALLOWED_ORIGINS` enforcement.

## Run Commands

```bash
cp .env.example .env
npm start
npm test          # 22/22 passing (0 fail, 0 skip)
```

## Deploy Config (Render Blueprint + Hugging Face Spaces Docker)

### Option A — Render Web Service (`render.yaml`)
- Uses included [`render.yaml`](render.yaml) (`runtime: node`, `NODE_VERSION=24`, `HOST=0.0.0.0`, `startCommand: npm start`, `healthCheckPath: /api/health`).
- Add `COINGECKO_API_KEY` (secret) and set `COINGECKO_API_TIER=pro` (or `demo`).

### Option B — Hugging Face Spaces (`Dockerfile`)
- Create a **Docker** Space (CPU basic free), copy `src/`, `public/`, `package.json`, `Dockerfile`, `.dockerignore`, `.env.example`, `LICENSE` (keep the Space's own `README.md` YAML header and ensure `app_port: 7860` is present):

```yaml
---
title: LongTail SpreadDesk
emoji: 📊
sdk: docker
app_port: 7860
---
```

- Add Space secrets: `COINGECKO_API_KEY` and `COINGECKO_API_TIER=pro`. `Dockerfile` binds `HOST=0.0.0.0`, `PORT=7860`, and runs as non-root `USER node`.

## Demo-Video Script & Shot List (2 min 45 sec, max 3 min)

Prep: run `npm start` (or open `<LIVE_URL>`) at `1440px` width, `100%` zoom, single clean tab, no `.env` or secret values on screen.

| Time | Screen & Exact Clicks | Spoken Script / Proof Point |
|---|---|---|
| `0:00–0:20` | Landing view at `/` (`http://127.0.0.1:3102` or `<LIVE_URL>`). Point to top header tier pill, **Powered by CoinGecko API** badge, and **Live Solana Pool vs. Jupiter Execution** table. | "Spot charts on long-tail Solana tokens tell you last-print price, not what executing $1,000 or $25,000 actually costs. LongTail SpreadDesk v2 pairs CoinGecko onchain telemetry with real multi-size Jupiter quotes and a multi-strategy OHLCV backtester." |
| `0:20–1:00` | Click a deep pool and then a thinner pool in **Live Solana Pool vs. Jupiter Execution**. Point at the top spread banner and **Multi-Size Slippage Curve ($100 – $25k)** table + `Grade: DEEP/MODERATE/THIN/ILLIQUID` pill. | "Selecting a pool queries Jupiter USDC routes across $100, $1,000, $5,000, and $25,000 in parallel, showing effective fill price, spread in basis points vs CoinGecko spot, and incremental slippage as trade size scales." |
| `1:00–1:50` | In **Paper Simulator & Quantitative Strategy Backtester**, adjust **Budget ($)**, **DCA Slices**, **Fee (bps)**, **Slip (bps)**, and **Timeframe**, then click **Run Backtest**. Inspect the multi-line SVG chart and comparison table (`DCA Baseline`, `Mean-Reversion Z`, `EMA Crossover`). | "Next we replay real CoinGecko OHLCV candles under explicit fee and slippage drag, comparing Lump Sum, DCA Baseline, Mean-Reversion Z-Score, and EMA Crossover across return, max drawdown, Sharpe, Sortino, win rate, and profit factor." |
| `1:50–2:25` | Click the **Solana LST & RWA Desk** navigation tab. Highlight the verified **Solana-Native LST, RWA & Stable Basket (Mints + Live Markets)** rows (`JitoSOL`, `mSOL`, `bSOL`, `USDY`, `PYUSD`), then click a valid Solana mint row to jump straight back to its Jupiter slippage curve. Scroll briefly to show CoinGecko Tokenized Stocks & RWA category tables. | "Clicking any Solana LST or RWA mint jumps straight into its 4-tier Jupiter slippage curve, paired with CoinGecko's tokenized-stock and RWA market feeds." |
| `2:25–2:45` | Switch to terminal: run `npm test` (`22/22 pass`). Point out README **Known Limits**. | "Strictly read-only simulation with zero external dependencies and 22 passing tests. Powered by CoinGecko API." |

## Submission Form Answers (Superteam Earn — Trading & Financial Markets)

Listing: `https://superteam.fun/earn/listing/long-tail-trading-and-financial-markets-with-coingecko-data`

- **Public GitHub repository:** `https://github.com/MGuneid/longtail-spreaddesk`
- **Demo video (up to 3 minutes):** https://youtu.be/D5_9ECmVIGs
- **Project name and one-line pitch:**
  `LongTail SpreadDesk: measures real 4-tier Solana execution slippage ($100–$25k on Jupiter) vs CoinGecko spot price and benchmarks DCA, Mean-Reversion Z-Score, and EMA Crossover strategies on live OHLCV candles. Read-only and simulated. Live: <LIVE_URL>`
- **What role does CoinGecko API play in your project?**
  `CoinGecko is the primary spot, candle, and asset-universe engine. SpreadDesk queries /onchain/networks/solana/trending_pools and /tokens/{mint} for spot price and decimals; /onchain/networks/solana/pools/{pool}/ohlcv/{minute|hour|day} for the multi-strategy backtester; /coins/markets across our verified Solana LST/RWA basket plus tokenized-stock, real-world-assets-rwa, and solana-ecosystem categories; and /search/trending. All requests run through a 60-second cached server proxy so keys never reach the browser, and "Powered by CoinGecko API" (hyperlinked) appears on every view.`
- **How does your project use Solana?**
  `All pool discovery, token decimals, and historical candles cover Solana pools via CoinGecko, paired with verified Solana mint addresses for native LSTs and RWAs (JitoSOL, mSOL, bSOL, jupSOL, INF, USDY, PYUSD). For every pool or mint, SpreadDesk fetches live four-tier USDC -> Mint quotes ($100, $1,000, $5,000, $25,000) from Jupiter Lite to measure spread bps and liquidity depth. Strictly read-only: no wallet, no signing, no onchain swaps. The broad tokenized-stock and RWA category tables come from global CoinGecko market data and are labeled clearly.`
- **Team members' X handles:** `<YOUR_X_HANDLE>`
- **Any feedback (optional):**
  `The category slugs tokenized-stock, real-world-assets-rwa, and solana-ecosystem worked directly on /coins/markets, and /onchain pool OHLCV endpoints powered clean multi-strategy backtests. Adding an optional network/ecosystem filter directly inside /coins/markets would make Solana-only tokenized asset terminals much simpler.`

## Known Boundaries

- Read-only paper terminal: no wallet integration, private keys, or onchain transactions.
- Backtest window uses fetched CoinGecko OHLCV bars (up to 168 bars per query).
- Zero external npm dependencies (Node.js 24+ native runtime).
