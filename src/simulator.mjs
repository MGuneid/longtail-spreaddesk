/**
 * Quantitative execution-spread & $1,000 live-OHLCV paper-trade / What-If DCA simulator.
 */

export function computeExecutionSpread({
  coinGeckoPriceUsd,
  usdNotional,
  outAmountRaw,
  tokenDecimals,
}) {
  const cgPrice = Number(coinGeckoPriceUsd || 0);
  const notional = Number(usdNotional || 0);
  const decimals = Number(tokenDecimals ?? 6);
  const outNum = Number(outAmountRaw || 0);
  const tokensOut = decimals >= 0 ? outNum / 10 ** decimals : 0;

  if (cgPrice <= 0 || notional <= 0 || tokensOut <= 0) {
    return {
      valid: false,
      coinGeckoPriceUsd: cgPrice,
      jupiterEffectivePriceUsd: null,
      tokensOut,
      spreadBps: null,
      spreadPct: null,
      direction: 'UNAVAILABLE',
    };
  }

  const jupPrice = notional / tokensOut;
  const spreadRatio = (jupPrice - cgPrice) / cgPrice;
  const spreadBps = Math.round(spreadRatio * 10_000);

  let direction = 'AT_PAR';
  if (spreadBps > 25) direction = 'DEX_PREMIUM';
  else if (spreadBps < -25) direction = 'DEX_DISCOUNT';

  return {
    valid: true,
    coinGeckoPriceUsd: cgPrice,
    jupiterEffectivePriceUsd: jupPrice,
    tokensOut,
    spreadBps,
    spreadPct: Math.round(spreadRatio * 10_000) / 100,
    direction,
  };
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

export function simulatePaperDca({ ohlcvList, budgetUsd = 1000, tranches = 8 }) {
  const raw = Array.isArray(ohlcvList) ? ohlcvList : [];
  const candles = raw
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

  if (candles.length < 2) {
    return { ok: false, error: 'At least 2 live OHLCV candles are required for simulation' };
  }

  const budget = Number(budgetUsd);
  const trancheNum = Number(tranches);
  if (!Number.isFinite(budget) || budget < 10) {
    return { ok: false, error: 'budgetUsd must be a finite number >= 10' };
  }
  if (!Number.isFinite(trancheNum) || trancheNum < 2 || trancheNum > 200) {
    return { ok: false, error: 'tranches must be a finite number between 2 and 200' };
  }
  const nTranches = Math.max(2, Math.min(candles.length, Math.round(trancheNum)));
  const sliceIndices = new Set();
  for (let i = 0; i < nTranches; i += 1) {
    const idx = Math.floor((i * (candles.length - 1)) / (nTranches - 1));
    sliceIndices.add(idx);
  }
  const actualTranches = sliceIndices.size;
  const sliceUsd = budget / actualTranches;

  const lumpTokens = budget / candles[0].close;
  let dcaTokens = 0;
  let cashRemaining = budget;
  let spentUsd = 0;
  let bestEntry = Infinity;
  let worstEntry = 0;

  const curve = [];
  const lumpSeries = [];
  const dcaSeries = [];

  candles.forEach((c, idx) => {
    if (sliceIndices.has(idx)) {
      const bought = sliceUsd / c.close;
      dcaTokens += bought;
      spentUsd += sliceUsd;
      cashRemaining = Math.max(0, budget - spentUsd);
      if (c.close < bestEntry) bestEntry = c.close;
      if (c.close > worstEntry) worstEntry = c.close;
    }

    const lumpEquity = lumpTokens * c.close;
    const dcaEquity = dcaTokens * c.close + cashRemaining;
    lumpSeries.push(lumpEquity);
    dcaSeries.push(dcaEquity);

    curve.push({
      tsSec: c.tsSec,
      iso: new Date(c.tsSec * 1000).toISOString(),
      close: c.close,
      volume: c.volume,
      boughtSlice: sliceIndices.has(idx),
      lumpEquity: Math.round(lumpEquity * 100) / 100,
      dcaEquity: Math.round(dcaEquity * 100) / 100,
    });
  });

  const endPrice = candles[candles.length - 1].close;
  const lumpFinalUsd = Math.round(lumpTokens * endPrice * 100) / 100;
  const dcaFinalUsd = Math.round(dcaTokens * endPrice * 100) / 100;
  const avgDcaEntry = dcaTokens > 0 ? budget / dcaTokens : endPrice;

  return {
    ok: true,
    candlesUsed: candles.length,
    budgetUsd: budget,
    tranchesExecuted: actualTranches,
    startUtc: curve[0].iso,
    endUtc: curve[curve.length - 1].iso,
    startPriceUsd: candles[0].close,
    endPriceUsd: endPrice,
    lumpSum: {
      finalUsd: lumpFinalUsd,
      pnlUsd: Math.round((lumpFinalUsd - budget) * 100) / 100,
      returnPct: Math.round(((lumpFinalUsd - budget) / budget) * 10_000) / 100,
      maxDrawdownPct: calcMaxDrawdownPct(lumpSeries),
    },
    dca: {
      finalUsd: dcaFinalUsd,
      pnlUsd: Math.round((dcaFinalUsd - budget) * 100) / 100,
      returnPct: Math.round(((dcaFinalUsd - budget) / budget) * 10_000) / 100,
      avgEntryUsd: avgDcaEntry,
      bestEntryUsd: bestEntry,
      worstEntryUsd: worstEntry,
      maxDrawdownPct: calcMaxDrawdownPct(dcaSeries),
    },
    dcaEdgeUsd: Math.round((dcaFinalUsd - lumpFinalUsd) * 100) / 100,
    curve,
  };
}

export function computeSlippageCurve({ coinGeckoPriceUsd, tokenDecimals = 6, quotes = [] }) {
  const cgPrice = Number(coinGeckoPriceUsd || 0);
  const tiers = (Array.isArray(quotes) ? quotes : []).map((q) => {
    const usdNotional = Number(q?.usdNotional || 0);
    if (!q?.ok || cgPrice <= 0) {
      return {
        usdNotional,
        valid: false,
        tokensOut: 0,
        effectivePriceUsd: null,
        spreadBps: null,
        priceImpactBps: null,
        incrementalSlippageBps: null,
        routeLabels: q?.routeLabels || [],
        error: q?.error || (cgPrice <= 0 ? 'Missing reference price' : 'Quote unavailable'),
      };
    }
    const sp = computeExecutionSpread({
      coinGeckoPriceUsd: cgPrice,
      usdNotional,
      outAmountRaw: q.outAmountRaw,
      tokenDecimals,
    });
    const priceImpactBps = q.priceImpactPct != null ? Math.round(Number(q.priceImpactPct) * 10_000) : null;
    return {
      usdNotional,
      valid: sp.valid,
      tokensOut: sp.tokensOut,
      effectivePriceUsd: sp.jupiterEffectivePriceUsd,
      spreadBps: sp.spreadBps,
      priceImpactBps,
      incrementalSlippageBps: 0,
      routeLabels: q.routeLabels || [],
      error: sp.valid ? null : 'Zero quote output',
    };
  });

  const validTiers = tiers.filter((t) => t.valid);
  const baseSpread = validTiers.length ? validTiers[0].spreadBps : 0;
  let maxSpreadBps = null;
  for (const t of validTiers) {
    t.incrementalSlippageBps = t.spreadBps - baseSpread;
    if (maxSpreadBps === null || t.spreadBps > maxSpreadBps) maxSpreadBps = t.spreadBps;
  }

  let liquidityGrade = 'ILLIQUID';
  if (validTiers.length >= 2) {
    const tier5k = validTiers.find((t) => t.usdNotional === 5000);
    if (!tier5k) {
      const largestValid = validTiers[validTiers.length - 1];
      const absSpread = Math.abs(largestValid.spreadBps);
      liquidityGrade = absSpread <= 1000 ? 'THIN' : 'ILLIQUID';
    } else {
      const absSpread = Math.abs(tier5k.spreadBps);
      if (absSpread <= 50) liquidityGrade = 'DEEP';
      else if (absSpread <= 250) liquidityGrade = 'MODERATE';
      else if (absSpread <= 1000) liquidityGrade = 'THIN';
      else liquidityGrade = 'ILLIQUID';
    }
  }

  return {
    valid: validTiers.length > 0,
    coinGeckoPriceUsd: cgPrice,
    tiers,
    maxSpreadBps,
    liquidityGrade,
  };
}
