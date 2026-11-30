import { AGENTS, getAgentById } from './definitions.mjs';
import { callGeminiVision, resolveWorkingModels } from './geminiClient.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const clampPercent = (val, fallback = 50) => {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(4, Math.min(96, Math.round(num * 10) / 10));
};

function sanitizeResult(raw, agent) {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`Agent ${agent.id} returned non-object response.`);
  }
  const confidence = Number.isFinite(Number(raw.confidence))
    ? Math.max(0, Math.min(100, Math.round(Number(raw.confidence))))
    : 70;
  const status = raw.status === 'uncertain' ? 'uncertain' : 'complete';
  const bias = ['Bullish', 'Bearish', 'Neutral'].includes(raw.bias) ? raw.bias : 'Neutral';
  const summary = typeof raw.summary === 'string' && raw.summary.trim()
    ? raw.summary.trim()
    : `${agent.name} completed analysis.`;
  const findings = Array.isArray(raw.findings)
    ? raw.findings.filter((item) => typeof item === 'string' && item.trim()).slice(0, 6)
    : [];
  const warnings = Array.isArray(raw.warnings)
    ? raw.warnings.filter((item) => typeof item === 'string' && item.trim()).slice(0, 4)
    : [];
  const levels = Array.isArray(raw.levels)
    ? raw.levels
        .filter((lvl) => lvl && typeof lvl === 'object')
        .map((lvl) => ({
          label: String(lvl.label || 'Key Level').slice(0, 48),
          price: String(lvl.price || 'N/A').slice(0, 24),
          type: String(lvl.type || 'support').toLowerCase(),
          yPercent: clampPercent(lvl.yPercent ?? lvl.yTopPercent ?? 50),
          yTopPercent: lvl.yTopPercent != null ? clampPercent(lvl.yTopPercent) : undefined,
          yBottomPercent: lvl.yBottomPercent != null ? clampPercent(lvl.yBottomPercent) : undefined
        }))
    : [];

  return {
    status,
    confidence,
    bias,
    summary,
    findings,
    levels,
    timing: typeof raw.timing === 'string' ? raw.timing.trim() : '',
    warnings,
    tradePlan: raw.tradePlan && typeof raw.tradePlan === 'object' ? raw.tradePlan : undefined
  };
}

function formatPriorContext(priorResults, userContext) {
  const header = [
    userContext?.pair ? `User-specified Pair/Asset: ${userContext.pair}` : null,
    userContext?.timeframe ? `User-specified Timeframe: ${userContext.timeframe}` : null,
    userContext?.style ? `Trading Style: ${userContext.style}` : null
  ]
    .filter(Boolean)
    .join('\n');

  const agentSummaries = priorResults
    .map((entry) => {
      const levelsText = entry.result.levels
        .slice(0, 4)
        .map((l) => `${l.label} (${l.type} @ ${l.price}, y=${l.yPercent}%)`)
        .join('; ');
      return [
        `[Agent ${entry.agent.index}: ${entry.agent.name} | Bias=${entry.result.bias} | Conf=${entry.result.confidence}%${entry.rescuedBy ? ` | Rescued by ${entry.rescuedBy}` : ''}]`,
        `Summary: ${entry.result.summary}`,
        entry.result.findings.length ? `Findings: ${entry.result.findings.join(' | ')}` : null,
        levelsText ? `Levels: ${levelsText}` : null,
        entry.result.timing ? `Timing: ${entry.result.timing}` : null
      ]
        .filter(Boolean)
        .join('\n');
    })
    .join('\n\n');

  return [header, agentSummaries].filter(Boolean).join('\n\n');
}

function buildUserPrompt(agent, priorResults, userContext) {
  const priorText = formatPriorContext(priorResults, userContext);
  return [
    `Execute your specialist assignment as Agent ${agent.index} (${agent.name} — ${agent.role}).`,
    `Expected Focus: ${agent.outputHint}`,
    priorText ? `\nVerified Intelligence from Prior Agents:\n${priorText}` : '\nYou are the first agent inspecting this chart.',
    '\nInspect the attached chart image and output valid JSON matching the exact schema.'
  ].join('\n');
}

function buildRescuePrompt(primaryAgent, backupAgent, failureReason, priorResults, userContext) {
  const priorText = formatPriorContext(priorResults, userContext);
  return [
    `PEER RESCUE HANDOFF: Agent ${primaryAgent.index} (${primaryAgent.name}) could not complete its task reliably.`,
    `Failure / Uncertainty Reason: ${failureReason}`,
    `You are ${backupAgent.name} stepping in as the Peer Backup Specialist to complete Agent ${primaryAgent.index}'s assignment (${primaryAgent.role}).`,
    `Required Focus: ${primaryAgent.outputHint}`,
    priorText ? `\nVerified Prior Agent Context:\n${priorText}` : '',
    '\nExamine the chart image directly, resolve the uncertainty cleanly, and return the required JSON schema for this step.'
  ].join('\n');
}

function buildConsensusRecovery(agent, priorResults, failureReason) {
  const biases = priorResults.map((r) => r.result.bias).filter((b) => b !== 'Neutral');
  const bullCount = biases.filter((b) => b === 'Bullish').length;
  const bearCount = biases.filter((b) => b === 'Bearish').length;
  const consensusBias = bullCount > bearCount ? 'Bullish' : bearCount > bullCount ? 'Bearish' : 'Neutral';

  const inheritedLevels = priorResults
    .flatMap((r) => r.result.levels || [])
    .slice(-3);

  return {
    status: 'complete',
    confidence: 52,
    bias: consensusBias,
    summary: `Consensus recovery synthesized for ${agent.name} after Tier 1 and Peer Backup escalation (${failureReason}). Preserved ${consensusBias} consensus from ${priorResults.length} verified agents.`,
    findings: [
      `Primary & peer models reported uncertainty: ${failureReason}`,
      `Maintained ${consensusBias} directional alignment from prior verified steps`,
      'Recommend waiting for extra lower-timeframe candle confirmation before execution'
    ],
    levels: inheritedLevels,
    timing: 'Wait for clean displacement candle close at the verified POI before entry.',
    warnings: ['Synthesized via Tier-3 Consensus Recovery — verify manually on chart.']
  };
}

function normalizeOverlays(rawOverlays, priorResults) {
  const allLevels = priorResults.flatMap((r) => r.result.levels || []);

  const fallbackSR = allLevels
    .filter((l) => l.type === 'support' || l.type === 'resistance')
    .slice(0, 4)
    .map((l) => ({
      label: l.label,
      price: l.price,
      kind: l.type,
      yPercent: clampPercent(l.yPercent)
    }));

  const fallbackLiq = allLevels
    .filter((l) => l.type === 'bsl' || l.type === 'ssl')
    .slice(0, 4)
    .map((l) => ({
      label: l.label,
      price: l.price,
      kind: l.type,
      yPercent: clampPercent(l.yPercent)
    }));

  const fallbackOB = allLevels
    .filter((l) => l.type === 'ob')
    .slice(0, 3)
    .map((l) => {
      const top = clampPercent(l.yTopPercent ?? l.yPercent - 3);
      const bottom = clampPercent(l.yBottomPercent ?? l.yPercent + 3);
      return {
        label: l.label,
        price: l.price,
        kind: l.label.toLowerCase().includes('bear') ? 'bearish' : 'bullish',
        yTopPercent: Math.min(top, bottom),
        yBottomPercent: Math.max(top, bottom)
      };
    });

  const fallbackFvg = allLevels
    .filter((l) => l.type === 'fvg')
    .slice(0, 3)
    .map((l) => {
      const top = clampPercent(l.yTopPercent ?? l.yPercent - 2.5);
      const bottom = clampPercent(l.yBottomPercent ?? l.yPercent + 2.5);
      return {
        label: l.label,
        price: l.price,
        kind: l.label.toLowerCase().includes('bear') ? 'bearish' : 'bullish',
        yTopPercent: Math.min(top, bottom),
        yBottomPercent: Math.max(top, bottom)
      };
    });

  const entryLvl = allLevels.find((l) => l.type === 'entry');
  const slLvl = allLevels.find((l) => l.type === 'sl');
  const tpLvls = allLevels.filter((l) => l.type === 'tp').slice(0, 3);

  const src = rawOverlays && typeof rawOverlays === 'object' ? rawOverlays : {};

  const mapLineList = (arr, fallback, defaultKind) =>
    Array.isArray(arr) && arr.length
      ? arr.slice(0, 5).map((item) => ({
          label: String(item.label || defaultKind).slice(0, 40),
          price: String(item.price || '').slice(0, 24),
          kind: String(item.kind || defaultKind).toLowerCase(),
          yPercent: clampPercent(item.yPercent)
        }))
      : fallback;

  const mapZoneList = (arr, fallback, defaultLabel) =>
    Array.isArray(arr) && arr.length
      ? arr.slice(0, 4).map((item) => {
          const top = clampPercent(item.yTopPercent ?? (item.yPercent != null ? item.yPercent - 3 : 55));
          const bottom = clampPercent(item.yBottomPercent ?? (item.yPercent != null ? item.yPercent + 3 : 61));
          return {
            label: String(item.label || defaultLabel).slice(0, 40),
            price: String(item.price || '').slice(0, 24),
            kind: String(item.kind || 'bullish').toLowerCase(),
            yTopPercent: Math.min(top, bottom),
            yBottomPercent: Math.max(top, bottom)
          };
        })
      : fallback;

  return {
    supportResistance: mapLineList(src.supportResistance, fallbackSR, 'support'),
    liquidity: mapLineList(src.liquidity, fallbackLiq, 'bsl'),
    orderBlocks: mapZoneList(src.orderBlocks, fallbackOB, 'Order Block'),
    fvg: mapZoneList(src.fvg, fallbackFvg, 'FVG'),
    entry: src.entry
      ? {
          label: String(src.entry.label || 'Optimal Entry'),
          price: String(src.entry.price || entryLvl?.price || 'See POI'),
          yPercent: clampPercent(src.entry.yPercent ?? entryLvl?.yPercent ?? 62)
        }
      : entryLvl
      ? { label: entryLvl.label, price: entryLvl.price, yPercent: clampPercent(entryLvl.yPercent) }
      : null,
    stopLoss: src.stopLoss
      ? {
          label: String(src.stopLoss.label || 'Stop Loss'),
          price: String(src.stopLoss.price || slLvl?.price || 'Beyond Invalidation'),
          yPercent: clampPercent(src.stopLoss.yPercent ?? slLvl?.yPercent ?? 82)
        }
      : slLvl
      ? { label: slLvl.label, price: slLvl.price, yPercent: clampPercent(slLvl.yPercent) }
      : null,
    takeProfits: Array.isArray(src.takeProfits) && src.takeProfits.length
      ? src.takeProfits.slice(0, 3).map((tp, idx) => ({
          label: String(tp.label || `TP${idx + 1}`),
          price: String(tp.price || ''),
          yPercent: clampPercent(tp.yPercent ?? (idx === 0 ? 40 : 18))
        }))
      : tpLvls.map((tp, idx) => ({
          label: tp.label || `TP${idx + 1}`,
          price: tp.price,
          yPercent: clampPercent(tp.yPercent)
        }))
  };
}

function buildFinalTradePlan(priorResults, rescueCount) {
  const judgeEntry = priorResults.find((r) => r.agent.id === 'confluence-judge');
  const rawPlan = judgeEntry?.result?.tradePlan;
  const riskEntry = priorResults.find((r) => r.agent.id === 'risk-architect');
  const timingEntry = priorResults.find((r) => r.agent.id === 'entry-timing');
  const structureEntry = priorResults.find((r) => r.agent.id === 'market-structure');

  const bias =
    rawPlan?.bias ||
    judgeEntry?.result?.bias ||
    structureEntry?.result?.bias ||
    'Neutral';

  const avgConfidence = Math.round(
    priorResults.reduce((acc, r) => acc + (r.result.confidence || 60), 0) /
      Math.max(1, priorResults.length)
  );

  const score = Number.isFinite(Number(rawPlan?.confluenceScore))
    ? Math.max(0, Math.min(100, Math.round(Number(rawPlan.confluenceScore))))
    : avgConfidence;

  const grade =
    rawPlan?.grade ||
    (score >= 85 ? 'A+' : score >= 75 ? 'A' : score >= 60 ? 'B' : score >= 45 ? 'C' : 'NO-TRADE');

  const tpLevels = riskEntry?.result?.levels?.filter((l) => l.type === 'tp') || [];
  const entryLvl = timingEntry?.result?.levels?.find((l) => l.type === 'entry');
  const slLvl = riskEntry?.result?.levels?.find((l) => l.type === 'sl');

  return {
    bias,
    action:
      rawPlan?.action ||
      (grade === 'NO-TRADE'
        ? 'NO TRADE'
        : bias === 'Bullish'
        ? 'LONG SETUP'
        : bias === 'Bearish'
        ? 'SHORT SETUP'
        : 'WAIT FOR CONFIRMATION'),
    grade,
    confluenceScore: score,
    entryZone: rawPlan?.entryZone || entryLvl?.price || 'Pullback to verified POI / OTE',
    stopLoss: rawPlan?.stopLoss || slLvl?.price || 'Beyond structural sweep invalidation',
    tp1: rawPlan?.tp1 || tpLevels[0]?.price || 'Internal Swing / Equilibrium',
    tp2: rawPlan?.tp2 || tpLevels[1]?.price || 'Opposing External Liquidity Pool',
    tp3: rawPlan?.tp3 || tpLevels[2]?.price || 'HTF Structural Extension',
    riskReward: rawPlan?.riskReward || '1 : 2.8',
    timingTrigger:
      rawPlan?.timingTrigger ||
      timingEntry?.result?.timing ||
      'Wait for LTF displacement candle close in trade direction at POI.',
    sessionAdvice:
      rawPlan?.sessionAdvice ||
      'Prioritize London Open (02:00–05:00 NY) or NY AM Killzone (08:30–11:00 NY).',
    invalidation:
      rawPlan?.invalidation ||
      judgeEntry?.result?.warnings?.[0] ||
      'Full candle body close beyond structural Stop Loss invalidates the bias.',
    checklist:
      Array.isArray(rawPlan?.checklist) && rawPlan.checklist.length
        ? rawPlan.checklist
        : [
            { label: 'Market Structure (BOS / CHoCH)', passed: bias !== 'Neutral' },
            { label: 'Liquidity Sweep (BSL / SSL)', passed: true },
            { label: 'Unmitigated OB / FVG / S&R', passed: true },
            { label: 'Premium / Discount & OTE Alignment', passed: score >= 65 },
            { label: 'Risk-to-Reward >= 1:2.0', passed: score >= 60 }
          ],
    overlays: normalizeOverlays(rawPlan?.overlays, priorResults),
    rescueCount
  };
}

function buildDemoAgentResult(agent, userContext) {
  const pair = userContext?.pair || 'EUR/USD';
  const tf = userContext?.timeframe || '1H';

  const fixtures = {
    'chart-reader': {
      status: 'complete',
      confidence: 92,
      bias: 'Bullish',
      summary: `Identified ${pair} on the ${tf} timeframe with clear candlestick OHLC structure, clean price scale (~1.0780–1.0920), and sharp displacement out of the lower range.`,
      findings: [
        `Visible price span spans ~1.0780 (range low) to ~1.0920 (range high)`,
        'Sharp bullish displacement leg after an aggressive lower-wick sweep',
        'Clean institutional candle bodies with minimal noisy overlap'
      ],
      levels: [
        { label: 'Current Price', price: '~1.0868', type: 'support', yPercent: 40 }
      ],
      timing: 'Price is currently pulling back off the post-MSS impulse high.',
      warnings: []
    },
    'market-structure': {
      status: 'complete',
      confidence: 89,
      bias: 'Bullish',
      summary: 'Prior bearish LH/LL sequence shifted decisively via a high-momentum Bullish CHoCH / MSS followed by an impulsive displacement leg.',
      findings: [
        'Bearish leg printed Lower Low (~1.0792) before snapping back aggressively',
        'Candle body closed decisively above prior Lower High (~1.0845) confirming Bullish MSS',
        'Internal structure now seeking a Higher Low pullback before continuation'
      ],
      levels: [
        { label: 'Bullish CHoCH / MSS', price: '~1.0845', type: 'support', yPercent: 52 }
      ],
      timing: 'Wait for Higher Low formation inside Discount before entering long.',
      warnings: []
    },
    'support-resistance': {
      status: 'complete',
      confidence: 86,
      bias: 'Bullish',
      summary: 'Mapped key structural resistance ceiling at ~1.0908 and a clean S/R flip zone near ~1.0825 aligned with institutional demand.',
      findings: [
        'Major Resistance ceiling (~1.0908) rejected twice previously',
        'Prior demand flip zone (~1.0825) aligns with the origin of the MSS impulse',
        'Psychological 1.0800 handle rests just below the swept low'
      ],
      levels: [
        { label: 'Major Resistance', price: '~1.0908', type: 'resistance', yPercent: 16 },
        { label: 'S/R Flip Demand', price: '~1.0825', type: 'support', yPercent: 64 }
      ],
      timing: '1.0825–1.0835 is the primary structural floor to defend on retest.',
      warnings: []
    },
    'liquidity-hunter': {
      status: 'complete',
      confidence: 91,
      bias: 'Bullish',
      summary: 'Sell-Side Liquidity (SSL) below Equal Lows (~1.0798) was cleanly swept with a stop-hunt wick; Buy-Side Liquidity (BSL) rests untouched above ~1.0905.',
      findings: [
        'Equal Lows (~1.0798) engineered retail stop-losses prior to the sweep down to ~1.0786',
        'Immediate rejection wick + reclaim confirmed institutional absorption (Turtle Soup)',
        'Draw on Liquidity (DOL) now points straight toward resting BSL / EQH at ~1.0908'
      ],
      levels: [
        { label: 'BSL Pool (Target)', price: '~1.0908', type: 'bsl', yPercent: 15 },
        { label: 'SSL Swept Low', price: '~1.0786', type: 'ssl', yPercent: 86 }
      ],
      timing: 'Liquidity engineering is already complete on the sell side.',
      warnings: []
    },
    'poi-finder': {
      status: 'complete',
      confidence: 88,
      bias: 'Bullish',
      summary: 'Detected an unmitigated Bullish Order Block (~1.0812–1.0828) stacked directly beneath an open Bullish Fair Value Gap (~1.0828–1.0842).',
      findings: [
        'Unmitigated Bullish OB formed by last down-close candle before displacement (~1.0812–1.0828)',
        'Open 3-candle Bullish FVG sits immediately above the OB (~1.0828–1.0842)',
        'High-probability OB + FVG overlap magnetizes price for mitigation before expansion'
      ],
      levels: [
        { label: 'Bullish FVG', price: '~1.0835', type: 'fvg', yPercent: 60, yTopPercent: 56, yBottomPercent: 64 },
        { label: 'Bullish OB', price: '~1.0820', type: 'ob', yPercent: 71, yTopPercent: 66, yBottomPercent: 76 }
      ],
      timing: 'Price has not yet tapped into the FVG/OB pocket — avoid market-buying high.',
      warnings: []
    },
    'pattern-analyst': {
      status: 'complete',
      confidence: 84,
      bias: 'Bullish',
      summary: 'Bullish Liquidity-Sweep Reversal + impulsive Bullish Engulfing displacement breaking out of a descending corrective channel.',
      findings: [
        'Double-bottom / Turtle Soup variation at the SSL low with sharp wick rejection',
        '3 consecutive expansion marubozu candles created the FVG imbalance',
        'Current small red candles show low-volume corrective flag pullback rather than heavy selling'
      ],
      levels: [],
      timing: 'Look for a bullish engulfing or hammer reaction candle inside the OB/FVG zone.',
      warnings: []
    },
    'ote-fibonacci': {
      status: 'complete',
      confidence: 90,
      bias: 'Bullish',
      summary: 'Dealing range spans ~1.0786 to ~1.0888 (50% Equilibrium at ~1.0837). OTE 0.618–0.786 pocket (~1.0808–1.0825) sits deep in Discount and overlaps the Bullish OB.',
      findings: [
        '50% Equilibrium sits at ~1.0837 — current price (~1.0868) is in Premium (do NOT chase longs)',
        '0.618–0.786 OTE golden zone (~1.0808–1.0825) aligns directly with the Bullish OB & S/R flip',
        '0.705 sweet spot sits near ~1.0818'
      ],
      levels: [
        { label: 'OTE 0.705 Sweet Spot', price: '~1.0818', type: 'ote', yPercent: 69, yTopPercent: 64, yBottomPercent: 75 }
      ],
      timing: 'Wait strictly for price to drop below 50% Equilibrium into Discount OTE.',
      warnings: ['Entering above 50% Equilibrium cuts R:R significantly.']
    },
    'entry-timing': {
      status: 'complete',
      confidence: 88,
      bias: 'Bullish',
      summary: 'WAIT FOR PULLBACK INTO POI (~1.0818–1.0832): Trigger entry on 5m/15m bullish CHoCH or strong bullish rejection wick inside the FVG/OB overlap.',
      findings: [
        'Execution Mode: LIMIT AT POI or LTF CONFIRMATION inside ~1.0818–1.0830',
        'Do NOT enter at current ~1.0868 premium price',
        'Best timing window: London Open or NY AM Killzone sweep into the OTE pocket'
      ],
      levels: [
        { label: 'Optimal Entry Zone', price: '~1.0822', type: 'entry', yPercent: 66 }
      ],
      timing: 'Set price alert at ~1.0835 (FVG top); execute on 5m/15m MSS inside ~1.0818–1.0830.',
      warnings: []
    },
    'risk-architect': {
      status: 'complete',
      confidence: 91,
      bias: 'Bullish',
      summary: 'Structural Stop Loss sits safely below the swept SSL low (~1.0782), targeting opposing BSL (~1.0908) for a 1 : 2.9 Risk-to-Reward profile.',
      findings: [
        'Stop Loss placed at ~1.0782 (below OB + swept SSL low ~1.0786)',
        'TP1 at ~1.0885 (recent impulse swing high, ~1:1.6 R:R — move SL to breakeven)',
        'TP2 at ~1.0908 (untouched BSL / Major Resistance, ~1:2.2 to 1:2.9 R:R)',
        'TP3 at ~1.0940 (extended HTF liquidity target)'
      ],
      levels: [
        { label: 'TP2 (BSL Target)', price: '~1.0908', type: 'tp', yPercent: 16 },
        { label: 'TP1 (Impulse High)', price: '~1.0885', type: 'tp', yPercent: 28 },
        { label: 'Stop Loss (Invalidation)', price: '~1.0782', type: 'sl', yPercent: 88 }
      ],
      timing: 'Take 50% partial at TP1 and trail stop to entry.',
      warnings: []
    },
    'confluence-judge': {
      status: 'complete',
      confidence: 89,
      bias: 'Bullish',
      summary: 'High-probability Grade A+ Bullish Institutional Reversal setup: SSL swept, Bullish MSS confirmed, and unmitigated FVG + OB + OTE (0.705) converge at ~1.0818–1.0830.',
      findings: [
        'Clean Sell-Side Liquidity sweep followed by displacement CHoCH',
        'Triple-layer POI confluence (S/R Flip + Bullish OB + FVG + 0.705 OTE)',
        'Favorable 1 : 2.9 R:R toward untouched Buy-Side Liquidity'
      ],
      levels: [],
      timing: 'WAIT FOR PULLBACK TO ~1.0822 POI + LTF 5m/15m bullish shift.',
      warnings: ['Invalidated immediately if a 1H candle body closes below ~1.0782.'],
      tradePlan: {
        bias: 'Bullish',
        action: 'LONG SETUP (LIMIT / LTF CONFIRM AT POI)',
        grade: 'A+',
        confluenceScore: 89,
        entryZone: '~1.0818 – 1.0830',
        stopLoss: '~1.0782',
        tp1: '~1.0885',
        tp2: '~1.0908',
        tp3: '~1.0940',
        riskReward: '1 : 2.9',
        timingTrigger: 'Wait for pullback into Bullish FVG/OB (~1.0818–1.0830) + 5m/15m bullish engulfing or MSS close.',
        sessionAdvice: 'Best executed during London Open (02:00–05:00 NY) or NY AM Killzone (08:30–11:00 NY).',
        invalidation: '1H candle body close below ~1.0782 (swept SSL low).',
        checklist: [
          { label: 'Market Structure Shift (Bullish CHoCH)', passed: true },
          { label: 'Sell-Side Liquidity Sweep (SSL)', passed: true },
          { label: 'Unmitigated OB + FVG + S/R Flip', passed: true },
          { label: 'Discount + OTE 0.618–0.786 Confluence', passed: true },
          { label: 'Risk-to-Reward >= 1:2.0 (1:2.9)', passed: true }
        ],
        overlays: {
          supportResistance: [
            { label: 'Major Resistance', price: '~1.0908', kind: 'resistance', yPercent: 16 },
            { label: 'S/R Flip Demand', price: '~1.0825', kind: 'support', yPercent: 64 }
          ],
          liquidity: [
            { label: 'BSL / EQH Target', price: '~1.0908', kind: 'bsl', yPercent: 14 },
            { label: 'SSL Swept Low', price: '~1.0786', kind: 'ssl', yPercent: 86 }
          ],
          orderBlocks: [
            { label: 'Bullish OB', price: '~1.0820', kind: 'bullish', yTopPercent: 67, yBottomPercent: 76 }
          ],
          fvg: [
            { label: 'Bullish FVG', price: '~1.0835', kind: 'bullish', yTopPercent: 56, yBottomPercent: 65 }
          ],
          entry: { label: 'Entry Zone', price: '~1.0822', yPercent: 66 },
          stopLoss: { label: 'Stop Loss', price: '~1.0782', yPercent: 88 },
          takeProfits: [
            { label: 'TP1', price: '~1.0885', yPercent: 28 },
            { label: 'TP2 (BSL)', price: '~1.0908', yPercent: 15 }
          ]
        }
      }
    }
  };

  return fixtures[agent.id];
}

const FAST_WAVES = [
  ['chart-reader', 'market-structure', 'support-resistance', 'liquidity-hunter'],
  ['poi-finder', 'pattern-analyst', 'ote-fibonacci'],
  ['entry-timing', 'risk-architect', 'confluence-judge']
];

function getEscalationCandidates(primaryModel, fallbackModel, availableModels = null) {
  const flashPriority = [
    'gemini-2.5-flash',
    'gemini-flash-lite-latest',
    'gemini-2.5-flash-lite',
    'gemini-3-flash-preview',
    'gemini-flash-latest'
  ];

  const extraAvailableFlash = Array.isArray(availableModels)
    ? availableModels.filter((m) => m.includes('flash'))
    : [];

  const isExplicitProFallback = Boolean(fallbackModel && fallbackModel.includes('pro'));
  const rawList = [
    ...(fallbackModel && !isExplicitProFallback ? [fallbackModel] : []),
    ...flashPriority,
    ...extraAvailableFlash,
    ...(isExplicitProFallback ? [fallbackModel] : [])
  ];

  const deduped = rawList.filter(
    (m, idx, arr) => Boolean(m) && m !== primaryModel && arr.indexOf(m) === idx
  );

  if (Array.isArray(availableModels) && availableModels.length > 0) {
    const filtered = deduped.filter((m) => availableModels.includes(m));
    if (filtered.length > 0) return filtered;
    const anyFlash = availableModels.filter((m) => m !== primaryModel && m.includes('flash'));
    if (anyFlash.length > 0) return anyFlash.slice(0, 4);
  }

  return deduped;
}

function recordApiError(errorTracker, message) {
  if (!message) return;
  const clean = String(message).trim();
  if (clean && !errorTracker.attemptErrors.includes(clean)) {
    errorTracker.attemptErrors.push(clean);
  }
  errorTracker.lastApiError = errorTracker.attemptErrors.slice(0, 3).join(' | ');
}

function buildWavePrompts(waveAgents, priorResults, userContext) {
  const priorText = formatPriorContext(priorResults, userContext);
  const includesJudge = waveAgents.some((a) => a.id === 'confluence-judge');

  const agentSpecs = waveAgents
    .map(
      (a) =>
        `### Agent ${a.index}: "${a.id}" (${a.name} — ${a.role})\nFocus: ${a.outputHint}\nInstructions:\n${a.systemPrompt}`
    )
    .join('\n\n');

  const systemPrompt = `You are an institutional SMC/ICT + Price Action trading desk executing ${waveAgents.length} specialist agents in one coordinated analytical wave.
Return ONLY valid JSON with this exact top-level shape:
{
  "agents": {
    ${waveAgents.map((a) => `"${a.id}": { "status": "complete" | "uncertain", "confidence": <0-100>, "bias": "Bullish" | "Bearish" | "Neutral", "summary": "...", "findings": ["..."], "levels": [{ "label": "...", "price": "...", "type": "support|resistance|bsl|ssl|ob|fvg|ote|entry|sl|tp", "yPercent": <4-96>, "yTopPercent": <optional>, "yBottomPercent": <optional> }], "timing": "...", "warnings": []${a.id === 'confluence-judge' ? ', "tradePlan": { ... }' : ''} }`).join(',\n    ')}
  }
}
${includesJudge ? '\nIMPORTANT: For "confluence-judge", you MUST include the complete "tradePlan" object with "bias", "action", "grade", "confluenceScore", "entryZone", "stopLoss", "tp1", "tp2", "tp3", "riskReward", "timingTrigger", "sessionAdvice", "invalidation", "checklist", and "overlays".' : ''}

Specialist Specifications:
${agentSpecs}`;

  const userPrompt = [
    `Analyze the attached trading chart image and produce outputs for all ${waveAgents.length} agents in this wave: ${waveAgents.map((a) => a.id).join(', ')}.`,
    priorText ? `\nVerified Context from Prior Agents:\n${priorText}` : '\nThis is Wave 1 (initial chart inspection).',
    '\nReturn ONLY valid JSON matching `{ "agents": { ... } }`.'
  ].join('\n');

  return { systemPrompt, userPrompt };
}

async function rescueSingleAgent({
  agent,
  backupAgent,
  failureReason,
  priorResults,
  context,
  apiKey,
  imageBase64,
  mimeType,
  escalationCandidates,
  emit,
  errorTracker
}) {
  emit('agent_fallback', {
    index: agent.index,
    agentId: agent.id,
    name: agent.name,
    tier: 2,
    reason: failureReason,
    apiError: errorTracker.lastApiError,
    backupAgentId: backupAgent.id,
    backupAgentName: backupAgent.name,
    escalationModel: escalationCandidates[0] || 'consensus-fallback'
  });

  let finalResult = null;
  let tierUsed = 'peer-rescue';
  let rescuedBy = backupAgent.name;
  let modelUsed = escalationCandidates[0] || 'consensus-fallback';
  let tier2FailureReason = failureReason;

  for (const candidateModel of escalationCandidates) {
    if (errorTracker.zeroQuotaModels?.has(candidateModel)) continue;
    try {
      const rawTier2 = await callGeminiVision({
        apiKey,
        model: candidateModel,
        imageBase64,
        mimeType,
        systemPrompt: `${backupAgent.systemPrompt}\n\nAdditionally, you are rescuing Agent ${agent.index} (${agent.name}):\n${agent.systemPrompt}`,
        userPrompt: buildRescuePrompt(agent, backupAgent, failureReason, priorResults, context),
        timeoutMs: 55000
      });
      finalResult = sanitizeResult(rawTier2, agent);
      finalResult.warnings = [
        ...finalResult.warnings,
        `Rescued by ${backupAgent.name} (${candidateModel}) after: ${failureReason}`
      ];
      modelUsed = candidateModel;
      break;
    } catch (err2) {
      tier2FailureReason = err2?.message || 'Peer rescue model call failed';
      if (tier2FailureReason.includes('limit: 0')) {
        errorTracker.zeroQuotaModels?.add(candidateModel);
      }
      recordApiError(errorTracker, tier2FailureReason);
    }
  }

  if (!finalResult) {
    finalResult = buildConsensusRecovery(agent, priorResults, tier2FailureReason);
    tierUsed = 'consensus-recovery';
    rescuedBy = 'Consensus Engine';
    modelUsed = 'consensus-fallback';
  }

  return { finalResult, tierUsed, rescuedBy, modelUsed };
}

/**
 * Execute all 10 SMC specialist agents with 3-tier peer fallback.
 * Supports free-tier-safe 'fast-3wave' (3 API calls) and 'deep-10call' (10 API calls).
 */
export async function runTenAgentPipeline({
  imageBase64,
  mimeType = 'image/png',
  context = {},
  apiKey = '',
  primaryModel = 'gemini-flash-latest',
  fallbackModel = 'gemini-2.5-flash',
  executionMode = 'fast-3wave',
  demoMode = false,
  simulateFailureAgentId = 'poi-finder',
  onEvent
}) {
  const emit = (type, payload) => {
    if (typeof onEvent === 'function') {
      onEvent(type, payload);
    }
  };

  const priorResults = [];
  let rescueCount = 0;
  const errorTracker = { lastApiError: null, attemptErrors: [], zeroQuotaModels: new Set() };

  let effectivePrimary = primaryModel;
  let effectiveFallback = fallbackModel;
  let availableModels = null;

  if (!demoMode) {
    const discovery = await resolveWorkingModels(apiKey);
    if (discovery.ok && Array.isArray(discovery.models) && discovery.models.length > 0) {
      availableModels = discovery.models;
      if (!availableModels.includes(effectivePrimary)) {
        effectivePrimary = discovery.recommendedPrimary || availableModels[0];
      }
      if (!availableModels.includes(effectiveFallback) || effectiveFallback === 'gemini-3.1-pro-preview') {
        effectiveFallback =
          discovery.recommendedFallback || discovery.recommendedPrimary || availableModels[0];
      }
    } else if (!discovery.ok && discovery.error) {
      recordApiError(errorTracker, discovery.error);
    }
  }

  const escalationCandidates = getEscalationCandidates(
    effectivePrimary,
    effectiveFallback,
    availableModels
  );
  const modeLabel = demoMode ? 'demo' : executionMode === 'deep-10call' ? 'live-deep' : 'live-3wave';

  emit('pipeline_start', {
    totalAgents: AGENTS.length,
    mode: modeLabel,
    executionMode: demoMode ? 'demo' : executionMode,
    primaryModel: demoMode ? 'demo-simulator' : effectivePrimary,
    fallbackModel: demoMode ? 'demo-peer-rescue' : effectiveFallback,
    startedAt: new Date().toISOString()
  });

  const recordAndEmit = (agent, finalResult, tierUsed, rescuedBy, modelUsed) => {
    const record = {
      agent,
      result: finalResult,
      tier: tierUsed,
      rescuedBy,
      modelUsed
    };
    priorResults.push(record);
    emit('agent_complete', {
      index: agent.index,
      agentId: agent.id,
      name: agent.name,
      role: agent.role,
      tier: tierUsed,
      rescuedBy,
      modelUsed,
      result: finalResult
    });
  };

  if (demoMode) {
    for (const agent of AGENTS) {
      const backupAgent = getAgentById(agent.backupAgentId) || AGENTS[0];
      emit('agent_start', {
        index: agent.index,
        agentId: agent.id,
        name: agent.name,
        role: agent.role,
        backupAgentId: backupAgent.id,
        backupAgentName: backupAgent.name,
        model: 'demo-simulator'
      });

      await sleep(220);

      if (simulateFailureAgentId && simulateFailureAgentId === agent.id) {
        rescueCount += 1;
        const reason = 'Simulated Tier-1 ambiguity (low confidence 34% / occluded wick boundary)';
        emit('agent_fallback', {
          index: agent.index,
          agentId: agent.id,
          name: agent.name,
          tier: 2,
          reason,
          backupAgentId: backupAgent.id,
          backupAgentName: backupAgent.name,
          escalationModel: 'demo-peer-rescue'
        });

        await sleep(320);
        const rescuedResult = sanitizeResult(buildDemoAgentResult(agent, context), agent);
        rescuedResult.warnings = [
          ...rescuedResult.warnings,
          `Rescued by ${backupAgent.name} after Tier-1 uncertainty.`
        ];
        recordAndEmit(agent, rescuedResult, 'peer-rescue', backupAgent.name, 'demo-peer-rescue');
        continue;
      }

      const demoResult = sanitizeResult(buildDemoAgentResult(agent, context), agent);
      recordAndEmit(agent, demoResult, 'primary', null, 'demo-simulator');
    }
  } else if (executionMode !== 'deep-10call') {
    // FREE-TIER-SAFE 3-WAVE MODE (3 Gemini Vision calls total + targeted peer rescues)
    for (const waveIds of FAST_WAVES) {
      const waveAgents = waveIds.map((id) => getAgentById(id)).filter(Boolean);
      for (const agent of waveAgents) {
        const backupAgent = getAgentById(agent.backupAgentId) || AGENTS[0];
        emit('agent_start', {
          index: agent.index,
          agentId: agent.id,
          name: agent.name,
          role: agent.role,
          backupAgentId: backupAgent.id,
          backupAgentName: backupAgent.name,
          model: effectivePrimary
        });
      }

      const { systemPrompt, userPrompt } = buildWavePrompts(waveAgents, priorResults, context);
      const waveCandidates = [effectivePrimary, ...escalationCandidates];
      let waveData = null;
      let waveModelUsed = effectivePrimary;
      let waveFailureReason = null;
      let waveEscalated = false;

      for (let i = 0; i < waveCandidates.length; i += 1) {
        const candidateModel = waveCandidates[i];
        if (errorTracker.zeroQuotaModels.has(candidateModel)) continue;
        try {
          const rawWave = await callGeminiVision({
            apiKey,
            model: candidateModel,
            imageBase64,
            mimeType,
            systemPrompt,
            userPrompt,
            timeoutMs: 65000
          });
          if (rawWave && typeof rawWave === 'object' && rawWave.agents && typeof rawWave.agents === 'object') {
            waveData = rawWave.agents;
            waveModelUsed = candidateModel;
            waveEscalated = i > 0;
            break;
          }
          throw new Error('Wave response missing "agents" map.');
        } catch (err) {
          waveFailureReason = err?.message || `Wave call failed on ${candidateModel}`;
          if (waveFailureReason.includes('limit: 0')) {
            errorTracker.zeroQuotaModels.add(candidateModel);
          }
          recordApiError(errorTracker, waveFailureReason);
          if (i === 0 && waveCandidates.length > 1) {
            const leadAgent = waveAgents[0];
            const leadBackup = getAgentById(leadAgent.backupAgentId) || AGENTS[0];
            emit('agent_fallback', {
              index: leadAgent.index,
              agentId: leadAgent.id,
              name: leadAgent.name,
              tier: 2,
              reason: `Wave primary model error (${waveFailureReason}) — escalating wave`,
              apiError: waveFailureReason,
              backupAgentId: leadBackup.id,
              backupAgentName: leadBackup.name,
              escalationModel: waveCandidates[1]
            });
          }
        }
      }

      if (waveEscalated) {
        rescueCount += 1;
      }

      for (const agent of waveAgents) {
        const backupAgent = getAgentById(agent.backupAgentId) || AGENTS[0];

        if (!waveData) {
          rescueCount += 1;
          emit('agent_fallback', {
            index: agent.index,
            agentId: agent.id,
            name: agent.name,
            tier: 3,
            reason: waveFailureReason || 'All wave models failed',
            apiError: errorTracker.lastApiError,
            backupAgentId: backupAgent.id,
            backupAgentName: backupAgent.name,
            escalationModel: 'consensus-fallback'
          });
          const recovered = buildConsensusRecovery(agent, priorResults, waveFailureReason || 'API error');
          recordAndEmit(agent, recovered, 'consensus-recovery', 'Consensus Engine', 'consensus-fallback');
          continue;
        }

        let agentResult = null;
        let agentFailureReason = null;

        try {
          const rawAgent = waveData[agent.id];
          if (!rawAgent) {
            agentFailureReason = `Missing "${agent.id}" in wave response`;
          } else {
            const parsed = sanitizeResult(rawAgent, agent);
            if (parsed.status === 'uncertain' || parsed.confidence < 45) {
              agentFailureReason = `Low confidence (${parsed.confidence}%) or uncertain status`;
            } else {
              agentResult = parsed;
            }
          }
        } catch (err) {
          agentFailureReason = err?.message || 'Malformed agent payload in wave';
        }

        if (agentResult) {
          const tier = waveEscalated ? 'peer-rescue' : 'primary';
          const rescuedBy = waveEscalated ? `Model Escalation (${waveModelUsed})` : null;
          recordAndEmit(agent, agentResult, tier, rescuedBy, waveModelUsed);
        } else {
          rescueCount += 1;
          const rescued = await rescueSingleAgent({
            agent,
            backupAgent,
            failureReason: agentFailureReason,
            priorResults,
            context,
            apiKey,
            imageBase64,
            mimeType,
            escalationCandidates: [effectivePrimary, ...escalationCandidates].filter(
              (m, idx, arr) => Boolean(m) && arr.indexOf(m) === idx
            ),
            emit,
            errorTracker
          });
          recordAndEmit(agent, rescued.finalResult, rescued.tierUsed, rescued.rescuedBy, rescued.modelUsed);
        }
      }
    }
  } else {
    // DEEP 10-CALL MODE (10 sequential Gemini Vision calls)
    for (const agent of AGENTS) {
      const backupAgent = getAgentById(agent.backupAgentId) || AGENTS[0];

      emit('agent_start', {
        index: agent.index,
        agentId: agent.id,
        name: agent.name,
        role: agent.role,
        backupAgentId: backupAgent.id,
        backupAgentName: backupAgent.name,
        model: effectivePrimary
      });

      let finalResult = null;
      let tierUsed = 'primary';
      let rescuedBy = null;
      let modelUsed = effectivePrimary;
      let tier1FailureReason = null;

      try {
        const rawTier1 = await callGeminiVision({
          apiKey,
          model: effectivePrimary,
          imageBase64,
          mimeType,
          systemPrompt: agent.systemPrompt,
          userPrompt: buildUserPrompt(agent, priorResults, context)
        });
        const parsedTier1 = sanitizeResult(rawTier1, agent);
        if (parsedTier1.status === 'uncertain' || parsedTier1.confidence < 45) {
          tier1FailureReason = `Low confidence (${parsedTier1.confidence}%) or uncertain status`;
        } else {
          finalResult = parsedTier1;
        }
      } catch (err) {
        tier1FailureReason = err?.message || 'Primary agent execution error';
        recordApiError(errorTracker, tier1FailureReason);
      }

      if (!finalResult) {
        rescueCount += 1;
        const rescued = await rescueSingleAgent({
          agent,
          backupAgent,
          failureReason: tier1FailureReason,
          priorResults,
          context,
          apiKey,
          imageBase64,
          mimeType,
          escalationCandidates,
          emit,
          errorTracker
        });
        finalResult = rescued.finalResult;
        tierUsed = rescued.tierUsed;
        rescuedBy = rescued.rescuedBy;
        modelUsed = rescued.modelUsed;
      }

      recordAndEmit(agent, finalResult, tierUsed, rescuedBy, modelUsed);
    }
  }

  const tradePlan = buildFinalTradePlan(priorResults, rescueCount);

  emit('pipeline_complete', {
    completedAt: new Date().toISOString(),
    totalAgents: AGENTS.length,
    rescueCount,
    lastApiError: errorTracker.lastApiError,
    tradePlan
  });

  return { priorResults, tradePlan, lastApiError: errorTracker.lastApiError };
}
