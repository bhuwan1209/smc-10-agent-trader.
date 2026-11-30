const STORAGE_KEY = 'smc10_settings_v1';

const state = {
  imageBase64: '',
  mimeType: 'image/png',
  agents: [],
  agentOutputs: {},
  tradePlan: null,
  handoffLogs: [],
  isRunning: false,
  settings: loadSettings()
};

const els = {
  modeBadge: document.getElementById('mode-badge'),
  sampleBtn: document.getElementById('sample-chart-btn'),
  settingsOpenBtn: document.getElementById('settings-open-btn'),
  settingsDialog: document.getElementById('settings-dialog'),
  settingsForm: document.getElementById('settings-form'),
  apiKeyInput: document.getElementById('api-key-input'),
  primaryModelSelect: document.getElementById('primary-model-select'),
  fallbackModelSelect: document.getElementById('fallback-model-select'),
  executionModeSelect: document.getElementById('execution-mode-select'),
  testKeyBtn: document.getElementById('test-key-btn'),
  testKeyStatus: document.getElementById('test-key-status'),
  forceDemoCheckbox: document.getElementById('force-demo-checkbox'),
  clearKeyBtn: document.getElementById('clear-key-btn'),

  dropzone: document.getElementById('dropzone'),
  dropzoneEmpty: document.getElementById('dropzone-empty'),
  fileInput: document.getElementById('file-input'),
  chartStage: document.getElementById('chart-stage'),
  chartPreview: document.getElementById('chart-preview'),
  chartOverlay: document.getElementById('chart-overlay'),
  clearChartBtn: document.getElementById('clear-chart-btn'),

  pairInput: document.getElementById('pair-input'),
  timeframeInput: document.getElementById('timeframe-input'),
  styleSelect: document.getElementById('style-select'),
  simulateFailureCheckbox: document.getElementById('simulate-failure-checkbox'),
  analyzeBtn: document.getElementById('analyze-btn'),
  statusMessage: document.getElementById('status-message'),
  rescueCounter: document.getElementById('rescue-counter'),

  copyPlanBtn: document.getElementById('copy-plan-btn'),
  exportJsonBtn: document.getElementById('export-json-btn'),
  tradePlanEmpty: document.getElementById('trade-plan-empty'),
  tradePlanContent: document.getElementById('trade-plan-content'),
  planBiasPill: document.getElementById('plan-bias-pill'),
  planActionText: document.getElementById('plan-action-text'),
  planGrade: document.getElementById('plan-grade'),
  planScoreText: document.getElementById('plan-score-text'),
  planScoreFill: document.getElementById('plan-score-fill'),
  planEntry: document.getElementById('plan-entry'),
  planSl: document.getElementById('plan-sl'),
  planTps: document.getElementById('plan-tps'),
  planRr: document.getElementById('plan-rr'),
  planTiming: document.getElementById('plan-timing'),
  planSession: document.getElementById('plan-session'),
  planInvalidation: document.getElementById('plan-invalidation'),
  planChecklist: document.getElementById('plan-checklist'),

  pipelineProgress: document.getElementById('pipeline-progress'),
  agentsList: document.getElementById('agents-list'),
  handoffLog: document.getElementById('handoff-log'),
  layerCheckboxes: document.querySelectorAll('input[data-layer]')
};

function loadSettings() {
  const defaults = {
    apiKey: '',
    primaryModel: 'gemini-flash-latest',
    fallbackModel: 'gemini-2.5-flash',
    executionMode: 'fast-3wave',
    forceDemo: false,
    settingsVersion: 3
  };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      const merged = { ...defaults, ...parsed };
      if (merged.primaryModel === 'gemini-2.5-pro' || merged.primaryModel === 'gemini-2.0-flash') {
        merged.primaryModel = 'gemini-flash-latest';
      }
      if (
        merged.fallbackModel === 'gemini-2.5-pro' ||
        merged.fallbackModel === 'gemini-2.0-flash' ||
        (!parsed.settingsVersion && merged.fallbackModel === 'gemini-3.1-pro-preview')
      ) {
        merged.fallbackModel = 'gemini-2.5-flash';
      }
      if (!parsed.executionMode) {
        merged.executionMode = 'fast-3wave';
      }
      merged.settingsVersion = 3;
      return merged;
    }
  } catch {
    // Ignore storage read failure
  }
  return defaults;
}

function saveSettings(next) {
  state.settings = next;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage write failure
  }
  syncModeBadge();
}

let serverHasKey = false;

function isDemoActive() {
  return state.settings.forceDemo || (!state.settings.apiKey && !serverHasKey);
}

function syncModeBadge() {
  const demo = isDemoActive();
  const execLabel = state.settings.executionMode === 'deep-10call' ? '10-Call' : '3-Wave';
  els.modeBadge.textContent = demo
    ? 'Demo Mode (Simulated)'
    : `Live Gemini (${state.settings.primaryModel} • ${execLabel})`;
  els.modeBadge.className = `status-pill ${demo ? 'status-demo' : 'status-live'}`;
  els.simulateFailureCheckbox.closest('label').hidden = !demo;
}

/* Fallback for browsers lacking HTMLDialogElement closedby="any" */
if (!('closedBy' in HTMLDialogElement.prototype)) {
  const outside = (e, dialog) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
    let pressedOutside = false;
    dialog.addEventListener('pointerdown', (e) => {
      pressedOutside = outside(e, dialog);
    });
    dialog.addEventListener('pointerup', (e) => {
      if (pressedOutside && outside(e, dialog)) dialog.close();
    });
  }
}

function ensureSelectOption(selectEl, value, label) {
  if (!value) return;
  const exists = Array.from(selectEl.options).some((opt) => opt.value === value);
  if (!exists) {
    const opt = document.createElement('option');
    opt.value = value;
    opt.textContent = label || value;
    selectEl.appendChild(opt);
  }
  selectEl.value = value;
}

els.settingsOpenBtn.addEventListener('click', () => {
  els.apiKeyInput.value = state.settings.apiKey;
  ensureSelectOption(els.primaryModelSelect, state.settings.primaryModel);
  ensureSelectOption(els.fallbackModelSelect, state.settings.fallbackModel);
  els.executionModeSelect.value = state.settings.executionMode || 'fast-3wave';
  els.forceDemoCheckbox.checked = state.settings.forceDemo;
  els.testKeyStatus.textContent = '';
  els.testKeyStatus.className = 'field-hint';
  els.settingsDialog.showModal();
});

els.settingsDialog.addEventListener('close', () => {
  els.settingsDialog.returnValue = '';
});

els.testKeyBtn.addEventListener('click', async () => {
  const key = els.apiKeyInput.value.trim();
  els.testKeyBtn.disabled = true;
  els.testKeyStatus.textContent = 'Testing key against Gemini API...';
  els.testKeyStatus.className = 'field-hint';
  try {
    const headers = {};
    if (key) headers['x-gemini-api-key'] = key;
    const res = await fetch('/api/test-key', { method: 'POST', headers });
    const data = await res.json();
    if (data.ok) {
      const models = Array.isArray(data.models) ? data.models : [];
      for (const m of models) {
        if (!Array.from(els.primaryModelSelect.options).some((o) => o.value === m)) {
          const o1 = document.createElement('option');
          o1.value = m;
          o1.textContent = m;
          els.primaryModelSelect.appendChild(o1);
        }
        if (!Array.from(els.fallbackModelSelect.options).some((o) => o.value === m)) {
          const o2 = document.createElement('option');
          o2.value = m;
          o2.textContent = m;
          els.fallbackModelSelect.appendChild(o2);
        }
      }
      if (data.recommendedPrimary) {
        ensureSelectOption(els.primaryModelSelect, data.recommendedPrimary);
      }
      if (data.recommendedFallback) {
        ensureSelectOption(els.fallbackModelSelect, data.recommendedFallback);
      }
      els.testKeyStatus.textContent = `Key valid! ${models.length} models found. Selected ${els.primaryModelSelect.value} & ${els.fallbackModelSelect.value} — click Save Settings.`;
      els.testKeyStatus.className = 'field-hint status-ok';
    } else {
      els.testKeyStatus.textContent = data.error || 'Key verification failed.';
      els.testKeyStatus.className = 'field-hint status-error';
    }
  } catch (err) {
    els.testKeyStatus.textContent = `Test failed: ${err.message}`;
    els.testKeyStatus.className = 'field-hint status-error';
  } finally {
    els.testKeyBtn.disabled = false;
  }
});

els.clearKeyBtn.addEventListener('click', () => {
  els.apiKeyInput.value = '';
  els.testKeyStatus.textContent = '';
  saveSettings({
    ...state.settings,
    apiKey: ''
  });
});

els.settingsForm.addEventListener('submit', (e) => {
  e.preventDefault();
  saveSettings({
    apiKey: els.apiKeyInput.value.trim(),
    primaryModel: els.primaryModelSelect.value,
    fallbackModel: els.fallbackModelSelect.value,
    executionMode: els.executionModeSelect.value,
    forceDemo: els.forceDemoCheckbox.checked,
    settingsVersion: 3
  });
  els.settingsDialog.close('save');
});

/* Chart Upload / Paste / Drop / Sample Generator */
function setChartImage(dataUrl, mimeType = 'image/png') {
  const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
  state.imageBase64 = base64;
  state.mimeType = mimeType;
  els.chartPreview.src = dataUrl;
  els.chartStage.hidden = false;
  els.dropzoneEmpty.hidden = true;
  els.dropzone.classList.add('has-image');
  clearOverlays();
}

function clearChartImage() {
  state.imageBase64 = '';
  els.chartPreview.removeAttribute('src');
  els.chartStage.hidden = true;
  els.dropzoneEmpty.hidden = false;
  els.dropzone.classList.remove('has-image');
  els.fileInput.value = '';
  clearOverlays();
}

function handleFile(file) {
  if (!file || !file.type.startsWith('image/')) {
    els.statusMessage.textContent = 'Please provide a valid PNG, JPG, or WebP chart image.';
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    setChartImage(String(reader.result), file.type);
    els.statusMessage.textContent = `Loaded chart image (${file.name}, ${Math.round(file.size / 1024)} KB).`;
  };
  reader.readAsDataURL(file);
}

els.dropzone.addEventListener('click', (e) => {
  if (e.target === els.clearChartBtn || state.imageBase64) return;
  els.fileInput.click();
});

els.dropzone.addEventListener('keydown', (e) => {
  if ((e.key === 'Enter' || e.key === ' ') && !state.imageBase64) {
    e.preventDefault();
    els.fileInput.click();
  }
});

els.fileInput.addEventListener('change', () => {
  if (els.fileInput.files?.[0]) {
    handleFile(els.fileInput.files[0]);
  }
});

els.dropzone.addEventListener('dragover', (e) => {
  e.preventDefault();
  els.dropzone.classList.add('is-dragover');
});

els.dropzone.addEventListener('dragleave', () => {
  els.dropzone.classList.remove('is-dragover');
});

els.dropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  els.dropzone.classList.remove('is-dragover');
  if (e.dataTransfer?.files?.[0]) {
    handleFile(e.dataTransfer.files[0]);
  }
});

window.addEventListener('paste', (e) => {
  const items = e.clipboardData?.items || [];
  for (const item of items) {
    if (item.type.startsWith('image/')) {
      const file = item.getAsFile();
      if (file) handleFile(file);
      break;
    }
  }
});

els.clearChartBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  clearChartImage();
});

function generateSampleChart() {
  const canvas = document.createElement('canvas');
  canvas.width = 1000;
  canvas.height = 600;
  const ctx = canvas.getContext('2d');

  // TradingView-style dark canvas
  ctx.fillStyle = '#0e1420';
  ctx.fillRect(0, 0, 1000, 600);

  // Subtle grid
  ctx.strokeStyle = '#1b2436';
  ctx.lineWidth = 1;
  for (let y = 60; y < 560; y += 60) {
    ctx.beginPath();
    ctx.moveTo(40, y);
    ctx.lineTo(915, y);
    ctx.stroke();
  }
  for (let x = 80; x < 915; x += 90) {
    ctx.beginPath();
    ctx.moveTo(x, 40);
    ctx.lineTo(x, 560);
    ctx.stroke();
  }

  // Header watermark
  ctx.fillStyle = '#94a3b8';
  ctx.font = 'bold 16px sans-serif';
  ctx.fillText('EUR/USD • 1H • Institutional Sample Chart (SSL Sweep -> CHoCH -> OB/FVG)', 46, 34);

  // Price scale on right
  const priceLabels = [
    [95, '1.0910'],
    [170, '1.0885'],
    [250, '1.0860'],
    [330, '1.0835'],
    [410, '1.0810'],
    [495, '1.0785']
  ];
  ctx.fillStyle = '#94a3b8';
  ctx.font = '12px monospace';
  for (const [y, txt] of priceLabels) {
    ctx.fillText(txt, 926, y + 4);
  }

  // Candles [open, high, low, close] in canvas Y (lower Y = higher price)
  const candles = [
    [130, 100, 155, 145], [145, 130, 175, 165], [165, 150, 210, 195],
    [195, 180, 225, 215], [215, 195, 250, 240], [240, 220, 290, 275],
    [275, 255, 315, 290], [290, 270, 325, 310], [310, 300, 370, 355],
    [355, 340, 415, 405], [405, 385, 470, 455], [455, 420, 475, 430], // Equal low 1
    [430, 390, 445, 405], [405, 380, 430, 420], [420, 405, 475, 465], // Equal low 2
    [465, 445, 528, 438], // SSL Stop-hunt sweep wick down to 528, closes strong!
    [438, 370, 445, 382], // Displacement 1
    [382, 300, 390, 310], // Displacement 2 (FVG)
    [310, 210, 320, 222], // Displacement 3 + MSS
    [222, 165, 235, 178], // Impulse high
    [178, 170, 215, 205], // Pullback 1
    [205, 195, 248, 236], // Pullback 2
    [236, 228, 278, 265]  // Current candle pulling down toward OTE/FVG
  ];

  const startX = 72;
  const stepX = 35;

  candles.forEach(([o, h, l, c], i) => {
    const x = startX + i * stepX;
    const isBull = c < o;
    const color = isBull ? '#22c55e' : '#ef4444';
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 2;

    // Wick
    ctx.beginPath();
    ctx.moveTo(x, h);
    ctx.lineTo(x, l);
    ctx.stroke();

    // Body
    const top = Math.min(o, c);
    const height = Math.max(4, Math.abs(o - c));
    ctx.fillRect(x - 8, top, 16, height);
  });

  if (!els.pairInput.value) els.pairInput.value = 'EUR/USD';
  if (!els.timeframeInput.value) els.timeframeInput.value = '1H';
  setChartImage(canvas.toDataURL('image/png'), 'image/png');
  els.statusMessage.textContent = 'Loaded built-in SMC sample chart. Ready for 10-agent analysis.';
}

els.sampleBtn.addEventListener('click', generateSampleChart);

/* SVG Chart Overlays */
function clearOverlays() {
  els.chartOverlay.innerHTML = '';
}

function getEnabledLayers() {
  const active = new Set();
  for (const box of els.layerCheckboxes) {
    if (box.checked) active.add(box.dataset.layer);
  }
  return active;
}

function createSvgEl(tag, attrs = {}) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

function drawLineOverlay(yPct, color, label, dashed = false) {
  const y = Math.round((yPct / 100) * 600);
  els.chartOverlay.appendChild(
    createSvgEl('line', {
      x1: 30,
      y1: y,
      x2: 965,
      y2: y,
      stroke: color,
      'stroke-width': 2,
      'stroke-dasharray': dashed ? '7 5' : 'none'
    })
  );

  const badgeW = Math.min(280, Math.max(115, label.length * 7.2 + 16));
  const rectY = Math.max(6, y - 22);
  els.chartOverlay.appendChild(
    createSvgEl('rect', {
      x: 36,
      y: rectY,
      width: badgeW,
      height: 19,
      rx: 4,
      fill: 'rgba(11, 15, 23, 0.85)',
      stroke: color,
      'stroke-width': 1
    })
  );

  const text = createSvgEl('text', {
    x: 44,
    y: rectY + 13,
    fill: color,
    'font-size': 11,
    'font-family': 'ui-monospace, monospace',
    'font-weight': 'bold'
  });
  text.textContent = label;
  els.chartOverlay.appendChild(text);
}

function drawZoneOverlay(yTopPct, yBottomPct, fill, stroke, label) {
  const y1 = Math.round((Math.min(yTopPct, yBottomPct) / 100) * 600);
  const y2 = Math.round((Math.max(yTopPct, yBottomPct) / 100) * 600);
  const height = Math.max(14, y2 - y1);

  els.chartOverlay.appendChild(
    createSvgEl('rect', {
      x: 240,
      y: y1,
      width: 680,
      height,
      fill,
      stroke,
      'stroke-width': 1.5,
      rx: 3
    })
  );

  const text = createSvgEl('text', {
    x: 248,
    y: y1 + 14,
    fill: stroke,
    'font-size': 11,
    'font-family': 'ui-monospace, monospace',
    'font-weight': 'bold'
  });
  text.textContent = label;
  els.chartOverlay.appendChild(text);
}

function renderOverlays() {
  clearOverlays();
  const overlays = state.tradePlan?.overlays;
  if (!overlays) return;

  const layers = getEnabledLayers();

  if (layers.has('sr') && Array.isArray(overlays.supportResistance)) {
    for (const item of overlays.supportResistance) {
      const color = item.kind === 'resistance' ? '#f97316' : '#38bdf8';
      drawLineOverlay(item.yPercent, color, `${item.label} ${item.price}`, false);
    }
  }

  if (layers.has('liquidity') && Array.isArray(overlays.liquidity)) {
    for (const item of overlays.liquidity) {
      drawLineOverlay(item.yPercent, '#facc15', `${item.label} ${item.price}`, true);
    }
  }

  if (layers.has('poi')) {
    for (const ob of overlays.orderBlocks || []) {
      const isBear = ob.kind === 'bearish';
      drawZoneOverlay(
        ob.yTopPercent,
        ob.yBottomPercent,
        isBear ? 'rgba(244, 63, 94, 0.16)' : 'rgba(56, 189, 248, 0.16)',
        isBear ? '#fb7185' : '#38bdf8',
        `${ob.label} (${ob.price})`
      );
    }
    for (const fvg of overlays.fvg || []) {
      drawZoneOverlay(
        fvg.yTopPercent,
        fvg.yBottomPercent,
        'rgba(168, 85, 247, 0.16)',
        '#c084fc',
        `${fvg.label} (${fvg.price})`
      );
    }
  }

  if (layers.has('trade')) {
    if (overlays.entry) {
      drawLineOverlay(overlays.entry.yPercent, '#60a5fa', `ENTRY: ${overlays.entry.price}`, false);
    }
    if (overlays.stopLoss) {
      drawLineOverlay(overlays.stopLoss.yPercent, '#fb7185', `SL: ${overlays.stopLoss.price}`, false);
    }
    for (const tp of overlays.takeProfits || []) {
      drawLineOverlay(tp.yPercent, '#34d399', `${tp.label}: ${tp.price}`, false);
    }
  }
}

for (const box of els.layerCheckboxes) {
  box.addEventListener('change', renderOverlays);
}

/* Agent Cards & Handoff Log */
function renderAgentsSkeleton() {
  els.agentsList.innerHTML = '';
  for (const agent of state.agents) {
    const details = document.createElement('details');
    details.className = 'agent-card';
    details.id = `agent-card-${agent.id}`;
    details.dataset.state = 'queued';

    const summary = document.createElement('summary');
    summary.className = 'agent-summary-row';
    summary.innerHTML = `
      <div class="agent-title-group">
        <span class="agent-num">${agent.index}</span>
        <div>
          <div class="agent-name">${escapeHtml(agent.name)}</div>
          <div class="agent-role">${escapeHtml(agent.role)}</div>
        </div>
      </div>
      <div class="agent-badges">
        <span class="badge-muted" data-role="status">Queued</span>
      </div>
    `;

    const body = document.createElement('div');
    body.className = 'agent-body';
    body.innerHTML = `<p data-role="summary">Waiting for pipeline turn. Backup peer: ${escapeHtml(agent.backupAgentId)}</p>`;

    details.append(summary, body);
    els.agentsList.appendChild(details);
  }
}

function updateAgentCard(agentId, { stateName, statusText, confidence, rescuedBy, result }) {
  const card = document.getElementById(`agent-card-${agentId}`);
  if (!card) return;
  card.dataset.state = stateName;

  const statusBadge = card.querySelector('[data-role="status"]');
  if (statusBadge) {
    statusBadge.textContent = statusText;
  }

  const badgesWrap = card.querySelector('.agent-badges');
  let confEl = badgesWrap.querySelector('[data-role="conf"]');
  if (confidence != null) {
    if (!confEl) {
      confEl = document.createElement('span');
      confEl.className = 'badge-muted';
      confEl.dataset.role = 'conf';
      badgesWrap.appendChild(confEl);
    }
    confEl.textContent = `${confidence}%`;
  }

  if (result) {
    const body = card.querySelector('.agent-body');
    const findingsHtml = (result.findings || [])
      .map((f) => `<li>• ${escapeHtml(f)}</li>`)
      .join('');
    const rescueBanner = rescuedBy
      ? `<p class="log-rescue">Peer Rescue Applied: ${escapeHtml(rescuedBy)}</p>`
      : '';
    body.innerHTML = `
      ${rescueBanner}
      <p><strong>Bias:</strong> ${escapeHtml(result.bias)} — ${escapeHtml(result.summary)}</p>
      ${findingsHtml ? `<ul class="agent-findings">${findingsHtml}</ul>` : ''}
      ${result.timing ? `<p><strong>Timing:</strong> ${escapeHtml(result.timing)}</p>` : ''}
    `;
  }
}

function appendLog(text, kind = '') {
  state.handoffLogs.push({ time: new Date().toLocaleTimeString(), text, kind });
  const li = document.createElement('li');
  if (kind) li.className = kind;
  li.textContent = `[${new Date().toLocaleTimeString()}] ${text}`;
  els.handoffLog.appendChild(li);
  els.handoffLog.scrollTop = els.handoffLog.scrollHeight;
}

function renderTradePlan(plan) {
  state.tradePlan = plan;
  els.tradePlanEmpty.hidden = true;
  els.tradePlanContent.hidden = false;

  els.planBiasPill.textContent = plan.bias;
  els.planBiasPill.className = `bias-pill ${
    plan.bias === 'Bullish' ? 'bias-bullish' : plan.bias === 'Bearish' ? 'bias-bearish' : ''
  }`;
  els.planActionText.textContent = plan.action;
  els.planGrade.textContent = plan.grade;
  els.planScoreText.textContent = `${plan.confluenceScore} / 100`;
  els.planScoreFill.style.inlineSize = `${plan.confluenceScore}%`;

  els.planEntry.textContent = plan.entryZone;
  els.planSl.textContent = plan.stopLoss;
  els.planTps.textContent = `${plan.tp1} / ${plan.tp2}`;
  els.planRr.textContent = plan.riskReward;

  els.planTiming.textContent = plan.timingTrigger;
  els.planSession.textContent = `Session Window: ${plan.sessionAdvice}`;
  els.planInvalidation.textContent = `Invalidation: ${plan.invalidation}`;

  els.planChecklist.innerHTML = (plan.checklist || [])
    .map(
      (item) =>
        `<li><span>${item.passed ? '✔' : '✖'}</span><span>${escapeHtml(item.label)}</span></li>`
    )
    .join('');

  els.copyPlanBtn.disabled = false;
  els.exportJsonBtn.disabled = false;
  renderOverlays();
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/* Streaming Analysis via POST SSE */
async function runAnalysis() {
  if (state.isRunning) return;

  const demo = isDemoActive();
  if (!demo && !state.imageBase64) {
    els.statusMessage.textContent = 'Please drop, paste, or load a chart image first.';
    return;
  }

  if (demo && !state.imageBase64) {
    generateSampleChart();
  }

  state.isRunning = true;
  state.agentOutputs = {};
  state.handoffLogs = [];
  state.tradePlan = null;
  els.handoffLog.innerHTML = '';
  els.tradePlanEmpty.hidden = false;
  els.tradePlanContent.hidden = true;
  els.copyPlanBtn.disabled = true;
  els.exportJsonBtn.disabled = true;
  els.analyzeBtn.disabled = true;
  els.statusMessage.className = 'status-message';
  els.rescueCounter.textContent = '0 Peer Rescues';
  els.pipelineProgress.textContent = `0 / ${state.agents.length} Ready`;
  renderAgentsSkeleton();
  clearOverlays();

  let completedCount = 0;
  let rescueCount = 0;

  try {
    const headers = { 'Content-Type': 'application/json' };
    if (state.settings.apiKey) {
      headers['x-gemini-api-key'] = state.settings.apiKey;
    }

    const res = await fetch('/api/analyze', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        imageBase64: state.imageBase64,
        mimeType: state.mimeType,
        pair: els.pairInput.value.trim(),
        timeframe: els.timeframeInput.value.trim(),
        style: els.styleSelect.value,
        primaryModel: state.settings.primaryModel,
        fallbackModel: state.settings.fallbackModel,
        executionMode: state.settings.executionMode || 'fast-3wave',
        demoMode: demo,
        simulateFailureAgentId: demo && els.simulateFailureCheckbox.checked ? 'poi-finder' : ''
      })
    });

    if (!res.ok) {
      const errJson = await res.json().catch(() => ({}));
      throw new Error(errJson.error || `Server error ${res.status}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const chunks = buffer.split('\n\n');
      buffer = chunks.pop() || '';

      for (const chunk of chunks) {
        const lines = chunk.split('\n');
        let eventName = 'message';
        let dataLine = '';
        for (const line of lines) {
          if (line.startsWith('event:')) eventName = line.slice(6).trim();
          if (line.startsWith('data:')) dataLine += line.slice(5).trim();
        }
        if (!dataLine) continue;
        const payload = JSON.parse(dataLine);

        if (eventName === 'pipeline_start') {
          els.statusMessage.textContent = `Running 10-agent SMC pipeline (${payload.mode.toUpperCase()})...`;
          appendLog(`Pipeline started (${payload.mode} mode, primary=${payload.primaryModel}).`);
        } else if (eventName === 'agent_start') {
          updateAgentCard(payload.agentId, {
            stateName: 'running',
            statusText: 'Analyzing...'
          });
          appendLog(`Agent #${payload.index} (${payload.name}) started.`);
        } else if (eventName === 'agent_fallback') {
          rescueCount += 1;
          els.rescueCounter.textContent = `${rescueCount} Peer Rescue${rescueCount === 1 ? '' : 's'}`;
          updateAgentCard(payload.agentId, {
            stateName: 'rescued',
            statusText: `Rescuing (${payload.backupAgentName})...`
          });
          appendLog(
            `FALLBACK: Agent #${payload.index} failed (${payload.reason}) -> Handed off to Peer Backup ${payload.backupAgentName} (${payload.escalationModel}).`,
            'log-rescue'
          );
        } else if (eventName === 'agent_complete') {
          completedCount += 1;
          els.pipelineProgress.textContent = `${completedCount} / ${state.agents.length} Complete`;
          state.agentOutputs[payload.agentId] = payload;
          const isRescued = payload.tier !== 'primary';
          updateAgentCard(payload.agentId, {
            stateName: isRescued ? 'rescued' : 'complete',
            statusText: isRescued ? `Rescued (${payload.tier})` : 'Complete',
            confidence: payload.result.confidence,
            rescuedBy: payload.rescuedBy,
            result: payload.result
          });
          appendLog(
            `Agent #${payload.index} (${payload.name}) finished [${payload.result.bias}, ${payload.result.confidence}%].`,
            isRescued ? 'log-rescue' : 'log-complete'
          );
        } else if (eventName === 'pipeline_complete') {
          renderTradePlan(payload.tradePlan);
          if (payload.lastApiError && payload.rescueCount >= 5) {
            els.statusMessage.textContent = `Warning: Live Gemini calls failed (${payload.lastApiError}). Open API & Models -> Test API Key to verify your key/quota.`;
            els.statusMessage.className = 'status-message status-error';
          } else {
            els.statusMessage.textContent = `Completed all 10 agents (${payload.rescueCount} peer rescue${payload.rescueCount === 1 ? '' : 's'}).`;
            els.statusMessage.className = 'status-message';
          }
          appendLog(
            `VERDICT READY: ${payload.tradePlan.action} | Grade ${payload.tradePlan.grade} (${payload.tradePlan.confluenceScore}/100).`,
            'log-complete'
          );
        } else if (eventName === 'pipeline_error') {
          throw new Error(payload.message || 'Pipeline failed');
        }
      }
    }
  } catch (err) {
    els.statusMessage.textContent = `Error: ${err.message}`;
    appendLog(`ERROR: ${err.message}`, 'log-rescue');
  } finally {
    state.isRunning = false;
    els.analyzeBtn.disabled = false;
  }
}

els.analyzeBtn.addEventListener('click', runAnalysis);

els.copyPlanBtn.addEventListener('click', async () => {
  if (!state.tradePlan) return;
  const p = state.tradePlan;
  const summary = [
    `SMC-10 Verdict: ${p.action} | Bias: ${p.bias} | Grade: ${p.grade} (${p.confluenceScore}/100)`,
    `Entry Zone: ${p.entryZone}`,
    `Stop Loss: ${p.stopLoss}`,
    `TP1: ${p.tp1} | TP2: ${p.tp2} | TP3: ${p.tp3}`,
    `R:R: ${p.riskReward}`,
    `Timing Trigger: ${p.timingTrigger}`,
    `Invalidation: ${p.invalidation}`
  ].join('\n');
  await navigator.clipboard.writeText(summary);
  els.statusMessage.textContent = 'Trade plan copied to clipboard.';
});

els.exportJsonBtn.addEventListener('click', () => {
  if (!state.tradePlan) return;
  const blob = new Blob(
    [
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          context: {
            pair: els.pairInput.value.trim(),
            timeframe: els.timeframeInput.value.trim(),
            style: els.styleSelect.value
          },
          tradePlan: state.tradePlan,
          agents: state.agentOutputs,
          handoffLogs: state.handoffLogs
        },
        null,
        2
      )
    ],
    { type: 'application/json' }
  );
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `smc10-trade-plan-${Date.now()}.json`;
  a.click();
  URL.revokeObjectURL(url);
});

async function init() {
  try {
    const [healthRes, agentsRes] = await Promise.all([
      fetch('/api/health'),
      fetch('/api/agents')
    ]);
    const health = await healthRes.json();
    const agentsData = await agentsRes.json();
    serverHasKey = Boolean(health.hasServerApiKey);
    state.agents = agentsData.agents || [];
    els.pipelineProgress.textContent = `0 / ${state.agents.length} Ready`;
    renderAgentsSkeleton();
    syncModeBadge();
  } catch (err) {
    els.statusMessage.textContent = `Failed to connect to local server: ${err.message}`;
  }
}

init();
