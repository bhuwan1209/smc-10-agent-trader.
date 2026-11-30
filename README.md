# SMC-10 Trading Desk — 10-Agent Self-Healing Chart Analyzer

An institutional Smart Money Concepts (SMC/ICT) + Price Action trading chart analyzer built with zero external npm dependencies (Node.js native HTTP + Fetch + Server-Sent Events) and powered by Gemini Vision.

## Quick Start

1. **Start the server:**
   ```powershell
   cd c:\Users\nnbsuppliers\Downloads\smc-10-agent-trader
   node server.mjs
   ```
2. **Open the web app:**
   Navigate to `http://localhost:3456`.
3. **Choose your mode:**
   - **Demo Mode (No API key required):** Click **Load Sample Chart** and then **Run 10-Agent Analysis**. Watch all 10 agents stream live, including simulated Tier-1 uncertainty on Agent #5 (`poi-finder`) being automatically rescued by its Peer Backup Agent (`support-resistance`).
   - **Live Gemini Vision Mode:** Click **API & Models** in the top bar, paste your Google AI Studio Gemini API key (stored only in browser `localStorage`, or set `GEMINI_API_KEY` in a `.env` file), and upload, drag-and-drop, or `Ctrl+V` paste any TradingView/MT4/MT5 chart screenshot.

## The 10-Agent SMC/ICT Pipeline & Self-Healing Fallback

If any specialist agent fails, returns malformed output, or reports low confidence (`< 45%` / `uncertain`), the orchestrator executes a 3-tier recovery protocol so the pipeline **always finishes at Agent 10**:

1. **Tier 1 (Primary Specialist):** Runs the agent on `gemini-2.5-flash` (configurable).
2. **Tier 2 (Peer Rescue + Model Escalation):** Automatically delegates the failed agent's assignment to its mapped peer specialist on `gemini-2.5-pro` (then `gemini-2.0-flash`) with verified context from prior agents.
3. **Tier 3 (Consensus Recovery):** Synthesizes a conservative fallback state from prior verified agents if both vision tiers fail, clearly flagged in the UI.

| # | Agent | Focus | Peer Backup |
|---|---|---|---|
| 1 | `chart-reader` | Asset, Timeframe & Axis Extraction | `market-structure` |
| 2 | `market-structure` | HH/HL, LH/LL, BOS & CHoCH / MSS | `pattern-analyst` |
| 3 | `support-resistance` | Horizontal S/R, S/R Flips & Round Numbers | `poi-finder` |
| 4 | `liquidity-hunter` | BSL, SSL, EQH/EQL & Stop-Hunt Sweeps | `market-structure` |
| 5 | `poi-finder` | Order Blocks, Fair Value Gaps (FVG) & Breakers | `support-resistance` |
| 6 | `pattern-analyst` | Chart Formations & Reversal Candlesticks | `market-structure` |
| 7 | `ote-fibonacci` | Dealing Range, 50% Equilibrium & 0.618–0.786 OTE | `poi-finder` |
| 8 | `entry-timing` | Exact Entry Trigger, Killzone & Enter vs Wait | `confluence-judge` |
| 9 | `risk-architect` | Structural SL, TP1/TP2/TP3 & >= 1:2 R:R Gate | `entry-timing` |
| 10 | `confluence-judge` | Weighted Confluence Score (0–100), Grade & Overlays | `risk-architect` |
