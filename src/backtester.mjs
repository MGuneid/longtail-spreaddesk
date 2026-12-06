function parseCandles(ohlcvList) {
  const raw = Array.isArray(ohlcvList) ? ohlcvList : [];
  return raw
    .map((c) => ({
      tsSec: Number(c[0]),
      open: Number(c[1]),
      high: Number(c[2]),
      low: Number(c[3]),
      close: Number(c[4]),
      volume: Number(c[5] || 0),
    }))
    .filter((c) => Number.isFinite(c.tsSec) && c.close > 0)
    .sort((a, b) => a.tsSec - b.tsSec);
}

function calcMaxDrawdownPct(values) {
  let peak = 0;
  let maxDd = 0;
  for (const v of values) {
    if (v > peak) peak = v;
    if (peak > 0) {
      const dd = ((peak - v) / peak) * 100;
      if (dd > maxDd) maxDd = dd;
    }
  }
  return Math.round(maxDd * 100) / 100;
}

function calcEma(series, span) {
  const n = Math.max(2, Number(span) || 5);
  const k = 2 / (n + 1);
  const out = [];
  let prev = series[0];
  for (let i = 0; i < series.length; i += 1) {
    prev = i === 0 ? series[0] : series[i] * k + prev * (1 - k);
    out.push(prev);
  }
  return out;
}

function summarizePerformance({ strategy, budgetUsd, feeBps, slippageBps, equities, equityCurve, trades, endPrice }) {
  const finalUsd = Math.round(equities[equities.length - 1] * 100) / 100;
  const totalReturnPct = Math.round(((finalUsd - budgetUsd) / budgetUsd) * 10_000) / 100;
  const maxDrawdownPct = calcMaxDrawdownPct(equities);

  const rets = [];
  for (let i = 1; i < equities.length; i += 1) {
    const prev = equities[i - 1];
    rets.push(prev > 0 ? (equities[i] - prev) / prev : 0);
  }

  let sharpeRatio = 0;
  let sortinoRatio = 0;
  if (rets.length >= 2) {
    const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
    const variance = rets.reduce((a, b) => a + (b - mean) ** 2, 0) / rets.length;
    const std = Math.sqrt(variance);
    if (std > 1e-12) {
      sharpeRatio = Math.round(((mean / std) * Math.sqrt(rets.length)) * 100) / 100;
    }
    const downVar = rets.reduce((a, b) => a + Math.min(0, b) ** 2, 0) / rets.length;
    const downStd = Math.sqrt(downVar);
    if (downStd > 1e-12) {
      sortinoRatio = Math.round(((mean / downStd) * Math.sqrt(rets.length)) * 100) / 100;
    } else if (mean > 0) {
      sortinoRatio = Math.min(9.99, Math.max(0, sharpeRatio || 3.0));
    }
  }

  const closedSells = trades.filter((t) => t.type === 'SELL' && Number.isFinite(t.pnlUsd));
  let wins = 0;
  let grossWin = 0;
  let grossLoss = 0;
  if (closedSells.length > 0) {
    for (const s of closedSells) {
      if (s.pnlUsd > 0) {
        wins += 1;
        grossWin += s.pnlUsd;
      } else if (s.pnlUsd < 0) {
        grossLoss += Math.abs(s.pnlUsd);
      }
    }
  } else {
    const net = finalUsd - budgetUsd;
    if (net > 0) {
      wins = 1;
      grossWin = net;
    } else if (net < 0) {
      grossLoss = Math.abs(net);
    }
  }

  const denomCount = closedSells.length > 0 ? closedSells.length : 1;
  const winRatePct = Math.round((wins / denomCount) * 10_000) / 100;
  const profitFactor = grossLoss > 1e-9 ? Math.round((grossWin / grossLoss) * 100) / 100 : grossWin > 0 ? 99 : 0;

  return {
    ok: true,
    strategy,
    budgetUsd,
    feeBps,
    slippageBps,
    candlesUsed: equities.length,
    endPriceUsd: endPrice,
    finalUsd,
    pnlUsd: Math.round((finalUsd - budgetUsd) * 100) / 100,
    totalReturnPct,
    maxDrawdownPct,
    sharpeRatio,
    sortinoRatio,
    winRatePct,
    profitFactor,
    tradeCount: trades.length,
    trades,
    equityCurve,
  };
}

export function runStrategyBacktest({
  ohlcvList,
  strategy = 'dca_baseline',
  budgetUsd = 1000,
  feeBps = 10,
  slippageBps = 15,
  params = {},
}) {
  const candles = parseCandles(ohlcvList);
  if (candles.length < 2) {
    return { ok: false, error: 'At least 2 valid OHLCV candles are required for backtesting' };
  }

  const validStrategies = ['dca_baseline', 'mean_reversion_zscore', 'ema_crossover'];
  if (!validStrategies.includes(strategy)) {
    return { ok: false, error: `Unsupported strategy ${strategy}. Expected one of: ${validStrategies.join(', ')}` };
  }

  const parseFiniteNum = (val) => {
    if (val === null || typeof val === 'boolean' || (typeof val === 'string' && val.trim() === '')) return NaN;
    return Number(val);
  };

  const budget = parseFiniteNum(budgetUsd);
  if (!Number.isFinite(budget) || budget < 10) {
    return { ok: false, error: 'budgetUsd must be a finite number >= 10' };
  }
  const fee = parseFiniteNum(feeBps);
  if (!Number.isFinite(fee) || fee < 0 || fee > 2500) {
    return { ok: false, error: 'feeBps must be a finite number between 0 and 2500' };
  }
  const slip = parseFiniteNum(slippageBps);
  if (!Number.isFinite(slip) || slip < 0 || slip > 2500) {
    return { ok: false, error: 'slippageBps must be a finite number between 0 and 2500' };
  }
  const rawTranches = params?.tranches === undefined ? 8 : params.tranches;
  const tranchesNum = parseFiniteNum(rawTranches);
  if (!Number.isFinite(tranchesNum) || tranchesNum < 2 || tranchesNum > 200) {
    return { ok: false, error: 'params.tranches must be a finite number between 2 and 200' };
  }
  const costRate = Math.min(0.25, (fee + slip) / 10_000);

  let cash = budget;
  let tokens = 0;
  let entryBasisUsd = 0;
  const trades = [];
  const equities = [];
  const equityCurve = [];

  if (strategy === 'dca_baseline') {
    const nTranches = Math.max(2, Math.min(candles.length, Math.round(tranchesNum)));
    const sliceIndices = new Set();
    for (let i = 0; i < nTranches; i += 1) {
      sliceIndices.add(Math.floor((i * (candles.length - 1)) / (nTranches - 1)));
    }
    const sliceUsd = budget / sliceIndices.size;

    candles.forEach((c, idx) => {
      if (sliceIndices.has(idx) && cash >= sliceUsd - 1e-6) {
        const spend = Math.min(cash, sliceUsd);
        const costUsd = spend * costRate;
        const bought = (spend - costUsd) / c.close;
        tokens += bought;
        cash = Math.max(0, cash - spend);
        trades.push({
          type: 'BUY',
          idx,
          tsSec: c.tsSec,
          price: c.close,
          notionalUsd: Math.round(spend * 100) / 100,
          costUsd: Math.round(costUsd * 100) / 100,
        });
      }
      const eq = cash + tokens * c.close;
      equities.push(eq);
      equityCurve.push({
        tsSec: c.tsSec,
        iso: new Date(c.tsSec * 1000).toISOString(),
        close: c.close,
        equity: Math.round(eq * 100) / 100,
      });
    });
  } else if (strategy === 'mean_reversion_zscore') {
    const lookback = Math.max(3, Math.min(candles.length - 1, Math.round(Number(params.lookback ?? 10))));
    const entryZ = Number(params.entryZ ?? -1.0);
    const exitZ = Number(params.exitZ ?? 0.5);

    candles.forEach((c, idx) => {
      if (idx >= lookback) {
        const win = candles.slice(idx - lookback, idx).map((x) => x.close);
        const mean = win.reduce((a, b) => a + b, 0) / win.length;
        const std = Math.sqrt(win.reduce((a, b) => a + (b - mean) ** 2, 0) / win.length);
        const z = std > 1e-12 ? (c.close - mean) / std : 0;

        if (tokens === 0 && z <= entryZ && cash > 0) {
          const costUsd = cash * costRate;
          tokens = (cash - costUsd) / c.close;
          entryBasisUsd = cash;
          cash = 0;
          trades.push({
            type: 'BUY',
            idx,
            tsSec: c.tsSec,
            price: c.close,
            zScore: Math.round(z * 100) / 100,
            notionalUsd: Math.round(entryBasisUsd * 100) / 100,
            costUsd: Math.round(costUsd * 100) / 100,
          });
        } else if (tokens > 0 && z >= exitZ) {
          const gross = tokens * c.close;
          const costUsd = gross * costRate;
          const net = gross - costUsd;
          const pnlUsd = net - entryBasisUsd;
          cash = net;
          tokens = 0;
          trades.push({
            type: 'SELL',
            idx,
            tsSec: c.tsSec,
            price: c.close,
            zScore: Math.round(z * 100) / 100,
            notionalUsd: Math.round(gross * 100) / 100,
            costUsd: Math.round(costUsd * 100) / 100,
            pnlUsd: Math.round(pnlUsd * 100) / 100,
          });
          entryBasisUsd = 0;
        }
      }
      const eq = cash + tokens * c.close;
      equities.push(eq);
      equityCurve.push({
        tsSec: c.tsSec,
        iso: new Date(c.tsSec * 1000).toISOString(),
        close: c.close,
        equity: Math.round(eq * 100) / 100,
      });
    });
  } else {
    const fast = Math.max(2, Math.round(Number(params.fast ?? 5)));
    const slow = Math.max(fast + 1, Math.round(Number(params.slow ?? 12)));
    const closes = candles.map((c) => c.close);
    const fastEma = calcEma(closes, fast);
    const slowEma = calcEma(closes, slow);

    candles.forEach((c, idx) => {
      if (idx >= 1) {
        if (tokens === 0 && fastEma[idx] > slowEma[idx] && cash > 0) {
          const costUsd = cash * costRate;
          tokens = (cash - costUsd) / c.close;
          entryBasisUsd = cash;
          cash = 0;
          trades.push({
            type: 'BUY',
            idx,
            tsSec: c.tsSec,
            price: c.close,
            notionalUsd: Math.round(entryBasisUsd * 100) / 100,
            costUsd: Math.round(costUsd * 100) / 100,
          });
        } else if (tokens > 0 && fastEma[idx] < slowEma[idx]) {
          const gross = tokens * c.close;
          const costUsd = gross * costRate;
          const net = gross - costUsd;
          const pnlUsd = net - entryBasisUsd;
          cash = net;
          tokens = 0;
          trades.push({
            type: 'SELL',
            idx,
            tsSec: c.tsSec,
            price: c.close,
            notionalUsd: Math.round(gross * 100) / 100,
            costUsd: Math.round(costUsd * 100) / 100,
            pnlUsd: Math.round(pnlUsd * 100) / 100,
          });
          entryBasisUsd = 0;
        }
      }
      const eq = cash + tokens * c.close;
      equities.push(eq);
      equityCurve.push({
        tsSec: c.tsSec,
        iso: new Date(c.tsSec * 1000).toISOString(),
        close: c.close,
        equity: Math.round(eq * 100) / 100,
      });
    });
  }

  return summarizePerformance({
    strategy,
    budgetUsd: budget,
    feeBps: fee,
    slippageBps: slip,
    equities,
    equityCurve,
    trades,
    endPrice: candles[candles.length - 1].close,
  });
}

export function compareStrategies({
  ohlcvList,
  budgetUsd = 1000,
  feeBps = 10,
  slippageBps = 15,
  params = {},
}) {
  const keys = ['dca_baseline', 'mean_reversion_zscore', 'ema_crossover'];
  const strategies = {};
  for (const key of keys) {
    const out = runStrategyBacktest({ ohlcvList, strategy: key, budgetUsd, feeBps, slippageBps, params });
    if (!out.ok) return out;
    strategies[key] = out;
  }

  let winner = keys[0];
  for (const key of keys.slice(1)) {
    if (strategies[key].finalUsd > strategies[winner].finalUsd) {
      winner = key;
    }
  }

  return {
    ok: true,
    budgetUsd: strategies[winner].budgetUsd,
    feeBps: strategies[winner].feeBps,
    slippageBps: strategies[winner].slippageBps,
    candlesUsed: strategies[winner].candlesUsed,
    winner,
    strategies,
  };
}
