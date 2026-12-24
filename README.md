# StrataDesk — IT Support Diagnostic Help Desk

StrataDesk is a zero-dependency IT support diagnostic help desk designed to diagnose issues faster and raise **first-contact resolution (FCR) success likelihood**.

**Live Demo:** https://jnthnbart34.github.io/strata_desk-IT-Support/

## Why It Increases Resolution Success

1. **Smart Symptom & Error-Code Triage** — Matches plain-English descriptions and exact codes (e.g., `DNS_PROBE_FINISHED_NXDOMAIN`, `AADSTS50076`, `NDR 550`, `169.254`, `BSOD`) to the right diagnostic category automatically.
2. **Bayesian Root-Cause Ranking** — Updates hypothesis probabilities in real time as checks are marked **Pass** or **Fail**, showing clear evidence explanations for why each cause rose or dropped.
3. **Information-Gain Check Ordering** — Recommends the next fastest, highest-leverage diagnostic check (by Shannon entropy reduction adjusted for duration) so technicians stop guessing and isolate the root cause in fewer steps.
4. **OS-Aware Copyable Commands** — Every check and fix includes ready-to-run commands tailored to **Windows**, **macOS**, and **Linux**.
5. **Explainable Success Likelihood Score** — Combines top-cause confidence, uncertainty reduction, historical fix rate, and context completeness with a concrete coaching tip on the next best move.
6. **Local Learning Loop** — Resolving or escalating cases updates Laplace-smoothed fix success rates in `localStorage` so proven fixes in your environment naturally rank higher.
7. **High-Context Escalation Packets** — Generates one-click **Markdown** or **JSON** Tier 2/3 handoff packets with ITIL Impact × Urgency SLA priority, environment context, completed checks, and recommended next actions.

## Covered Categories (8 Categories · 32 Root-Cause Runbooks)

- Network & Wi-Fi
- VPN & Remote Access
- Identity, SSO & MFA
- Email & M365
- Hardware & Peripherals
- OS & Performance
- Software & Crashes
- Security & Phishing

## Run Locally

No build step or external dependencies required:

```bash
npm start
# or
python3 -m http.server 8080
```

Then open `http://localhost:8080`.

## Run Automated Tests

Uses Node's built-in test runner (`node:test`) to verify syntax, knowledge-base graph integrity, Bayesian updates, entropy reduction, SLA matrix calculations, escalation packet generation, and metrics:

```bash
npm test
npm run check
```

## Deploy

Because StrataDesk is pure static HTML/CSS/ES modules, it deploys cleanly to GitHub Pages, Firebase Hosting, Netlify, or Cloudflare Pages with zero bundling needed.
