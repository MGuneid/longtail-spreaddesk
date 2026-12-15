const state = { selectedPool: null, pools: [], activeRequestId: 0 };
const el = (id) => document.getElementById(id);

async function fetchJson(url) {
  const res = await fetch(url);
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    return {
      ...(data && typeof data === 'object' ? data : {}),
      ok: false,
      error: data?.error || `HTTP ${res.status}`,
    };
  }
  return data && typeof data === 'object' ? data : { ok: false, error: 'Invalid response' };
}

function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function activateView(viewId) {
  for (const b of document.querySelectorAll('.nav-btn')) {
    b.classList.toggle('active', b.dataset.view === viewId);
  }
  for (const v of document.querySelectorAll('.view')) {
    v.classList.toggle('active', v.id === viewId);
  }
}

function fmtUsd(n) {
  const num = Number(n || 0);
  if (num >= 1_000_000) return `$${(num / 1_000_000).toFixed(2)}M`;
  if (num >= 1_000) return `$${(num / 1_000).toFixed(1)}K`;
  return `$${num.toFixed(2)}`;
}

function fmtPrice(n) {
  const num = Number(n || 0);
  if (num === 0) return '$0.00';
  if (num < 0.001) return `$${num.toExponential(2)}`;
  if (num < 1) return `$${num.toFixed(4)}`;
  return `$${num.toFixed(2)}`;
}

function renderEquitySvg(curve) {
  if (!curve || curve.length < 2) return '<p class="muted">Insufficient candles for chart.</p>';
  const w = 640;
  const h = 210;
  const pad = 22;
  const vals = curve.flatMap((c) => [c.lumpEquity, c.dcaEquity]);
  const minV = Math.min(...vals);
  const maxV = Math.max(...vals);
  const span = maxV - minV || 1;

  const toX = (i) => pad + (i * (w - 2 * pad)) / (curve.length - 1);
  const toY = (v) => h - pad - ((v - minV) / span) * (h - 2 * pad);

  const lumpPts = curve.map((c, i) => `${toX(i).toFixed(1)},${toY(c.lumpEquity).toFixed(1)}`).join(' ');
  const dcaPts = curve.map((c, i) => `${toX(i).toFixed(1)},${toY(c.dcaEquity).toFixed(1)}`).join(' ');

  return `
    <svg viewBox="0 0 ${w} ${h}" class="svg-chart" role="img" aria-label="Paper equity curve">
      <line x1="${pad}" y1="${h - pad}" x2="${w - pad}" y2="${h - pad}" stroke="#2b3a4f" />
      <polyline fill="none" stroke="#38bdf8" stroke-width="2.2" points="${lumpPts}" />
      <polyline fill="none" stroke="#4ade80" stroke-width="2.5" points="${dcaPts}" />
      <text x="${pad}" y="14" fill="#8b9bb4" font-size="11">High: $${maxV.toFixed(2)} | Low: $${minV.toFixed(2)}</text>
      <text x="${w - 190}" y="14" fill="#38bdf8" font-size="11">■ Lump Sum</text>
      <text x="${w - 95}" y="14" fill="#4ade80" font-size="11">■ DCA</text>
    </svg>
  `;
}

async function loadHealth() {
  const pill = el('tier-pill');
  try {
    const res = await fetch('/api/health');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const d = await res.json();
    pill.textContent = d.tierStatus?.tier === 'pro' ? 'CoinGecko Pro/Analyst' : 'CoinGecko Demo Tier';
  } catch {
    if (pill) pill.textContent = 'API Status Unavailable';
  }
}

function renderStrategyChart(btRes) {
  if (!btRes?.ok || !btRes.strategies) return '';
  const dcaCurve = btRes.strategies.dca_baseline?.equityCurve || [];
  const zCurve = btRes.strategies.mean_reversion_zscore?.equityCurve || [];
  const emaCurve = btRes.strategies.ema_crossover?.equityCurve || [];
  if (dcaCurve.length < 2) return '';

  const w = 640;
  const h = 210;
  const pad = 22;
  const vals = [...dcaCurve, ...zCurve, ...emaCurve].map((c) => c.equity);
  const minV = Math.min(...vals);
  const maxV = Math.max(...vals);
  const span = maxV - minV || 1;
  const toX = (i, len) => pad + (i * (w - 2 * pad)) / Math.max(1, len - 1);
  const toY = (v) => h - pad - ((v - minV) / span) * (h - 2 * pad);
  const pts = (arr) => arr.map((c, i) => `${toX(i, arr.length).toFixed(1)},${toY(c.equity).toFixed(1)}`).join(' ');

  return `
    <svg viewBox="0 0 ${w} ${h}" class="svg-chart" role="img" aria-label="Multi-strategy equity curve">
      <line x1="${pad}" y1="${h - pad}" x2="${w - pad}" y2="${h - pad}" stroke="#2b3a4f" />
      <polyline fill="none" stroke="#4ade80" stroke-width="2.2" points="${pts(dcaCurve)}" />
      <polyline fill="none" stroke="#38bdf8" stroke-width="2.2" points="${pts(zCurve)}" />
      <polyline fill="none" stroke="#facc15" stroke-width="2.2" points="${pts(emaCurve)}" />
      <text x="${pad}" y="14" fill="#8b9bb4" font-size="11">High: $${maxV.toFixed(2)} | Low: $${minV.toFixed(2)}</text>
      <text x="${w - 305}" y="14" fill="#4ade80" font-size="11">■ DCA</text>
      <text x="${w - 235}" y="14" fill="#38bdf8" font-size="11">■ Z-Score MR</text>
      <text x="${w - 125}" y="14" fill="#facc15" font-size="11">■ EMA Cross</text>
    </svg>
  `;
}

function renderSlippageCurve(curveRes) {
  const badge = el('liq-grade-badge');
  const box = el('slippage-curve-box');
  if (!curveRes?.ok || !curveRes.curve) {
    if (badge) badge.textContent = 'Unavailable';
    if (box) box.innerHTML = `<p class="muted">${esc(curveRes?.error || 'Curve unavailable')}</p>`;
    return;
  }
  const c = curveRes.curve;
  if (badge) badge.textContent = `Grade: ${c.liquidityGrade}`;
  box.innerHTML = `
    <table>
      <thead>
        <tr><th>Size</th><th>Eff. Price</th><th>Spread (bps)</th><th>Impact</th><th>Delta vs $100</th><th>Routes</th></tr>
      </thead>
      <tbody>
        ${(c.tiers || [])
          .map((t) => {
            if (!t.valid) {
              return `<tr><td>$${t.usdNotional.toLocaleString()}</td><td colspan="5" class="muted">${esc(t.error || 'Unavailable')}</td></tr>`;
            }
            const cls = Math.abs(t.spreadBps) > 250 ? 'neg' : Math.abs(t.spreadBps) <= 50 ? 'pos' : '';
            return `<tr>
              <td><strong>$${t.usdNotional.toLocaleString()}</strong></td>
              <td>${fmtPrice(t.effectivePriceUsd)}</td>
              <td class="${cls}">${t.spreadBps} bps</td>
              <td>${t.priceImpactBps ?? '—'} bps</td>
              <td>${t.incrementalSlippageBps >= 0 ? '+' : ''}${t.incrementalSlippageBps} bps</td>
              <td class="muted">${esc((t.routeLabels || []).slice(0, 2).join(' → ') || 'Direct')}</td>
            </tr>`;
          })
          .join('')}
      </tbody>
    </table>
  `;
}

function renderBacktestTable(btRes) {
  const box = el('backtest-table-box');
  if (!box) return;
  if (!btRes?.ok || !btRes.strategies) {
    box.innerHTML = `<p class="neg">${esc(btRes?.error || 'Backtest failed')}</p>`;
    return;
  }
  const labels = {
    dca_baseline: 'DCA Baseline',
    mean_reversion_zscore: 'Mean-Reversion Z',
    ema_crossover: 'EMA Crossover',
  };
  const rows = Object.entries(btRes.strategies).map(([key, s]) => {
    const winTag = key === btRes.winner ? ' <span class="badge-win">TOP</span>' : '';
    const retCls = s.totalReturnPct >= 0 ? 'pos' : 'neg';
    return `<tr>
      <td><strong>${labels[key] || esc(key)}</strong>${winTag}</td>
      <td class="${retCls}">$${s.finalUsd.toFixed(2)} (${s.totalReturnPct >= 0 ? '+' : ''}${s.totalReturnPct}%)</td>
      <td>${s.maxDrawdownPct}%</td>
      <td>${s.sharpeRatio} / ${s.sortinoRatio}</td>
      <td>${s.winRatePct}%</td>
      <td>${s.profitFactor}</td>
      <td>${s.tradeCount}</td>
    </tr>`;
  });
  box.innerHTML = `
    <table>
      <thead>
        <tr><th>Strategy (${btRes.feeBps}+${btRes.slippageBps} bps cost)</th><th>Final (Return)</th><th>Max DD</th><th>Sharpe / Sortino</th><th>Win %</th><th>PF</th><th>Trades</th></tr>
      </thead>
      <tbody>${rows.join('')}</tbody>
    </table>
  `;
}

async function runSpreadAndSim(pool) {
  const reqId = ++state.activeRequestId;
  state.selectedPool = pool;
  el('spread-banner').innerHTML = `Checking live Jupiter quotes &amp; strategy backtest for <strong>${esc(pool.name)}</strong>...`;

  const budget = el('sim-budget').value;
  const tranches = el('sim-tranches').value;
  const feeBps = el('sim-fee-bps')?.value || '10';
  const slipBps = el('sim-slip-bps')?.value || '15';
  const timeframe = el('sim-timeframe').value;

  try {
    const [spreadRes, simRes, curveRes, btRes] = await Promise.all([
      fetchJson(`/api/spread/quote?mint=${encodeURIComponent(pool.baseMint)}&cgPrice=${pool.priceUsd}&usd=100`),
      fetchJson(`/api/simulate/dca?pool=${encodeURIComponent(pool.poolAddress)}&budget=${encodeURIComponent(budget)}&tranches=${encodeURIComponent(tranches)}&timeframe=${encodeURIComponent(timeframe)}&limit=48`),
      fetchJson(`/api/spread/curve?mint=${encodeURIComponent(pool.baseMint)}&cgPrice=${pool.priceUsd}`),
      fetchJson(`/api/backtest/strategy?pool=${encodeURIComponent(pool.poolAddress)}&strategy=all&budget=${encodeURIComponent(budget)}&feeBps=${encodeURIComponent(feeBps)}&slippageBps=${encodeURIComponent(slipBps)}&tranches=${encodeURIComponent(tranches)}&timeframe=${encodeURIComponent(timeframe)}&limit=48`),
    ]);
    if (reqId !== state.activeRequestId) return;

    if (spreadRes.ok && spreadRes.spread?.valid) {
      const s = spreadRes.spread;
      el('spread-banner').innerHTML = `
        <div><strong>${esc(pool.name)}</strong> (${esc(pool.dex)})</div>
        <div>CoinGecko Spot: <strong>${fmtPrice(s.coinGeckoPriceUsd)}</strong> | Jupiter $100 Eff. Price: <strong>${fmtPrice(s.jupiterEffectivePriceUsd)}</strong> | Spread: <strong>${s.spreadBps} bps (${s.direction})</strong></div>
        <div class="muted">Jupiter route: ${esc((spreadRes.jupiter?.routeLabels || []).join(' → ') || 'Direct')}</div>
      `;
    } else {
      el('spread-banner').innerHTML = `
        <div><strong>${esc(pool.name)}</strong> — CoinGecko Spot: <strong>${fmtPrice(pool.priceUsd)}</strong></div>
        <div class="muted">Jupiter $100 quote: ${esc(spreadRes.jupiter?.error || spreadRes.error || 'Unavailable for this token pair')}</div>
      `;
    }

    renderSlippageCurve(curveRes);
    renderBacktestTable(btRes);

    if (simRes.ok) {
      const l = simRes.lumpSum;
      const d = simRes.dca;
      el('sim-kpis').innerHTML = `
        <div class="kpi"><span class="muted">Lump Sum ($${simRes.budgetUsd})</span><strong class="${l.pnlUsd >= 0 ? 'pos' : 'neg'}">$${l.finalUsd} (${l.returnPct}%)</strong><span class="muted">Max DD: ${l.maxDrawdownPct}%</span></div>
        <div class="kpi"><span class="muted">What-If DCA (${simRes.tranchesExecuted} slices)</span><strong class="${d.pnlUsd >= 0 ? 'pos' : 'neg'}">$${d.finalUsd} (${d.returnPct}%)</strong><span class="muted">Max DD: ${d.maxDrawdownPct}%</span></div>
        <div class="kpi"><span class="muted">DCA vs Lump Edge</span><strong class="${simRes.dcaEdgeUsd >= 0 ? 'pos' : 'neg'}">${simRes.dcaEdgeUsd >= 0 ? '+' : ''}$${simRes.dcaEdgeUsd}</strong><span class="muted">${simRes.candlesUsed} live candles</span></div>
      `;
      el('equity-chart').innerHTML = btRes?.ok ? renderStrategyChart(btRes) : renderEquitySvg(simRes.curve);
    } else {
      el('sim-kpis').innerHTML = `<p class="neg">${esc(simRes.error || 'Simulation failed')}</p>`;
      el('equity-chart').innerHTML = '<p class="muted">Equity curve unavailable for this pool.</p>';
    }
  } catch (err) {
    if (reqId !== state.activeRequestId) return;
    const errMsg = err?.message || 'Request failed';
    el('spread-banner').innerHTML = `<span class="neg">Failed to load pool analysis: ${esc(errMsg)}</span>`;
    renderSlippageCurve({ ok: false, error: errMsg });
    renderBacktestTable({ ok: false, error: errMsg });
    el('sim-kpis').innerHTML = `<p class="neg">${esc(errMsg)}</p>`;
    el('equity-chart').innerHTML = '<p class="muted">Equity curve unavailable.</p>';
  }
}

async function loadSolanaPools() {
  const tbody = el('sol-pools-body');
  try {
    const data = await fetchJson('/api/markets/solana-pools');
    if (!data.ok || !data.pools?.length) {
      tbody.innerHTML = `<tr><td colspan="5" class="neg">${esc(data.error || 'Failed to load pools')}</td></tr>`;
      return;
    }
    state.pools = data.pools;
    tbody.innerHTML = state.pools
      .map(
        (p) => `
        <tr class="clickable" data-pool="${esc(p.poolAddress)}">
          <td><strong>${esc(p.name)}</strong><div class="muted">${esc(p.dex)}</div></td>
          <td>${fmtPrice(p.priceUsd)}</td>
          <td>${fmtUsd(p.reserveUsd)}</td>
          <td>${fmtUsd(p.volume24hUsd)}</td>
          <td class="${p.priceChange24hPct >= 0 ? 'pos' : 'neg'}">${p.priceChange24hPct >= 0 ? '+' : ''}${p.priceChange24hPct.toFixed(1)}%</td>
        </tr>`,
      )
      .join('');

    for (const tr of tbody.querySelectorAll('.clickable')) {
      tr.addEventListener('click', () => {
        const found = state.pools.find((x) => x.poolAddress === tr.dataset.pool);
        if (found) runSpreadAndSim(found);
      });
    }
    if (state.pools[0]) runSpreadAndSim(state.pools[0]);
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="5" class="neg">${esc(err?.message || 'Failed to load pools')}</td></tr>`;
  }
}

function renderMarketTable(tbodyId, rows) {
  const tbody = el(tbodyId);
  if (!rows || !rows.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="muted">No items returned.</td></tr>';
    return;
  }
  tbody.innerHTML = rows
    .map((m) => {
      const chg = Number(m.price_change_percentage_24h || 0);
      return `
        <tr>
          <td><strong>${esc(m.symbol?.toUpperCase())}</strong> <span class="muted">${esc(m.name)}</span></td>
          <td>${fmtPrice(m.current_price)}</td>
          <td class="${chg >= 0 ? 'pos' : 'neg'}">${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%</td>
          <td>${fmtUsd(m.market_cap)}</td>
          <td>${fmtUsd(m.total_volume)}</td>
        </tr>
      `;
    })
    .join('');
}

async function loadRwaMarkets() {
  const solTbody = el('solana-rwa-body');
  const stocksTbody = el('stocks-body');
  const rwaTbody = el('rwa-body');
  try {
    const [rwaRes, solRwaRes] = await Promise.all([
      fetchJson('/api/markets/rwa').catch(() => ({ ok: false, error: 'Failed to load RWA markets.' })),
      fetchJson('/api/markets/solana-rwa').catch(() => ({ ok: false, error: 'Failed to load Solana LST & RWA basket.' })),
    ]);

    if (rwaRes.ok) {
      renderMarketTable('stocks-body', rwaRes.tokenizedStocks);
      renderMarketTable('rwa-body', rwaRes.rwaMarkets);
    } else {
      const rwaErr = esc(rwaRes.error || 'Failed to load RWA markets.');
      if (stocksTbody) stocksTbody.innerHTML = `<tr><td colspan="5" class="neg">${rwaErr}</td></tr>`;
      if (rwaTbody) rwaTbody.innerHTML = `<tr><td colspan="5" class="neg">${rwaErr}</td></tr>`;
    }

    if (solTbody) {
      if (!solRwaRes.ok || !Array.isArray(solRwaRes.assets)) {
        solTbody.innerHTML = `<tr><td colspan="7" class="neg">${esc(solRwaRes.error || 'Failed to load Solana LST & RWA basket.')}</td></tr>`;
        return;
      }
      if (!solRwaRes.assets.length) {
        solTbody.innerHTML = '<tr><td colspan="7" class="muted">No Solana LST or RWA assets returned.</td></tr>';
        return;
      }

      const base58Re = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
      solTbody.innerHTML = solRwaRes.assets
        .map((a) => {
          const chg = Number(a.price_change_percentage_24h || 0);
          const validMint = typeof a.mint === 'string' && base58Re.test(a.mint);
          const mintLabel = validMint
            ? `<code>${esc(a.mint.slice(0, 6))}...${esc(a.mint.slice(-4))}</code>`
            : '<span class="muted">Cross-chain ID</span>';
          const rowAttr = validMint ? `class="clickable" data-mint="${esc(a.mint)}"` : '';
          return `
            <tr ${rowAttr}>
              <td><strong>${esc(a.symbol)}</strong> <span class="muted">${esc(a.name)}</span></td>
              <td><span class="pill">${esc(a.category)}</span></td>
              <td>${mintLabel}</td>
              <td>${a.current_price != null ? fmtPrice(a.current_price) : '—'}</td>
              <td class="${chg >= 0 ? 'pos' : 'neg'}">${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%</td>
              <td>${a.market_cap != null ? fmtUsd(a.market_cap) : '—'}</td>
              <td>${a.total_volume != null ? fmtUsd(a.total_volume) : '—'}</td>
            </tr>
          `;
        })
        .join('');

      for (const tr of solTbody.querySelectorAll('tr.clickable[data-mint]')) {
        tr.addEventListener('click', async () => {
          const asset = solRwaRes.assets.find((x) => x.mint === tr.dataset.mint);
          if (!asset) return;
          const reqId = ++state.activeRequestId;
          state.selectedPool = null;
          el('sim-kpis').innerHTML = '';
          const notice = '<p class="muted">Select a Solana DEX pool on the left to run historical OHLCV DCA and strategy backtests for that pool.</p>';
          el('equity-chart').innerHTML = notice;
          el('backtest-table-box').innerHTML = notice;
          activateView('view-spread');
          el('spread-banner').innerHTML = `Querying multi-size Jupiter slippage curve for <strong>${esc(asset.symbol)}</strong> (${esc(asset.name)})...`;
          const qs = new URLSearchParams({
            mint: asset.mint,
            cgPrice: String(Number.isFinite(Number(asset.current_price)) && Number(asset.current_price) > 0 ? Number(asset.current_price) : 0),
            decimals: String(asset.decimals ?? 6),
          });
          try {
            const curveRes = await fetchJson(`/api/spread/curve?${qs.toString()}`);
            if (reqId !== state.activeRequestId) return;
            renderSlippageCurve(curveRes);
            if (curveRes?.ok && curveRes.curve) {
              const tier100 = (curveRes.curve.tiers || []).find((t) => t.valid);
              el('spread-banner').innerHTML = `
                <div><strong>${esc(asset.symbol)} — ${esc(asset.name)}</strong> (${esc(asset.category)})</div>
                <div>CoinGecko Spot: <strong>${fmtPrice(curveRes.curve.coinGeckoPriceUsd)}</strong> | ${
                  tier100
                    ? `$${tier100.usdNotional} Eff. Price: <strong>${fmtPrice(tier100.effectivePriceUsd)}</strong> | Spread: <strong>${tier100.spreadBps} bps</strong>`
                    : 'Jupiter quote unavailable'
                } | Grade: <strong>${esc(curveRes.curve.liquidityGrade)}</strong></div>
                <div class="muted">Route: ${esc((tier100?.routeLabels || []).join(' → ') || 'Direct')}</div>
              `;
            } else {
              el('spread-banner').innerHTML = `
                <div><strong>${esc(asset.symbol)} — ${esc(asset.name)}</strong></div>
                <div class="neg">${esc(curveRes?.error || 'Slippage curve unavailable')}</div>
              `;
            }
          } catch (err) {
            if (reqId !== state.activeRequestId) return;
            const errMsg = err?.message || 'Failed to query slippage curve';
            renderSlippageCurve({ ok: false, error: errMsg });
            el('spread-banner').innerHTML = `
              <div><strong>${esc(asset.symbol)} — ${esc(asset.name)}</strong></div>
              <div class="neg">${esc(errMsg)}</div>
            `;
          }
        });
      }
    }
  } catch (err) {
    const errMsg = esc(err?.message || 'Failed to load market data.');
    if (stocksTbody) stocksTbody.innerHTML = `<tr><td colspan="5" class="neg">${errMsg}</td></tr>`;
    if (rwaTbody) rwaTbody.innerHTML = `<tr><td colspan="5" class="neg">${errMsg}</td></tr>`;
    if (solTbody) solTbody.innerHTML = `<tr><td colspan="7" class="neg">${errMsg}</td></tr>`;
  }
}

for (const btn of document.querySelectorAll('.nav-btn')) {
  btn.addEventListener('click', () => activateView(btn.dataset.view));
}

el('sim-form').addEventListener('submit', (e) => {
  e.preventDefault();
  if (state.selectedPool) runSpreadAndSim(state.selectedPool);
});

loadHealth();
loadSolanaPools();
loadRwaMarkets();
