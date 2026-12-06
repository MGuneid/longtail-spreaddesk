# LongTail SpreadDesk v2: Solana Slippage Curves & OHLCV Strategy Backtester

**Hackathon:** CoinGecko "Long Tail" on Solana (Superteam Earn), track **Trading & Financial Markets**
**Attribution:** [Powered by CoinGecko API](https://www.coingecko.com/en/api)

SpreadDesk v2 measures what trading long-tail Solana tokens and Solana-native RWAs/LSTs costs across four order sizes on Jupiter (`$100`, `$1,000`, `$5,000`, `$25,000`) compared against CoinGecko onchain spot pricing, then backtests three quantitative execution strategies over live OHLCV candles with configurable fee and slippage drag.

![LongTail SpreadDesk v2 slippage curve and strategy backtester](docs/screenshot-v2.png)

## Capabilities

- **Live Solana Pool Table (`GET /api/markets/solana-pools`):** Lists trending Solana pools with price, liquidity, 24h volume, and 24h price change.
- **Multi-Size Jupiter Slippage Curve (`computeSlippageCurve`, `GET /api/spread/curve`):** Quotes 100, 1000, 5000, and 25000 USDC orders on Jupiter Lite, tracks spread bps and incremental slippage vs 100 USDC, and grades pool depth (`DEEP`, `MODERATE`, `THIN`, `ILLIQUID`).
- **OHLCV Strategy Backtester (`runStrategyBacktest`, `GET /api/backtest/strategy`):** Compares `dca_baseline`, `mean_reversion_zscore`, and `ema_crossover` over live CoinGecko pool candles with customizable `feeBps` and `slippageBps`, computing return, max drawdown, Sharpe ratio, Sortino ratio, win rate, and profit factor.
- **Solana-Native LST & RWA Basket (`GET /api/markets/solana-rwa`):** Pairs verified Solana LST/RWA mint metadata (`JITOSOL`, `MSOL`, `BSOL`, `JUPSOL`, `INF`, `USDY`, `PYUSD`, `ONDO`) with CoinGecko market telemetry, alongside tokenized-stock and RWA category views.
- **Per-IP Rate Limiter (`createRateLimiter`):** Sliding-window request limiter on API endpoints configurable via `RATE_LIMIT_RPM` (default 120), emitting HTTP 429 + `Retry-After`.

## How CoinGecko API is used

All CoinGecko calls run server-side using `COINGECKO_API_KEY` with a 60-second in-memory cache:

- `/coins/markets` (Solana RWA/LST basket, `tokenized-stock`, `real-world-assets-rwa`, `solana-ecosystem`)
- `/search/trending`
- `/onchain/networks/solana/trending_pools`
- `/onchain/networks/solana/tokens/{mint}`
- `/onchain/networks/solana/pools/{pool}/ohlcv/{minute|hour|day}`

## Run Locally

Needs Node.js 24+ (zero external npm packages).

```bash
cp .env.example .env        # configure COINGECKO_API_KEY
npm start                   # starts http://127.0.0.1:3102
npm test                    # local unit/HTTP checks (+ live check when COINGECKO_API_KEY is set)
```

Optional environment variables: `PORT`, `HOST`, `RATE_LIMIT_RPM`.

## Demo script

1. Open `http://127.0.0.1:3102` (`1440px` width); verify the tier pill and `"Powered by CoinGecko API"` header badge.
2. Click a deep pool and a thin pool on the left to inspect the 4-tier Jupiter Slippage Curve (`$100`, `$1k`, `$5k`, `$25k`) and depth grade (`DEEP` vs `THIN` / `ILLIQUID`).
3. Adjust budget, fee bps, slippage bps, and timeframe, click **Run Backtest**, and compare `DCA Baseline`, `Mean-Reversion Z`, and `EMA Crossover` across Sharpe, Sortino, Max DD, Win %, and Profit Factor.
4. Open the **Solana LST & RWA Desk** tab to review Solana mint metadata paired with live CoinGecko market metrics, then run `npm test` in the terminal.

## Architecture

```mermaid
flowchart LR
  UI["Terminal UI (public/)"] --> SRV["HTTP server + Rate Limiter (src/server.mjs)"]
  SRV --> SIM["Spread & Slippage Curve Engine (src/simulator.mjs)"]
  SRV --> BT["OHLCV Backtester (src/backtester.mjs)"]
  SRV --> MKT["CoinGecko + Jupiter Client (src/marketClient.mjs)"]
```

## Known Limits

- Strictly read-only simulation: no wallet connection, transaction signing, or onchain swaps.
- Historical candle replay covers the fetched CoinGecko OHLCV window (up to 168 bars).
- Single-pool CoinGecko spot price often reflects primary AMM price; Jupiter spreads incorporate route fees and price impact across DEX venues.

## AI Tooling Disclosure

Built with AI coding agents during the Dec 2026 CoinGecko Long Tail hackathon window. Check local source files and `git log` for full development log.

Licence: MIT.
