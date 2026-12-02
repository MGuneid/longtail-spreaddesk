const state = { selectedPool: null, pools: [] };
const el = (id) => document.getElementById(id);

function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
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
  const res = await fetch('/api/health');
  const d = await res.json();
  const pill = el('tier-pill');
  pill.textContent = d.tierStatus?.tier === 'pro' ? 'CoinGecko Pro/Analyst' : 'CoinGecko Demo Tier';
}

async function runSpreadAndSim(pool) {
  state.selectedPool = pool;
  el('spread-banner').innerHTML = `Checking live Jupiter $100 USDC quote vs CoinGecko spot for <strong>${esc(pool.name)}</strong>...`;

  const [spreadRes, simRes] = await Promise.all([
    fetch(`/api/spread/quote?mint=${encodeURIComponent(pool.baseMint)}&cgPrice=${pool.priceUsd}&usd=100`).then((r) => r.json()),
    fetch(
      `/api/simulate/dca?pool=${encodeURIComponent(pool.poolAddress)}&budget=${encodeURIComponent(el('sim-budget').value)}&tranches=${encodeURIComponent(el('sim-tranches').value)}&timeframe=${encodeURIComponent(el('sim-timeframe').value)}&limit=48`,
    ).then((r) => r.json()),
  ]);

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
      <div class="muted">Jupiter $100 quote: ${esc(spreadRes.jupiter?.error || 'Unavailable for this token pair')}</div>
    `;
  }

  if (simRes.ok) {
    const l = simRes.lumpSum;
    const d = simRes.dca;
    el('sim-kpis').innerHTML = `
      <div class="kpi"><span class="muted">Lump Sum ($${simRes.budgetUsd})</span><strong class="${l.pnlUsd >= 0 ? 'pos' : 'neg'}">$${l.finalUsd} (${l.returnPct}%)</strong><span class="muted">Max DD: ${l.maxDrawdownPct}%</span></div>
      <div class="kpi"><span class="muted">What-If DCA (${simRes.tranchesExecuted} slices)</span><strong class="${d.pnlUsd >= 0 ? 'pos' : 'neg'}">$${d.finalUsd} (${d.returnPct}%)</strong><span class="muted">Max DD: ${d.maxDrawdownPct}%</span></div>
      <div class="kpi"><span class="muted">DCA vs Lump Edge</span><strong class="${simRes.dcaEdgeUsd >= 0 ? 'pos' : 'neg'}">${simRes.dcaEdgeUsd >= 0 ? '+' : ''}$${simRes.dcaEdgeUsd}</strong><span class="muted">${simRes.candlesUsed} live candles</span></div>
    `;
    el('equity-chart').innerHTML = renderEquitySvg(simRes.curve);
  } else {
    el('sim-kpis').innerHTML = `<p class="neg">${esc(simRes.error || 'Simulation failed')}</p>`;
  }
}

async function loadSolanaPools() {
  const res = await fetch('/api/markets/solana-pools');
  const data = await res.json();
  const tbody = el('sol-pools-body');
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
  const res = await fetch('/api/markets/rwa');
  const data = await res.json();
  if (!data.ok) return;
  renderMarketTable('stocks-body', data.tokenizedStocks);
  renderMarketTable('rwa-body', data.rwaMarkets);
}

for (const btn of document.querySelectorAll('.nav-btn')) {
  btn.addEventListener('click', () => {
    for (const b of document.querySelectorAll('.nav-btn')) b.classList.remove('active');
    for (const v of document.querySelectorAll('.view')) v.classList.remove('active');
    btn.classList.add('active');
    el(btn.dataset.view).classList.add('active');
  });
}

el('sim-form').addEventListener('submit', (e) => {
  e.preventDefault();
  if (state.selectedPool) runSpreadAndSim(state.selectedPool);
});

loadHealth();
loadSolanaPools();
loadRwaMarkets();
