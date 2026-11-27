# FlagLens — Standalone Control Tower, IDE Lens, Type-Safe Codegen & Canary Watchdog for Open-Source Flagsmith

> **Toggle Wars: The Flagsmith Experimentation Hackathon** — **Track 3: Build on Open Source Flagsmith**

FlagLens turns Open-Source Flagsmith from a browser dashboard into a **complete developer ecosystem**: a standalone **Control Tower Web Console**, a **VS Code / Antigravity IDE Extension**, a **Type-Safe Codegen & AST Reaper CLI**, and a **Canary Watchdog** that automatically rolls back crashing feature flags in real time.

---

## Architecture

```
┌────────────────────────────────────────────────────────────────────────────┐
│                              FLAGLENS SUITE                                │
├──────────────────┬──────────────────┬──────────────────┬───────────────────┤
│ 1. Control Tower │ 2. VS Code Ext   │ 3. TypeSafe CLI  │ 4. Canary Guard   │
│ (flaglens ui)    │ (packages/vscode)│ (packages/cli)   │ (Auto-Rollback)   │
├──────────────────┼──────────────────┼──────────────────┼───────────────────┤
│ • Multi-Env Grid │ • Inline CodeLens│ • `generate` SDK │ • Telemetry API   │
│ • TS+Py Code Map │ • Live Hover Card│ • `reap` AST PRs │ • Error Threshold │
│ • Diff Studio    │ • Typo QuickFix  │ • `status` Audit │ • Auto-Kill Flag  │
│ • Live Watchdog  │ • Sidebar Toggle │ • `toggle` CLI   │ • Incident Log    │
└────────┬─────────┴────────┬─────────┴────────┬─────────┴─────────┬─────────┘
         └──────────────────┴──────────────────┴───────────────────┘
                                     ▼
                     ┌───────────────────────────────┐
                     │   @flaglens/core (API + AST)  │
                     │  • Cloud & Self-Hosted Docker │
                     │  • Versioning v2 + v1 Toggle  │
                     │  • TTL Cache + 429 Backoff    │
                     │  • TypeScript + Python Scan   │
                     └───────────────┬───────────────┘
                                     ▼
               Open-Source Self-Hosted (Docker) or Flagsmith Cloud
```

---

## Key Features

### 1. Standalone Control Tower (`npm run ui` → `http://localhost:4173`)
* **Multi-Env Flag Matrix:** Toggle flags live across `Development` and `Production`, inspect JSON remote configs, and visualize multivariate splits (`50% classic / 50% cards_v2`).
* **Multi-Language Codebase Map:** AST-scans **TypeScript/React** (`examples/demo-app/src/App.tsx`) and **Python** (`examples/python-service/billing.py`) to map every file and line number back to Flagsmith.
* **AST Reaper Studio:** Preview surgical red/green diffs for dead flag branches right in your browser and apply cleanup or commit a branch in one click.
* **Canary Watchdog & Auto-Rollback:** Listens to runtime telemetry (`POST /api/telemetry`). If a flagged rollout triggers an error spike above threshold, FlagLens **automatically toggles the flag OFF in Flagsmith** and logs the incident.

### 2. FlagLens VS Code / Antigravity IDE Extension (`packages/vscode-ext`)
* Inline CodeLens environment badges + **Toggle in Development** + **Prune Flag** actions.
* Rich hover cards with JSON remote config & split percentages.
* Levenshtein typo diagnostics (`"Did you mean dark_mode_beta?"`) with one-click Quick Fix.
* Dedicated **FlagLens Explorer** sidebar tree view.

### 3. Type-Safe Codegen & AST Reaper CLI (`packages/cli`)
* `flaglens generate` — Infers strict TypeScript interfaces for JSON Remote Config and literal unions for Multivariate flags.
* `flaglens reap` — Surgical Babel AST span replacement (unwraps `if/else`, ternary, and JSX `&&` without touching unrelated formatting) + `--pr` automation.
* `flaglens status` / `flaglens toggle` — Terminal audit, Health Score, and quick toggling.

### 4. Self-Hosted Open-Source Ready
* Includes [docker-compose.yml](file:///d:/Placement/Project/Toggle_War/docker-compose.yml) to spin up open-source Flagsmith locally on `http://localhost:8000` in one command.
* Includes [.github/workflows/flaglens-ci.yml](file:///d:/Placement/Project/Toggle_War/.github/workflows/flaglens-ci.yml) for automated Flag Health checks in CI.

---

## Quick Start

### Option A: Self-Hosted Open-Source Flagsmith (Docker)
```bash
docker compose up -d
# Create an account at http://localhost:8000, grab your Org API Key & Project ID,
# and set FLAGSMITH_BASE_URL=http://localhost:8000/api/v1 in .env
```

### Option B: Flagsmith Cloud
```bash
cp .env.example .env
# Fill in FLAGSMITH_API_KEY, FLAGSMITH_PROJECT_ID, and Environment Keys
```

### Install, Build & Test
```bash
npm install
npm run build
npm test
```

### Run Everything Live (Side-by-Side Demo)
1. **Start FlagLens Control Tower (`http://localhost:4173`):**
   ```bash
   npm run ui
   ```
2. **Start Live Storefront Demo (`http://localhost:5173`):**
   ```bash
   npm run demo
   ```
3. **Launch VS Code / Antigravity Extension:** Open this folder and press **`F5`** (`Run FlagLens VS Code Extension`).
