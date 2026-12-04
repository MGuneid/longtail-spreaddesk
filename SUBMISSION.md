# SUBMISSION: LongTail SpreadDesk

Track: **Trading & Financial Markets** (CoinGecko "Long Tail" on Solana, Superteam Earn)
Deadline: 15 Dec 2026 23:59 UTC (4:59 PM Calgary)

## Pitch (one paragraph)

Quoted prices on long-tail Solana tokens hide what a trade really costs. SpreadDesk takes CoinGecko's live onchain price for a Solana pool, asks Jupiter what $100 of USDC would actually buy, and shows the difference in basis points. It then replays the pool's real hourly candles to compare investing $1,000 at once with splitting it into DCA slices, with return and max drawdown shown side by side. A second tab lists CoinGecko tokenized stocks and real-world assets. It never trades; everything is read-only and simulated.

## Features that really work (run on 2026-12-04)

- Live trending Solana pools table; first pool is auto-selected on load.
- Execution spread in bps for a $100 USDC buy (Jupiter Lite quote vs CoinGecko spot), with the Jupiter route labels.
- $1,000 lump-sum vs DCA simulator on real OHLCV (budget, slices and timeframe are editable; "Run Simulation" re-runs), SVG equity chart.
- Tokenized Stocks & RWA tab (CoinGecko market data; not Solana-filtered).
- Tests: spread math, simulator math, one live HTTP test (runs only with a key).

## How to run

```
cp .env.example .env     # set COINGECKO_API_KEY (COINGECKO_API_TIER=pro for an Analyst key)
npm start                # http://127.0.0.1:3102
npm test
```

## Demo script (about 2 min 30 s)

Prep: `npm start`, open http://127.0.0.1:3102 at 1440 px wide, 100% zoom. Wait until the right panel shows numbers.

| Time | Screen and exact clicks | Say |
|---|---|---|
| 0:00-0:15 | Page loaded. Point at the "Data by CoinGecko API" badge. | "A token's quoted price is not what you pay. SpreadDesk measures the gap on Solana, using live CoinGecko data." |
| 0:15-0:40 | Point at the pool table on the left, then the first row's result in the banner at the top right. | "These are trending Solana pools from CoinGecko's onchain API. For this pool the CoinGecko spot price is X, but a real $100 buy through Jupiter fills at Y. That is Z basis points of hidden cost." (read the numbers on screen) |
| 0:40-1:00 | Click a bigger pool (liquidity above $1M, e.g. a ZEC or TRUMP row), then a small pool (under $50K). | "Deep pools cost a few bps. Thin pools cost hundreds. The tool makes that visible before you trade." |
| 1:00-1:50 | Point at the three result cards and the chart. Change **DCA Slices** to 12, click **Run Simulation**. | "Now the same pool's last 48 hourly candles. $1,000 at once versus split into slices. Return, max drawdown, and the difference. All paper money, real candles." |
| 1:50-2:10 | Click the **Tokenized Stocks & RWA Desk** tab. | "CoinGecko also covers tokenized stocks and real-world assets. This tab lists them live. I am not claiming spreads here; it is market data." |
| 2:10-2:30 | Switch to the terminal, run `npm test`. Then show README headings "How CoinGecko API is used" and "How Solana is used". | "Math is unit tested. Read-only: no wallet, no transactions. Data by CoinGecko API. Thanks." |

## Architecture

```
Browser (public/)
   | fetch /api/*
   v
Node http server (src/server.mjs)  -- key stays server-side
   +--> simulator.mjs   (spread bps, lump vs DCA, drawdown: pure functions)
   +--> marketClient.mjs + 60s cache --> CoinGecko /coins/markets, /search/trending, /onchain/networks/solana/*
   +--> Jupiter Lite /swap/v1/quote (USDC -> token)
```

## Known limitations (say these if asked)

- Read-only and simulated. No wallet, signing, transaction or program.
- Simulator replays only the last 48 hours of one pool; it is a what-if, not a back-test; ignores slice fees.
- The spread reference is CoinGecko's onchain pool price, so it mainly shows price impact plus fees.
- Tokenized stock and RWA lists are not filtered to Solana and have no spread calculation.
- Code was written by an AI agent in one session (disclosed in README).
