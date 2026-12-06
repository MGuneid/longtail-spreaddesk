# SUBMISSION: LongTail SpreadDesk v2

Track: **Trading & Financial Markets** (CoinGecko "Long Tail" on Solana, Superteam Earn)
Deadline: 15 Dec 2026 23:59 UTC (4:59 PM Calgary)

## Summary

Quoted token prices on Solana hide non-linear slippage across trade sizes and realistic strategy execution costs. LongTail SpreadDesk v2 queries CoinGecko Solana onchain pool/OHLCV telemetry alongside four-tier Jupiter USDC quotes (`$100`, `$1,000`, `$5,000`, `$25,000`), grading pool liquidity depth (`DEEP` / `MODERATE` / `THIN` / `ILLIQUID`) and benchmarking DCA, Z-Score Mean Reversion, and EMA Crossover strategies with explicit fee and slippage bps drag. A dedicated Solana LST & RWA Desk pairs Solana mint metadata (`JitoSOL`, `mSOL`, `bSOL`, `jupSOL`, `INF`, `USDY`, `PYUSD`) with live CoinGecko market data.

## Implemented Capabilities

- Multi-size Jupiter Slippage Curve (`$100`, `$1k`, `$5k`, `$25k`) with incremental slippage bps vs `$100` and liquidity grade (`src/simulator.mjs`, `GET /api/spread/curve`).
- Three-strategy quantitative OHLCV backtester (`dca_baseline`, `mean_reversion_zscore`, `ema_crossover`) reporting Sharpe, Sortino, Max Drawdown, Win Rate, and Profit Factor (`src/backtester.mjs`, `GET /api/backtest/strategy`).
- Solana-native LST & RWA Basket endpoint (`GET /api/markets/solana-rwa`) alongside tokenized stocks and RWA categories (`Powered by CoinGecko API`).
- Per-IP sliding-window rate limiter (`RATE_LIMIT_RPM`, HTTP 429 + `Retry-After`).

## Run Commands

```bash
cp .env.example .env
npm start
npm test
```

## Demo Outline (2m 45s)

1. Verify tier status and `"Powered by CoinGecko API"` badge at `http://127.0.0.1:3102`.
2. Click a liquid pool vs a thin pool and compare the 4-tier Jupiter Slippage Curve (`$100` to `$25k`) and depth grade.
3. Adjust budget, fee bps, and slippage bps, click **Run Backtest**, and compare DCA vs Mean-Reversion Z-Score vs EMA Crossover KPIs and multi-line SVG chart.
4. Switch to **Solana LST & RWA Desk** to inspect Solana mints + CoinGecko markets, then run `npm test`.

## Known Boundaries

- Read-only paper terminal: no wallet integration, keys, or onchain transactions.
- Backtest window uses live CoinGecko OHLCV bars (up to 168 bars per query).
- Zero external npm dependencies (Node.js 24+ native runtime).
