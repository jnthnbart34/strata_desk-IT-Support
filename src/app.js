/**
 * StrataDesk UI Controller.
 * Connects the Bayesian diagnostic engine, ticket queue, runbooks browser,
 * escalation packet generator, and local learning loop into a responsive workbench.
 */

import {
  CATEGORIES,
  OS_OPTIONS,
  SCOPE_OPTIONS,
  CHANGE_OPTIONS,
  IMPACT_OPTIONS,
  URGENCY_OPTIONS,
  getCategoryById,
} from './data.js';
import {
  inferCategories,
  evaluateDiagnosis,
  calculateSla,
  buildEscalationPacket,
  computeMetrics,
} from './engine.js';
import {
  loadState,
  saveState,
  resetState,
  exportStateJson,
  importStateJson,
} from './storage.js';

const state = loadState();

let currentView = 'diagnose';
let ticketFilter = 'all';
let ticketSearch = '';
let runbookSearch = '';
let runbookCategory = 'all';
let expandedHypotheses = new Set();
let packetFormat = 'markdown';
let toastTimer = null;

function createSession(overrides = {}) {
  return {
    categoryId: overrides.categoryId || 'network',
    autoDetect: overrides.autoDetect !== undefined ? overrides.autoDetect : true,
    symptom: overrides.symptom || '',
    errorCode: overrides.errorCode || '',
    os: overrides.os || state.preferences.defaultOs || 'windows',
    scope: overrides.scope || 'single',
    recentChange: overrides.recentChange || 'none',
    impact: overrides.impact || 'medium',
    urgency: overrides.urgency || 'medium',
    reporter: overrides.reporter || '',
    notes: overrides.notes || '',
    checkResults: overrides.checkResults ? { ...overrides.checkResults } : {},
    startedAt: Date.now(),
    ticketId: overrides.ticketId || null,
  };
}

let session = createSession();

function esc(value = '') {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatInlineCode(value = '') {
  return esc(value).replace(/`([^`]+)`/g, '<code class="inline-code">$1</code>');
}

function showToast(message) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = message;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.add('hidden');
  }, 2400);
}

async function copyText(text, label = 'Copied to clipboard') {
  try {
    await navigator.clipboard.writeText(text);
    showToast(label);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
      showToast(label);
    } catch {
      showToast('Select text manually to copy');
    }
    ta.remove();
  }
}

function downloadFile(filename, content, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function slaBadgeClass(color) {
  if (color === 'danger') return 'badge-danger';
  if (color === 'warning') return 'badge-warning';
  if (color === 'info') return 'badge-info';
  return 'badge-neutral';
}

function statusBadge(status) {
  if (status === 'resolved') return '<span class="badge badge-success">Resolved</span>';
  if (status === 'escalated') return '<span class="badge badge-warning">Escalated</span>';
  return '<span class="badge badge-primary">Open</span>';
}

function updateHeader() {
  const openCount = state.tickets.filter((t) => t.status === 'open').length;
  const countEl = document.getElementById('nav-ticket-count');
  if (countEl) countEl.textContent = String(openCount);

  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === currentView);
  });

  const osSelect = document.getElementById('global-os');
  if (osSelect) osSelect.value = session.os;
}

function getCurrentDiagnosis() {
  return evaluateDiagnosis(
    session.categoryId,
    {
      symptom: session.symptom,
      errorCode: session.errorCode,
      os: session.os,
      scope: session.scope,
      recentChange: session.recentChange,
    },
    session.checkResults,
    state.learningStats,
  );
}

function renderDiagnoseShell() {
  const main = document.getElementById('app-main');
  const inferred = inferCategories(session.symptom, session.errorCode);
  const topMatch = inferred[0];
  const sla = calculateSla(session.impact, session.urgency);

  main.innerHTML = `
    <section class="card card-pad" aria-label="Case intake and symptom matcher">
      <div class="intake-row-top">
        <div class="field">
          <label class="field-label" for="input-symptom">Describe the symptom or paste what the user reported</label>
          <input
            id="input-symptom"
            class="input symptom-input"
            type="text"
            placeholder='e.g. "Wi-Fi connected but getting DNS_PROBE_FINISHED_NXDOMAIN after OS update"'
            value="${esc(session.symptom)}"
          />
        </div>
        <div class="field" style="min-width: 185px;">
          <label class="field-label" for="input-error-code">Error code (optional)</label>
          <input
            id="input-error-code"
            class="input"
            type="text"
            placeholder="e.g. AADSTS50076, 550"
            value="${esc(session.errorCode)}"
          />
        </div>
      </div>

      <div class="context-grid">
        <div class="field">
          <label class="field-label" for="ctx-os">Device OS</label>
          <select id="ctx-os" class="select">
            ${OS_OPTIONS.map((o) => `<option value="${o.id}" ${session.os === o.id ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label class="field-label" for="ctx-scope">Scope</label>
          <select id="ctx-scope" class="select">
            ${SCOPE_OPTIONS.map((o) => `<option value="${o.id}" ${session.scope === o.id ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label class="field-label" for="ctx-change">Recent change</label>
          <select id="ctx-change" class="select">
            ${CHANGE_OPTIONS.map((o) => `<option value="${o.id}" ${session.recentChange === o.id ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label class="field-label" for="ctx-impact">Business impact</label>
          <select id="ctx-impact" class="select">
            ${IMPACT_OPTIONS.map((o) => `<option value="${o.id}" ${session.impact === o.id ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label class="field-label" for="ctx-urgency">Urgency</label>
          <select id="ctx-urgency" class="select">
            ${URGENCY_OPTIONS.map((o) => `<option value="${o.id}" ${session.urgency === o.id ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}
          </select>
        </div>
      </div>

      <div id="intake-match-bar" class="match-bar">
        ${renderMatchBarHtml(inferred, topMatch, sla)}
      </div>

      <div class="cat-strip" role="tablist" aria-label="Issue categories">
        ${CATEGORIES.map((cat) => {
          const hit = inferred.find((x) => x.categoryId === cat.id);
          const isMatch = hit && hit.score > 1.5;
          return `
            <button
              type="button"
              role="tab"
              aria-selected="${session.categoryId === cat.id}"
              class="cat-pill ${session.categoryId === cat.id ? 'active' : ''}"
              data-cat-id="${cat.id}"
            >
              ${isMatch ? '<span class="match-dot" title="Matches your symptom description"></span>' : ''}
              ${esc(cat.shortName)}
            </button>
          `;
        }).join('')}
      </div>
    </section>

    <div id="diagnose-workbench" class="workbench"></div>
  `;

  bindIntakeEvents();
  renderDiagnoseWorkbench();
}

function renderMatchBarHtml(inferred, topMatch, sla) {
  const matchInfo =
    topMatch && topMatch.score > 0
      ? `<span>Best match: <strong>${esc(topMatch.name)}</strong> (${topMatch.matchPercent}% signal)</span>
         ${topMatch.matchedTerms.map((t) => `<span class="badge badge-primary">${esc(t)}</span>`).join('')}`
      : `<span class="section-meta">Tip: Enter symptoms above for automatic category matching, or pick a category below.</span>`;

  return `
    <div class="match-chips">${matchInfo}</div>
    <div class="match-chips">
      <span class="badge ${slaBadgeClass(sla.color)}">${sla.priority} ${sla.label}</span>
      <span class="section-meta">SLA: ${sla.response} resp / ${sla.target} target</span>
    </div>
  `;
}

function renderDiagnoseWorkbench() {
  const container = document.getElementById('diagnose-workbench');
  if (!container) return;

  const diagnosis = getCurrentDiagnosis();
  const topHyp = diagnosis.rankedHypotheses[0];
  const scoreClass =
    diagnosis.successLikelihood >= 80
      ? 'high'
      : diagnosis.successLikelihood >= 60
        ? 'moderate'
        : 'low';
  const scoreBadgeClass =
    diagnosis.successLikelihood >= 80
      ? 'badge-success'
      : diagnosis.successLikelihood >= 60
        ? 'badge-warning'
        : 'badge-primary';

  // Ensure the current top hypothesis starts expanded for fast action
  if (topHyp && expandedHypotheses.size === 0) {
    expandedHypotheses.add(topHyp.id);
  }

  const unrunRanked = diagnosis.nextChecks;
  const completedChecks = diagnosis.category.checks.filter((check) => {
    const status = session.checkResults[check.id]?.status;
    return status && status !== 'pending';
  });

  const renderCheckCard = (check, opts = {}) => {
    const entry = session.checkResults[check.id] || { status: 'pending', note: '' };
    const cmd = check.commands[session.os] || check.commands.windows;
    const stateClass =
      entry.status === 'pass'
        ? 'done-pass'
        : entry.status === 'fail'
          ? 'done-fail'
          : opts.recommended
            ? 'recommended'
            : '';

    return `
      <article class="check-card ${stateClass}" data-check-id="${check.id}">
        <div class="check-head">
          <div>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:3px;">
              ${opts.recommended ? '<span class="badge badge-primary">Recommended Next</span>' : ''}
              ${opts.infoGainPct ? `<span class="badge badge-neutral">~${Math.max(opts.infoGainPct, 8)}% info gain</span>` : ''}
              <span class="badge badge-neutral">~${check.durationSec}s</span>
            </div>
            <h4 class="check-title">${esc(check.title)}</h4>
            <p class="check-desc">${esc(check.instruction)}</p>
            <div class="check-expected"><strong>Expected:</strong> ${esc(check.expectedResult)}</div>
          </div>
        </div>

        <div class="cmd-box">
          <code class="cmd-code">${esc(cmd)}</code>
          <button type="button" class="btn btn-secondary btn-sm" data-copy-cmd="${esc(cmd)}">Copy</button>
        </div>

        <div class="check-actions">
          <button type="button" class="status-btn pass ${entry.status === 'pass' ? 'selected' : ''}" data-set-check="${check.id}" data-status="pass">✓ Pass</button>
          <button type="button" class="status-btn fail ${entry.status === 'fail' ? 'selected' : ''}" data-set-check="${check.id}" data-status="fail">✕ Fail</button>
          <button type="button" class="status-btn skip ${entry.status === 'skip' ? 'selected' : ''}" data-set-check="${check.id}" data-status="skip">Skip</button>
          ${entry.status !== 'pending' ? `<button type="button" class="btn btn-ghost btn-sm" data-set-check="${check.id}" data-status="pending">Undo</button>` : ''}
        </div>

        ${
          entry.status !== 'pending'
            ? `<input
                 type="text"
                 class="input check-note-input"
                 placeholder="Add observed output or note (included in escalation packet)..."
                 value="${esc(entry.note || '')}"
                 data-check-note="${check.id}"
               />`
            : ''
        }
      </article>
    `;
  };

  container.innerHTML = `
    <div class="stack">
      <section class="card card-pad">
        <div class="section-header">
          <div>
            <h2 class="section-title">Guided Diagnostic Checks</h2>
            <div class="section-meta">
              ${esc(diagnosis.category.name)} · Ordered by highest expected information gain
            </div>
          </div>
          <span class="badge badge-neutral">${diagnosis.completedChecks}/${diagnosis.totalChecks} run</span>
        </div>

        <div class="stack">
          ${
            unrunRanked.length > 0
              ? unrunRanked
                  .map((item, idx) =>
                    renderCheckCard(item.check, {
                      recommended: idx === 0,
                      infoGainPct: item.infoGainPct,
                    }),
                  )
                  .join('')
              : `<div class="coaching-box" style="margin-top:0;">
                   All checks in this runbook are completed. Apply the fix steps for the top-ranked cause or generate an escalation packet if unresolved.
                 </div>`
          }

          ${
            completedChecks.length > 0
              ? `
                <div style="margin-top:6px;">
                  <div class="section-meta" style="font-weight:600;margin-bottom:8px;">Completed Checks (${completedChecks.length})</div>
                  <div class="stack">
                    ${completedChecks.map((c) => renderCheckCard(c)).join('')}
                  </div>
                </div>
              `
              : ''
          }
        </div>
      </section>

      <section class="card card-pad">
        <div class="section-header" style="margin-bottom:8px;">
          <h2 class="section-title">Case Details & Resolution Notes</h2>
          <span class="section-meta">Saved with ticket & escalation packet</span>
        </div>
        <div style="display:grid;grid-template-columns:1fr;gap:10px;">
          <div class="field">
            <label class="field-label" for="case-reporter">Affected user / reporter</label>
            <input id="case-reporter" class="input" type="text" placeholder="e.g. Jordan Rivera" value="${esc(session.reporter)}" />
          </div>
          <div class="field">
            <label class="field-label" for="case-notes">Technician notes / exact output</label>
            <textarea id="case-notes" class="textarea" placeholder="Paste key command output, workaround tried, or user confirmation...">${esc(session.notes)}</textarea>
          </div>
        </div>
      </section>
    </div>

    <div class="stack">
      <section class="card card-pad">
        <div class="score-top">
          <div>
            <div class="section-meta" style="font-weight:600;">Resolution Success Likelihood</div>
            <div class="score-number-wrap" style="margin-top:4px;">
              <span class="score-number">${diagnosis.successLikelihood}%</span>
              <span class="score-label">estimated FCR odds</span>
            </div>
          </div>
          <span class="badge ${scoreBadgeClass}">${diagnosis.confidenceBand} Confidence</span>
        </div>

        <div class="progress-track" aria-label="Success likelihood bar">
          <div class="progress-fill ${scoreClass}" style="width:${diagnosis.successLikelihood}%"></div>
        </div>

        <div class="score-stats">
          <div class="mini-stat">
            <div class="mini-stat-value">${topHyp?.confidencePct || 0}%</div>
            <div class="mini-stat-label">Top Cause Odds</div>
          </div>
          <div class="mini-stat">
            <div class="mini-stat-value">${diagnosis.uncertaintyReductionPct}%</div>
            <div class="mini-stat-label">Uncertainty Cut</div>
          </div>
          <div class="mini-stat">
            <div class="mini-stat-value">${topHyp?.stats.percent || 0}%</div>
            <div class="mini-stat-label">Historical Fix Rate</div>
          </div>
        </div>

        <div class="coaching-box ${diagnosis.shouldEscalate ? 'warn' : ''}">
          <strong>${diagnosis.shouldEscalate ? 'Escalation Signal:' : 'Next Best Move:'}</strong>
          ${
            diagnosis.shouldEscalate
              ? `This case looks like a candidate for ${esc(topHyp?.escalationTeam || diagnosis.category.escalationTeam)}. Generate the handoff packet so Tier 2 starts with full evidence.`
              : esc(diagnosis.coachingTip)
          }
        </div>

        <div class="action-bar" style="margin-top:14px;">
          <button id="btn-save-open" type="button" class="btn btn-secondary btn-sm">Save Open Ticket</button>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button id="btn-escalate" type="button" class="btn btn-danger-outline btn-sm">Escalation Packet</button>
            <button id="btn-resolve-top" type="button" class="btn btn-success btn-sm">✓ Resolve Case</button>
          </div>
        </div>
      </section>

      <section class="card card-pad">
        <div class="section-header">
          <div>
            <h2 class="section-title">Ranked Root Causes</h2>
            <div class="section-meta">Live Bayesian probabilities · updates as checks complete</div>
          </div>
        </div>

        <div class="stack">
          ${diagnosis.rankedHypotheses
            .map((hyp, index) => {
              const isExpanded = expandedHypotheses.has(hyp.id);
              const cmd = hyp.commands[session.os] || hyp.commands.windows;
              return `
                <article class="hyp-card ${index === 0 ? 'top' : ''}">
                  <div class="hyp-head">
                    <div style="min-width:0;">
                      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:3px;">
                        ${index === 0 ? '<span class="badge badge-primary">#1 Most Likely</span>' : `<span class="badge badge-neutral">#${index + 1}</span>`}
                        <span class="badge badge-neutral">${hyp.stats.percent}% fix rate</span>
                        <span class="badge badge-neutral">~${hyp.estimatedMinutes} min</span>
                      </div>
                      <h3 class="hyp-title">${esc(hyp.title)}</h3>
                    </div>
                    <span class="hyp-pct">${hyp.confidencePct}%</span>
                  </div>

                  <div class="hyp-bar">
                    <div class="hyp-bar-fill ${index === 0 ? '' : 'muted'}" style="width:${Math.max(hyp.confidencePct, 3)}%"></div>
                  </div>

                  <p class="hyp-summary">${esc(hyp.summary)}</p>

                  ${
                    hyp.reasons.length
                      ? `<ul class="hyp-reasons">${hyp.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>`
                      : ''
                  }

                  <div class="hyp-footer">
                    <button type="button" class="btn btn-secondary btn-sm" data-toggle-hyp="${hyp.id}">
                      ${isExpanded ? 'Hide Fix Steps' : 'Show Fix Steps'}
                    </button>
                    <button type="button" class="btn btn-success btn-sm" data-resolve-hyp="${hyp.id}">
                      Fixed by this cause
                    </button>
                  </div>

                  ${
                    isExpanded
                      ? `
                        <div class="fix-panel">
                          <div class="field-label">Recommended Fix Steps (${esc(session.os.toUpperCase())})</div>
                          <ol class="fix-steps">
                            ${hyp.fixSteps.map((step) => `<li>${formatInlineCode(step)}</li>`).join('')}
                          </ol>
                          <div class="cmd-box">
                            <code class="cmd-code">${esc(cmd)}</code>
                            <button type="button" class="btn btn-secondary btn-sm" data-copy-cmd="${esc(cmd)}">Copy</button>
                          </div>
                          <div class="prevention-note"><strong>Prevention:</strong> ${esc(hyp.preventionTip)}</div>
                        </div>
                      `
                      : ''
                  }
                </article>
              `;
            })
            .join('')}
        </div>
      </section>
    </div>
  `;

  bindWorkbenchEvents(diagnosis);
}

function bindIntakeEvents() {
  const symptomInput = document.getElementById('input-symptom');
  const errorInput = document.getElementById('input-error-code');

  const handleTextChange = () => {
    session.symptom = symptomInput.value;
    session.errorCode = errorInput.value;

    const inferred = inferCategories(session.symptom, session.errorCode);
    const topMatch = inferred[0];
    if (session.autoDetect && topMatch && topMatch.score >= 2.0 && topMatch.categoryId !== session.categoryId) {
      session.categoryId = topMatch.categoryId;
      session.checkResults = {};
      expandedHypotheses.clear();
      document.querySelectorAll('.cat-pill').forEach((pill) => {
        const active = pill.dataset.catId === session.categoryId;
        pill.classList.toggle('active', active);
        pill.setAttribute('aria-selected', String(active));
      });
    }

    // Update match bar dots and chips without stealing focus
    const sla = calculateSla(session.impact, session.urgency);
    const bar = document.getElementById('intake-match-bar');
    if (bar) bar.innerHTML = renderMatchBarHtml(inferred, topMatch, sla);

    document.querySelectorAll('.cat-pill').forEach((pill) => {
      const hit = inferred.find((x) => x.categoryId === pill.dataset.catId);
      const existingDot = pill.querySelector('.match-dot');
      if (hit && hit.score > 1.5 && !existingDot) {
        const dot = document.createElement('span');
        dot.className = 'match-dot';
        pill.prepend(dot);
      } else if ((!hit || hit.score <= 1.5) && existingDot) {
        existingDot.remove();
      }
    });

    expandedHypotheses.clear();
    renderDiagnoseWorkbench();
  };

  symptomInput?.addEventListener('input', handleTextChange);
  errorInput?.addEventListener('input', handleTextChange);

  const ctxBindings = [
    ['ctx-os', 'os'],
    ['ctx-scope', 'scope'],
    ['ctx-change', 'recentChange'],
    ['ctx-impact', 'impact'],
    ['ctx-urgency', 'urgency'],
  ];
  for (const [id, key] of ctxBindings) {
    document.getElementById(id)?.addEventListener('change', (e) => {
      session[key] = e.target.value;
      if (key === 'os') {
        state.preferences.defaultOs = e.target.value;
        saveState(state);
        updateHeader();
      }
      const inferred = inferCategories(session.symptom, session.errorCode);
      const sla = calculateSla(session.impact, session.urgency);
      const bar = document.getElementById('intake-match-bar');
      if (bar) bar.innerHTML = renderMatchBarHtml(inferred, inferred[0], sla);
      renderDiagnoseWorkbench();
    });
  }

  document.querySelectorAll('.cat-pill').forEach((pill) => {
    pill.addEventListener('click', () => {
      const nextId = pill.dataset.catId;
      session.autoDetect = false;
      if (nextId !== session.categoryId) {
        session.categoryId = nextId;
        session.checkResults = {};
        expandedHypotheses.clear();
      }
      renderDiagnoseShell();
    });
  });
}

function bindWorkbenchEvents(diagnosis) {
  document.querySelectorAll('[data-copy-cmd]').forEach((btn) => {
    btn.addEventListener('click', () => {
      copyText(btn.dataset.copyCmd, 'Command copied');
    });
  });

  document.querySelectorAll('[data-set-check]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.setCheck;
      const status = btn.dataset.status;
      if (status === 'pending') {
        delete session.checkResults[id];
      } else {
        session.checkResults[id] = {
          status,
          note: session.checkResults[id]?.note || '',
        };
      }
      // Keep top hypothesis visible after Bayesian update
      expandedHypotheses.clear();
      renderDiagnoseWorkbench();
    });
  });

  document.querySelectorAll('[data-check-note]').forEach((input) => {
    input.addEventListener('input', (e) => {
      const id = input.dataset.checkNote;
      if (!session.checkResults[id]) session.checkResults[id] = { status: 'pass', note: '' };
      session.checkResults[id].note = e.target.value;
    });
  });

  document.querySelectorAll('[data-toggle-hyp]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.toggleHyp;
      if (expandedHypotheses.has(id)) expandedHypotheses.delete(id);
      else expandedHypotheses.add(id);
      renderDiagnoseWorkbench();
    });
  });

  document.querySelectorAll('[data-resolve-hyp]').forEach((btn) => {
    btn.addEventListener('click', () => {
      resolveCase(btn.dataset.resolveHyp);
    });
  });

  document.getElementById('case-reporter')?.addEventListener('input', (e) => {
    session.reporter = e.target.value;
  });

  document.getElementById('case-notes')?.addEventListener('input', (e) => {
    session.notes = e.target.value;
  });

  document.getElementById('btn-save-open')?.addEventListener('click', () => {
    recordTicket('open', diagnosis.rankedHypotheses[0]);
    showToast('Saved as open ticket');
    updateHeader();
  });

  document.getElementById('btn-resolve-top')?.addEventListener('click', () => {
    const top = diagnosis.rankedHypotheses[0];
    if (top) resolveCase(top.id);
  });

  document.getElementById('btn-escalate')?.addEventListener('click', () => {
    openEscalationModal(diagnosis);
  });
}

function recordTicket(status, chosenHyp) {
  const diagnosis = getCurrentDiagnosis();
  const sla = calculateSla(session.impact, session.urgency);
  const elapsedMin = Math.max(1, Math.round((Date.now() - session.startedAt) / 60000));
  const title =
    session.symptom.trim() ||
    `${diagnosis.category.shortName}: ${chosenHyp?.title || 'Diagnostic case'}`;

  let ticket = session.ticketId ? state.tickets.find((t) => t.id === session.ticketId) : null;
  if (ticket) {
    Object.assign(ticket, {
      title,
      categoryId: session.categoryId,
      status,
      priority: sla.priority,
      os: session.os,
      scope: session.scope,
      reporter: session.reporter || 'Unspecified',
      rootCauseId: chosenHyp?.id || '',
      rootCauseTitle: chosenHyp?.title || '',
      checksRun: diagnosis.completedChecks,
      successLikelihood: diagnosis.successLikelihood,
      durationMin: elapsedMin,
      resolvedAt: status === 'resolved' ? new Date().toISOString() : null,
      notes: session.notes,
    });
  } else {
    const id = `SD-${state.nextTicketNum++}`;
    ticket = {
      id,
      title,
      categoryId: session.categoryId,
      status,
      priority: sla.priority,
      os: session.os,
      scope: session.scope,
      reporter: session.reporter || 'Unspecified',
      rootCauseId: chosenHyp?.id || '',
      rootCauseTitle: chosenHyp?.title || '',
      checksRun: diagnosis.completedChecks,
      successLikelihood: diagnosis.successLikelihood,
      durationMin: elapsedMin,
      resolvedAt: status === 'resolved' ? new Date().toISOString() : null,
      notes: session.notes,
    };
    state.tickets.unshift(ticket);
    session.ticketId = id;
  }

  saveState(state);
  return ticket;
}

function resolveCase(hypId) {
  const diagnosis = getCurrentDiagnosis();
  const hyp = diagnosis.rankedHypotheses.find((h) => h.id === hypId) || diagnosis.rankedHypotheses[0];
  if (!hyp) return;

  // Teach local learning loop so proven fixes rank slightly higher next time
  if (!state.learningStats[hyp.id]) {
    state.learningStats[hyp.id] = { resolved: 0, attempts: 0 };
  }
  state.learningStats[hyp.id].resolved += 1;
  state.learningStats[hyp.id].attempts += 1;

  const ticket = recordTicket('resolved', hyp);
  updateHeader();
  showToast(`Resolved ${ticket.id} — fix rate updated`);

  session = createSession({ os: session.os });
  expandedHypotheses.clear();
  currentView = 'tickets';
  render();
}

function openEscalationModal(diagnosis) {
  const packet = buildEscalationPacket(session, diagnosis);
  packetFormat = 'markdown';

  const modalRoot = document.getElementById('modal-root');
  const titleEl = document.getElementById('modal-title');
  const subtitleEl = document.getElementById('modal-subtitle');
  const bodyEl = document.getElementById('modal-body');
  const footerEl = document.getElementById('modal-footer');

  titleEl.textContent = `Escalation Packet — ${packet.sla.priority} (${packet.sla.label})`;
  subtitleEl.textContent = `Target: ${diagnosis.rankedHypotheses[0]?.escalationTeam || diagnosis.category.escalationTeam} · Response ${packet.sla.response}`;

  const renderPacketBody = () => {
    const content =
      packetFormat === 'markdown' ? packet.markdown : JSON.stringify(packet.json, null, 2);
    bodyEl.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
        <div style="display:flex;gap:6px;">
          <button type="button" class="btn btn-sm ${packetFormat === 'markdown' ? 'btn-primary' : 'btn-secondary'}" data-fmt="markdown">Markdown</button>
          <button type="button" class="btn btn-sm ${packetFormat === 'json' ? 'btn-primary' : 'btn-secondary'}" data-fmt="json">JSON</button>
        </div>
        <span class="badge badge-neutral">${diagnosis.completedChecks}/${diagnosis.totalChecks} checks attached</span>
      </div>
      <pre class="packet-pre">${esc(content)}</pre>
    `;
    bodyEl.querySelectorAll('[data-fmt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        packetFormat = btn.dataset.fmt;
        renderPacketBody();
      });
    });
  };

  renderPacketBody();

  footerEl.innerHTML = `
    <button type="button" class="btn btn-secondary btn-sm" id="modal-download">Download</button>
    <button type="button" class="btn btn-secondary btn-sm" id="modal-copy">Copy Packet</button>
    <button type="button" class="btn btn-primary btn-sm" id="modal-save-esc">Save as Escalated Ticket</button>
  `;

  document.getElementById('modal-copy')?.addEventListener('click', () => {
    const content =
      packetFormat === 'markdown' ? packet.markdown : JSON.stringify(packet.json, null, 2);
    copyText(content, 'Escalation packet copied');
  });

  document.getElementById('modal-download')?.addEventListener('click', () => {
    const ext = packetFormat === 'markdown' ? 'md' : 'json';
    const content =
      packetFormat === 'markdown' ? packet.markdown : JSON.stringify(packet.json, null, 2);
    downloadFile(
      `stratadesk-escalation-${session.categoryId}.${ext}`,
      content,
      packetFormat === 'json' ? 'application/json' : 'text/markdown',
    );
    showToast(`Downloaded .${ext} packet`);
  });

  document.getElementById('modal-save-esc')?.addEventListener('click', () => {
    const top = diagnosis.rankedHypotheses[0];
    if (top) {
      if (!state.learningStats[top.id]) state.learningStats[top.id] = { resolved: 0, attempts: 0 };
      state.learningStats[top.id].attempts += 1;
    }
    const ticket = recordTicket('escalated', top);
    closeModal();
    updateHeader();
    showToast(`Escalated ticket ${ticket.id} saved`);
    currentView = 'tickets';
    render();
  });

  modalRoot.classList.remove('hidden');
}

function closeModal() {
  document.getElementById('modal-root')?.classList.add('hidden');
}

function renderTicketsView() {
  const main = document.getElementById('app-main');
  const query = ticketSearch.toLowerCase().trim();
  const filtered = state.tickets.filter((t) => {
    if (ticketFilter !== 'all' && t.status !== ticketFilter) return false;
    if (!query) return true;
    return `${t.id} ${t.title} ${t.reporter} ${t.rootCauseTitle}`.toLowerCase().includes(query);
  });

  main.innerHTML = `
    <section class="card card-pad">
      <div class="toolbar">
        <div class="toolbar-group">
          <input id="ticket-search" class="input" style="max-width:300px;" type="search" placeholder="Search ticket ID, user, issue..." value="${esc(ticketSearch)}" />
          <div style="display:flex;gap:5px;flex-wrap:wrap;">
            ${['all', 'open', 'resolved', 'escalated']
              .map(
                (f) => `
                  <button type="button" class="btn btn-sm ${ticketFilter === f ? 'btn-primary' : 'btn-secondary'}" data-tfilter="${f}">
                    ${f[0].toUpperCase() + f.slice(1)}
                  </button>
                `,
              )
              .join('')}
          </div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button id="btn-export-data" type="button" class="btn btn-secondary btn-sm">Export JSON</button>
          <label class="btn btn-secondary btn-sm" style="cursor:pointer;">
            Import JSON
            <input id="input-import-data" type="file" accept="application/json" hidden />
          </label>
          <button id="btn-reset-data" type="button" class="btn btn-ghost btn-sm">Reset Demo</button>
        </div>
      </div>
    </section>

    <section class="card" style="overflow:hidden;">
      ${
        filtered.length === 0
          ? `<div class="empty-state">No matching tickets found. Start a new diagnosis to create one.</div>`
          : `
            <div class="table-wrap">
              <table class="table">
                <thead>
                  <tr>
                    <th>ID</th>
                    <th>Issue & Root Cause</th>
                    <th>Priority</th>
                    <th>Status</th>
                    <th>Success</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  ${filtered
                    .map((t) => {
                      const cat = getCategoryById(t.categoryId);
                      const pClass =
                        t.priority === 'P1'
                          ? 'badge-danger'
                          : t.priority === 'P2'
                            ? 'badge-warning'
                            : t.priority === 'P3'
                              ? 'badge-info'
                              : 'badge-neutral';
                      return `
                        <tr>
                          <td>
                            <div class="ticket-id">${esc(t.id)}</div>
                            <div class="section-meta">${esc(cat.shortName)}</div>
                          </td>
                          <td style="max-width:420px;">
                            <div style="font-weight:600;color:var(--ink);">${esc(t.title)}</div>
                            <div class="section-meta">${esc(t.reporter)} · ${esc(t.os.toUpperCase())}${t.rootCauseTitle ? ` · ${esc(t.rootCauseTitle)}` : ''}</div>
                            ${t.notes ? `<div class="section-meta" style="margin-top:3px;">${esc(t.notes)}</div>` : ''}
                          </td>
                          <td><span class="badge ${pClass}">${esc(t.priority)}</span></td>
                          <td>${statusBadge(t.status)}</td>
                          <td>
                            <span style="font-weight:600;font-variant-numeric:tabular-nums;">${t.successLikelihood || 0}%</span>
                            <div class="section-meta">${t.checksRun || 0} ${(t.checksRun || 0) === 1 ? 'check' : 'checks'}</div>
                          </td>
                          <td>
                            <div style="display:flex;gap:6px;flex-wrap:wrap;">
                              <button type="button" class="btn btn-secondary btn-sm" data-resume-ticket="${esc(t.id)}">Diagnose</button>
                              ${
                                t.status !== 'resolved'
                                  ? `<button type="button" class="btn btn-success btn-sm" data-quick-resolve="${esc(t.id)}">Resolve</button>`
                                  : `<button type="button" class="btn btn-ghost btn-sm" data-reopen-ticket="${esc(t.id)}">Reopen</button>`
                              }
                            </div>
                          </td>
                        </tr>
                      `;
                    })
                    .join('')}
                </tbody>
              </table>
            </div>
          `
      }
    </section>
  `;

  document.getElementById('ticket-search')?.addEventListener('input', (e) => {
    ticketSearch = e.target.value;
    renderTicketsView();
    const el = document.getElementById('ticket-search');
    if (el) {
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }
  });

  document.querySelectorAll('[data-tfilter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ticketFilter = btn.dataset.tfilter;
      renderTicketsView();
    });
  });

  document.querySelectorAll('[data-resume-ticket]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const t = state.tickets.find((x) => x.id === btn.dataset.resumeTicket);
      if (!t) return;
      session = createSession({
        ticketId: t.id,
        categoryId: t.categoryId,
        autoDetect: false,
        symptom: t.title,
        os: t.os,
        scope: t.scope,
        reporter: t.reporter,
        notes: t.notes,
      });
      expandedHypotheses.clear();
      currentView = 'diagnose';
      render();
    });
  });

  document.querySelectorAll('[data-quick-resolve]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const t = state.tickets.find((x) => x.id === btn.dataset.quickResolve);
      if (!t) return;
      t.status = 'resolved';
      t.resolvedAt = new Date().toISOString();
      if (t.rootCauseId) {
        if (!state.learningStats[t.rootCauseId]) {
          state.learningStats[t.rootCauseId] = { resolved: 0, attempts: 0 };
        }
        state.learningStats[t.rootCauseId].resolved += 1;
        state.learningStats[t.rootCauseId].attempts += 1;
      }
      saveState(state);
      updateHeader();
      showToast(`Marked ${t.id} resolved`);
      renderTicketsView();
    });
  });

  document.querySelectorAll('[data-reopen-ticket]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const t = state.tickets.find((x) => x.id === btn.dataset.reopenTicket);
      if (!t) return;
      t.status = 'open';
      t.resolvedAt = null;
      saveState(state);
      updateHeader();
      showToast(`Reopened ${t.id}`);
      renderTicketsView();
    });
  });

  document.getElementById('btn-export-data')?.addEventListener('click', () => {
    downloadFile('stratadesk-backup.json', exportStateJson(state), 'application/json');
    showToast('Exported backup JSON');
  });

  document.getElementById('input-import-data')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const merged = importStateJson(text);
      Object.assign(state, merged);
      updateHeader();
      showToast('Imported workspace backup');
      renderTicketsView();
    } catch (err) {
      showToast(err.message || 'Failed to import JSON');
    }
  });

  document.getElementById('btn-reset-data')?.addEventListener('click', () => {
    const fresh = resetState();
    Object.assign(state, fresh);
    updateHeader();
    showToast('Reset to demo dataset');
    renderTicketsView();
  });
}

function renderRunbooksView() {
  const main = document.getElementById('app-main');
  const q = runbookSearch.toLowerCase().trim();

  const entries = [];
  for (const cat of CATEGORIES) {
    if (runbookCategory !== 'all' && cat.id !== runbookCategory) continue;
    for (const hyp of cat.hypotheses) {
      const hay = `${cat.name} ${hyp.title} ${hyp.summary} ${hyp.fixSteps.join(' ')} ${hyp.commands[session.os]}`.toLowerCase();
      if (q && !hay.includes(q)) continue;
      entries.push({ cat, hyp });
    }
  }

  main.innerHTML = `
    <section class="card card-pad">
      <div class="toolbar">
        <div class="toolbar-group">
          <input id="rb-search" class="input" style="max-width:320px;" type="search" placeholder="Search proven fixes, commands, error codes..." value="${esc(runbookSearch)}" />
          <select id="rb-cat" class="select" style="max-width:220px;">
            <option value="all" ${runbookCategory === 'all' ? 'selected' : ''}>All categories (${CATEGORIES.length})</option>
            ${CATEGORIES.map((c) => `<option value="${c.id}" ${runbookCategory === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
          </select>
        </div>
        <span class="badge badge-neutral">${entries.length} runbook fixes</span>
      </div>
    </section>

    <div class="runbooks-grid">
      ${
        entries.length === 0
          ? `<div class="card empty-state" style="grid-column:1/-1;">No runbook entries match your search.</div>`
          : entries
              .map(({ cat, hyp }) => {
                const cmd = hyp.commands[session.os] || hyp.commands.windows;
                const local = state.learningStats[hyp.id] || { resolved: 0, attempts: 0 };
                const rate = Math.round(
                  (((hyp.historicalResolved || 0) + local.resolved + 3) /
                    ((hyp.historicalAttempts || 0) + local.attempts + 4)) *
                    100,
                );
                return `
                  <article class="card card-pad" style="display:flex;flex-direction:column;gap:8px;">
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                      <span class="badge badge-primary">${esc(cat.shortName)}</span>
                      <span class="badge badge-success">${rate}% fix rate</span>
                    </div>
                    <h3 class="hyp-title">${esc(hyp.title)}</h3>
                    <p class="hyp-summary" style="margin:0;">${esc(hyp.summary)}</p>
                    <ol class="fix-steps">
                      ${hyp.fixSteps.slice(0, 3).map((s) => `<li>${formatInlineCode(s)}</li>`).join('')}
                    </ol>
                    <div class="cmd-box">
                      <code class="cmd-code">${esc(cmd)}</code>
                      <button type="button" class="btn btn-secondary btn-sm" data-copy-cmd="${esc(cmd)}">Copy</button>
                    </div>
                    <div style="margin-top:auto;padding-top:6px;display:flex;justify-content:space-between;align-items:center;gap:8px;">
                      <span class="section-meta">~${hyp.estimatedMinutes} min · ${esc(session.os.toUpperCase())}</span>
                      <button type="button" class="btn btn-secondary btn-sm" data-launch-cat="${cat.id}" data-launch-symptom="${esc(hyp.title)}">Start Guided Diagnosis</button>
                    </div>
                  </article>
                `;
              })
              .join('')
      }
    </div>
  `;

  document.getElementById('rb-search')?.addEventListener('input', (e) => {
    runbookSearch = e.target.value;
    renderRunbooksView();
    const el = document.getElementById('rb-search');
    if (el) {
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }
  });

  document.getElementById('rb-cat')?.addEventListener('change', (e) => {
    runbookCategory = e.target.value;
    renderRunbooksView();
  });

  document.querySelectorAll('[data-copy-cmd]').forEach((btn) => {
    btn.addEventListener('click', () => copyText(btn.dataset.copyCmd, 'Command copied'));
  });

  document.querySelectorAll('[data-launch-cat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      session = createSession({
        categoryId: btn.dataset.launchCat,
        autoDetect: false,
        symptom: btn.dataset.launchSymptom,
        os: session.os,
      });
      expandedHypotheses.clear();
      currentView = 'diagnose';
      render();
    });
  });
}

function renderInsightsView() {
  const main = document.getElementById('app-main');
  const m = computeMetrics(state.tickets);
  const localLearned = Object.values(state.learningStats).reduce(
    (sum, item) => sum + (item.attempts || 0),
    0,
  );

  main.innerHTML = `
    <div class="kpi-grid">
      <div class="card kpi-card">
        <div class="kpi-label">First-Contact Resolution</div>
        <div class="kpi-value" style="color:var(--success);">${m.fcrRate}%</div>
        <div class="kpi-sub">${m.resolved} resolved · ${m.escalated} escalated</div>
      </div>
      <div class="card kpi-card">
        <div class="kpi-label">Avg Diagnostic Checks</div>
        <div class="kpi-value">${m.avgChecks}</div>
        <div class="kpi-sub">Checks per resolved ticket</div>
      </div>
      <div class="card kpi-card">
        <div class="kpi-label">Avg Resolution Time</div>
        <div class="kpi-value">${m.avgDuration}m</div>
        <div class="kpi-sub">Guided triage speed</div>
      </div>
      <div class="card kpi-card">
        <div class="kpi-label">Local Learning Loop</div>
        <div class="kpi-value">${localLearned}</div>
        <div class="kpi-sub">Recorded outcomes updating priors</div>
      </div>
    </div>

    <section class="workbench">
      <div class="card card-pad">
        <div class="section-header">
          <h2 class="section-title">Resolution Rate by Category</h2>
          <span class="section-meta">${m.total} total tickets</span>
        </div>
        <div class="bar-list">
          ${m.byCategory
            .map((c) => {
              const pct = c.rate !== null ? c.rate : 0;
              return `
                <div>
                  <div class="bar-item-head">
                    <strong>${esc(c.name)}</strong>
                    <span class="section-meta">${c.rate !== null ? `${c.rate}% FCR` : 'Open only'} (${c.total} ticket${c.total === 1 ? '' : 's'})</span>
                  </div>
                  <div class="progress-track" style="margin-top:0;">
                    <div class="progress-fill ${pct >= 75 ? 'high' : pct >= 50 ? 'moderate' : 'low'}" style="width:${c.rate !== null && pct > 0 ? pct : 0}%"></div>
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>
      </div>

      <div class="card card-pad">
        <div class="section-header">
          <h2 class="section-title">How StrataDesk Raises Success Rate</h2>
          <span class="badge badge-primary">Bayesian Engine</span>
        </div>
        <ul class="fix-steps" style="padding-left:18px;gap:9px;">
          <li><strong>Symptom & error-code triage:</strong> Auto-matches plain-English reports and exact codes (e.g., <code>AADSTS</code>, <code>NXDOMAIN</code>, <code>550</code>) to the right runbook.</li>
          <li><strong>Information-gain check ordering:</strong> Calculates Shannon entropy reduction so the fastest decisive test always appears first.</li>
          <li><strong>Live Bayesian re-ranking:</strong> Every Pass/Fail updates posterior root-cause odds immediately and explains why each hypothesis moved.</li>
          <li><strong>Laplace-smoothed learning loop:</strong> Resolving tickets updates local fix success rates without drowning out rare causes.</li>
          <li><strong>Zero-repeat escalations:</strong> Escalation packets bundle environment info, SLA priority, completed checks, and logs for Tier 2/3 handoff.</li>
        </ul>
      </div>
    </section>
  `;
}

function render() {
  updateHeader();
  if (currentView === 'diagnose') renderDiagnoseShell();
  else if (currentView === 'tickets') renderTicketsView();
  else if (currentView === 'runbooks') renderRunbooksView();
  else if (currentView === 'insights') renderInsightsView();
}

function init() {
  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      currentView = btn.dataset.view;
      render();
    });
  });

  document.getElementById('global-os')?.addEventListener('change', (e) => {
    session.os = e.target.value;
    state.preferences.defaultOs = e.target.value;
    saveState(state);
    render();
  });

  document.getElementById('btn-new-session')?.addEventListener('click', () => {
    session = createSession({ os: session.os });
    expandedHypotheses.clear();
    currentView = 'diagnose';
    render();
    showToast('Started a fresh diagnostic case');
  });

  document.getElementById('btn-close-modal')?.addEventListener('click', closeModal);
  document.querySelector('[data-close-modal]')?.addEventListener('click', closeModal);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeModal();
  });

  render();
}

init();
