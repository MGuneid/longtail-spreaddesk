# LongTail SpreadDesk — Solana Tokenized Equities, RWA & Paper DCA Terminal

**Track:** CoinGecko Long Tail Hackathon on Solana — **Trading & Financial Markets**  
**Attribution:** [Data by CoinGecko API](https://www.coingecko.com/en/api)

LongTail SpreadDesk tracks CoinGecko tokenized stocks and Real-World Assets (RWAs) alongside live Solana DEX pools, measures real execution spreads against Jupiter `$100` USDC quotes, and backtests `$1,000` Lump Sum vs. What-If DCA strategies directly over live hourly CoinGecko OHLCV candles.

---

## Architecture

```mermaid
flowchart LR
  UI["SpreadDesk Trading Terminal (public/)"] --> SRV["HTTP API Proxy (src/server.mjs)"]
  SRV --> SIM["Spread & OHLCV DCA Engine (src/simulator.mjs)"]
  SRV --> MKT["Dual-Tier Market Client + 60s Cache (src/marketClient.mjs)"]
  MKT --> CG["CoinGecko API: /coins/markets + /onchain/networks/solana/*"]
  MKT --> JUP["Jupiter Lite Swap Quote API (USDC -> Token)"]
  SIM -->|"Spread bps + Equity Curve"| UI
```

---

## CoinGecko Endpoints Used

- `GET /coins/markets?vs_currency=usd&category=tokenized-stock`
- `GET /coins/markets?vs_currency=usd&category=real-world-assets-rwa`
- `GET /coins/markets?vs_currency=usd&category=solana-ecosystem`
- `GET /search/trending` (RWAs & trending coins)
- `GET /onchain/networks/solana/trending_pools?include=base_token,quote_token,dex`
- `GET /onchain/networks/solana/tokens/{mint}`
- `GET /onchain/networks/solana/pools/{pool_address}/ohlcv/{timeframe}`

---

## 1-Command Run & Verification

Requires **Node.js 24+** (zero external `npm install` dependencies).

```bash
cp .env.example .env
# Add COINGECKO_API_KEY in .env (demo or pro tier)
npm start
# Open http://127.0.0.1:3102
```

Run tests:

```bash
npm test
```

---

## Demo Video Script (`< 3 min`)

1. **0:00–0:20 (Hook):** Tokenized stocks and long-tail Solana tokens often trade at hidden DEX execution spreads vs. benchmark prices.
2. **0:20–1:30 (Live Spread & Simulator):** Launch `npm start`, select a live Solana pool, highlight the CoinGecko Spot vs. Jupiter `$100` USDC spread in bps, and adjust the `$1,000` DCA simulator tranches over real 48h OHLCV candles.
3. **1:30–2:20 (Tokenized Stocks & RWA Desk):** Switch to the Tokenized Stocks & RWA tab showing live CoinGecko `tokenized-stock` and `real-world-assets-rwa` categories + `"Data by CoinGecko API"` attribution.
4. **2:20–2:45 (Verification):** Show `npm test` passing both spread/DCA unit tests and live HTTP integration checks.

---

## AI Tooling Disclosure

Built with AI coding assistance using progressive git commits; spread math, DCA simulation, and live integration verified via `node --test`.  
**Data by CoinGecko API** — https://www.coingecko.com/en/api
