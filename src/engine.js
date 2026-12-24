/**
 * StrataDesk Diagnostic Engine.
 * Pure, deterministic, zero-dependency Bayesian inference & information-gain ranking
 * designed to identify root causes in fewer steps and increase first-contact resolution rate.
 */

import { CATEGORIES, SLA_MATRIX, getCategoryById } from './data.js';

const EPSILON = 1e-9;

function normalizeText(text = '') {
  return String(text || '').toLowerCase().trim();
}

function tokenize(text = '') {
  return normalizeText(text)
    .split(/[^a-z0-9._-]+/)
    .filter((token) => token.length >= 2);
}

/**
 * Normalize a map of non-negative weights so values sum to 1.
 */
export function normalizeWeights(weights) {
  const entries = Object.entries(weights);
  if (!entries.length) return {};
  const total = entries.reduce((sum, [, val]) => sum + Math.max(val, EPSILON), 0);
  const result = {};
  for (const [key, val] of entries) {
    result[key] = Math.max(val, EPSILON) / total;
  }
  return result;
}

/**
 * Shannon entropy (in bits) of a probability distribution.
 */
export function entropy(distribution) {
  let h = 0;
  for (const p of Object.values(distribution)) {
    if (p > EPSILON) {
      h -= p * Math.log2(p);
    }
  }
  return h;
}

/**
 * Infer best-matching diagnostic categories from a free-text symptom description.
 */
export function inferCategories(symptomText = '', errorCode = '') {
  const combined = `${symptomText} ${errorCode}`;
  const lower = normalizeText(combined);
  const tokens = tokenize(combined);
  const tokenSet = new Set(tokens);

  const scored = CATEGORIES.map((cat) => {
    let score = 0;
    const matched = new Set();

    for (const kw of cat.keywords) {
      const kwLower = kw.toLowerCase();
      if (kwLower.includes(' ')) {
        if (lower.includes(kwLower)) {
          score += 2.6;
          matched.add(kw);
        }
      } else if (tokenSet.has(kwLower)) {
        score += 2.0;
        matched.add(kw);
      } else if (kwLower.length >= 4 && lower.includes(kwLower)) {
        score += 1.2;
        matched.add(kw);
      }
    }

    for (const hyp of cat.hypotheses) {
      for (const [kw, weight] of Object.entries(hyp.keywordWeights || {})) {
        const kwLower = kw.toLowerCase();
        if (kwLower.includes(' ')) {
          if (lower.includes(kwLower)) {
            score += weight * 0.45;
            matched.add(kw);
          }
        } else if (tokenSet.has(kwLower)) {
          score += weight * 0.55;
          matched.add(kw);
        } else if (kwLower.length >= 4 && lower.includes(kwLower)) {
          score += weight * 0.3;
          matched.add(kw);
        }
      }
    }

    return {
      categoryId: cat.id,
      name: cat.name,
      shortName: cat.shortName,
      score,
      matchedTerms: Array.from(matched).slice(0, 6),
    };
  });

  scored.sort((a, b) => b.score - a.score);
  const topScore = scored[0]?.score || 0;

  return scored.map((item) => ({
    ...item,
    matchPercent: topScore > 0 ? Math.round((item.score / (scored.reduce((s, x) => s + x.score, 0) || 1)) * 100) : 0,
  }));
}

/**
 * Compute Laplace-smoothed historical success rate for a hypothesis,
 * incorporating any locally observed ticket outcomes.
 */
export function getHypothesisSuccessStats(hypothesis, learningStats = {}) {
  const local = learningStats[hypothesis.id] || { resolved: 0, attempts: 0 };
  const resolved = (hypothesis.historicalResolved || 0) + (local.resolved || 0);
  const attempts = (hypothesis.historicalAttempts || 0) + (local.attempts || 0);
  // Beta(3, 1) gentle smoothing avoids extreme 0%/100% swings on sparse data
  const rate = (resolved + 3) / (attempts + 4);
  return {
    resolved,
    attempts,
    localResolved: local.resolved || 0,
    localAttempts: local.attempts || 0,
    rate: Math.max(0.15, Math.min(0.98, rate)),
    percent: Math.round(Math.max(15, Math.min(98, rate * 100))),
  };
}

/**
 * Compute initial hypothesis posteriors using base priors, symptom keywords,
 * device/scope/recent-change context boosts, and local outcome learning.
 */
export function computeInitialPosteriors(categoryId, context = {}, learningStats = {}) {
  const category = getCategoryById(categoryId);
  const combined = `${context.symptom || ''} ${context.errorCode || ''}`;
  const lower = normalizeText(combined);
  const tokenSet = new Set(tokenize(combined));

  const weights = {};
  const reasons = {};

  for (const hyp of category.hypotheses) {
    let w = Math.max(hyp.basePrior || 0.1, 0.01);
    const hypReasons = [];

    // 1. Symptom & error-code matches
    let keywordBoost = 1;
    const matched = [];
    for (const [kw, kwWeight] of Object.entries(hyp.keywordWeights || {})) {
      const kwLower = kw.toLowerCase();
      const hit = kwLower.includes(' ')
        ? lower.includes(kwLower)
        : tokenSet.has(kwLower) || (kwLower.length >= 4 && lower.includes(kwLower));
      if (hit) {
        keywordBoost *= 1 + Math.min(kwWeight, 5) * 0.28;
        matched.push(kw);
      }
    }
    if (matched.length > 0) {
      w *= Math.min(keywordBoost, 4.5);
      hypReasons.push(`Matches "${matched.slice(0, 3).join('", "')}"`);
    }

    // 2. Context boosts (scope, recent change, OS)
    const boosts = hyp.contextBoosts || {};
    if (context.scope && boosts.scope && boosts.scope[context.scope]) {
      const mult = boosts.scope[context.scope];
      w *= mult;
      if (mult >= 1.4) {
        hypReasons.push(`Scope (${context.scope}) increases likelihood`);
      }
    }
    if (context.recentChange && boosts.recentChange && boosts.recentChange[context.recentChange]) {
      const mult = boosts.recentChange[context.recentChange];
      w *= mult;
      if (mult >= 1.4) {
        const label = context.recentChange.replace(/_/g, ' ');
        hypReasons.push(`Recent change (${label})`);
      }
    }
    if (context.os && boosts.os && boosts.os[context.os]) {
      w *= boosts.os[context.os];
    }

    // 3. Gentle boost from local resolution track record (keeps rare causes viable)
    const stats = getHypothesisSuccessStats(hyp, learningStats);
    if (stats.localAttempts > 0) {
      const localMultiplier = 0.85 + stats.rate * 0.35;
      w *= localMultiplier;
      hypReasons.push(`Local fix history: ${stats.localResolved}/${stats.localAttempts} resolved`);
    }

    weights[hyp.id] = w;
    reasons[hyp.id] = hypReasons;
  }

  return {
    posteriors: normalizeWeights(weights),
    reasons,
  };
}

/**
 * Apply Bayesian likelihood updates for every completed check (pass/fail).
 * Skipped checks leave probabilities unchanged.
 */
export function applyEvidence(initialPosteriors, categoryId, checkResults = {}) {
  const category = getCategoryById(categoryId);
  const current = { ...initialPosteriors };
  const evidenceNotes = {};

  for (const hyp of category.hypotheses) {
    evidenceNotes[hyp.id] = [];
  }

  for (const check of category.checks) {
    const result = checkResults[check.id]?.status;
    if (result !== 'pass' && result !== 'fail') continue;

    const before = normalizeWeights(current);
    for (const hyp of category.hypotheses) {
      const mult = check.likelihoods?.[hyp.id]?.[result] ?? 1;
      current[hyp.id] = (current[hyp.id] || EPSILON) * Math.max(mult, 0.05);
    }
    const after = normalizeWeights(current);

    for (const hyp of category.hypotheses) {
      const deltaPct = Math.round((after[hyp.id] - before[hyp.id]) * 100);
      if (Math.abs(deltaPct) >= 4) {
        const sign = deltaPct > 0 ? '+' : '';
        evidenceNotes[hyp.id].push(`${sign}${deltaPct}% from "${check.title}" (${result})`);
      }
    }
  }

  return {
    posteriors: normalizeWeights(current),
    evidenceNotes,
  };
}

/**
 * Rank remaining unrun checks by expected information gain (entropy reduction)
 * adjusted slightly for duration so the fastest high-leverage test comes first.
 */
export function rankNextChecks(categoryId, posteriors, checkResults = {}) {
  const category = getCategoryById(categoryId);
  const currentH = entropy(posteriors);

  const ranked = category.checks
    .filter((check) => !checkResults[check.id] || checkResults[check.id].status === 'pending')
    .map((check) => {
      // Marginal probabilities P(pass) and P(fail)
      let pPass = 0;
      let pFail = 0;
      const rawPass = {};
      const rawFail = {};

      for (const hyp of category.hypotheses) {
        const pH = posteriors[hyp.id] || 0;
        const lPass = Math.max(check.likelihoods?.[hyp.id]?.pass ?? 1, 0.05);
        const lFail = Math.max(check.likelihoods?.[hyp.id]?.fail ?? 1, 0.05);
        rawPass[hyp.id] = pH * lPass;
        rawFail[hyp.id] = pH * lFail;
        pPass += rawPass[hyp.id];
        pFail += rawFail[hyp.id];
      }

      const normEvidence = pPass + pFail || 1;
      const probPass = pPass / normEvidence;
      const probFail = pFail / normEvidence;

      const hPass = entropy(normalizeWeights(rawPass));
      const hFail = entropy(normalizeWeights(rawFail));
      const expectedH = probPass * hPass + probFail * hFail;
      const infoGain = Math.max(0, currentH - expectedH);

      // Gentle penalty for slower checks (keeps quick decisive checks on top)
      const timePenalty = (check.durationSec || 20) * 0.0012;
      const utilityScore = infoGain - timePenalty;

      return {
        check,
        infoGain,
        infoGainPct: currentH > EPSILON ? Math.round((infoGain / currentH) * 100) : 0,
        utilityScore,
        probPass,
        probFail,
      };
    });

  ranked.sort((a, b) => b.utilityScore - a.utilityScore);
  return ranked;
}

/**
 * Full diagnostic evaluation snapshot combining priors, evidence,
 * ranked hypotheses, next best checks, and an explainable success likelihood score.
 */
export function evaluateDiagnosis(categoryId, context = {}, checkResults = {}, learningStats = {}) {
  const category = getCategoryById(categoryId);
  const { posteriors: initialPosteriors, reasons } = computeInitialPosteriors(
    categoryId,
    context,
    learningStats,
  );
  const { posteriors, evidenceNotes } = applyEvidence(initialPosteriors, categoryId, checkResults);

  const rankedHypotheses = category.hypotheses
    .map((hyp) => {
      const stats = getHypothesisSuccessStats(hyp, learningStats);
      const confidence = posteriors[hyp.id] || 0;
      return {
        ...hyp,
        confidence,
        confidencePct: Math.round(confidence * 100),
        stats,
        reasons: [...(reasons[hyp.id] || []), ...(evidenceNotes[hyp.id] || [])],
      };
    })
    .sort((a, b) => b.confidence - a.confidence);

  const nextChecks = rankNextChecks(categoryId, posteriors, checkResults);
  const completedChecks = category.checks.filter((c) => {
    const s = checkResults[c.id]?.status;
    return s === 'pass' || s === 'fail';
  }).length;
  const skippedChecks = category.checks.filter((c) => checkResults[c.id]?.status === 'skip').length;

  const initialH = entropy(initialPosteriors);
  const currentH = entropy(posteriors);
  const maxH = Math.log2(Math.max(category.hypotheses.length, 2));
  const uncertaintyReduction = maxH > EPSILON ? Math.max(0, (maxH - currentH) / maxH) : 0;

  const topHyp = rankedHypotheses[0];
  const historicalRate = topHyp?.stats?.rate || 0.72;

  // Context completeness raises triage accuracy
  const contextFieldsFilled = [
    Boolean(context.symptom && context.symptom.trim().length >= 8),
    Boolean(context.errorCode && context.errorCode.trim().length >= 2),
    Boolean(context.os),
    Boolean(context.scope),
    Boolean(context.recentChange && context.recentChange !== 'none'),
  ].filter(Boolean).length;
  const contextBonus = contextFieldsFilled * 0.022;

  // Honest, bounded Resolution Success Likelihood (18% - 96%)
  const rawLikelihood =
    0.26 * (topHyp?.confidence || 0.25) +
    0.34 * historicalRate +
    0.26 * uncertaintyReduction +
    Math.min(completedChecks, 3) * 0.04 +
    contextBonus;

  const successLikelihood = Math.round(Math.max(18, Math.min(96, rawLikelihood * 100)));

  // Coaching tip — concrete next step to maximize resolution odds
  let coachingTip = 'Follow the recommended fix steps for the top cause and confirm with the user.';
  if (completedChecks === 0 && nextChecks.length > 0) {
    coachingTip = `Run "${nextChecks[0].check.title}" first — it eliminates ~${Math.max(nextChecks[0].infoGainPct, 12)}% of uncertainty in ~${nextChecks[0].check.durationSec}s.`;
  } else if ((topHyp?.confidencePct || 0) < 55 && nextChecks.length > 0) {
    coachingTip = `Root cause is still split. Run "${nextChecks[0].check.title}" next to boost diagnostic certainty.`;
  } else if (!context.errorCode && completedChecks < 2) {
    coachingTip = 'Adding an exact error code or recent change note will sharpen root-cause ranking.';
  } else if ((topHyp?.confidencePct || 0) >= 70 && successLikelihood >= 75) {
    coachingTip = `Strong match (${topHyp.confidencePct}% confidence, ${topHyp.stats.percent}% historical fix rate). Apply the fix steps now.`;
  }

  // Flag when escalation is smarter than burning more time
  const shouldEscalate =
    (completedChecks >= category.checks.length && (topHyp?.confidencePct || 0) < 55) ||
    topHyp?.escalationTeam?.includes('(P1)') ||
    context.scope === 'org';

  return {
    category,
    rankedHypotheses,
    nextChecks,
    initialPosteriors,
    posteriors,
    completedChecks,
    skippedChecks,
    totalChecks: category.checks.length,
    initialEntropy: initialH,
    currentEntropy: currentH,
    uncertaintyReductionPct: Math.round(uncertaintyReduction * 100),
    contextFieldsFilled,
    successLikelihood,
    confidenceBand:
      successLikelihood >= 80 ? 'High' : successLikelihood >= 60 ? 'Moderate' : 'Early',
    coachingTip,
    shouldEscalate,
  };
}

/**
 * Compute ITIL Impact x Urgency SLA priority.
 */
export function calculateSla(impact = 'medium', urgency = 'medium') {
  const row = SLA_MATRIX[impact] || SLA_MATRIX.medium;
  return row[urgency] || row.medium;
}

/**
 * Build a high-context Tier 2/3 escalation handoff packet in both Markdown and JSON.
 */
export function buildEscalationPacket(session, diagnosis) {
  const sla = calculateSla(session.impact, session.urgency);
  const top = diagnosis.rankedHypotheses[0];
  const osLabel = session.os || 'windows';
  const checkLines = diagnosis.category.checks.map((check) => {
    const entry = session.checkResults?.[check.id];
    const status = entry?.status ? entry.status.toUpperCase() : 'NOT RUN';
    const note = entry?.note ? ` — ${entry.note}` : '';
    return `- [${status}] ${check.title}${note}`;
  });

  const hypLines = diagnosis.rankedHypotheses.slice(0, 3).map((hyp, i) => {
    return `${i + 1}. **${hyp.title}** — ${hyp.confidencePct}% confidence (${hyp.stats.percent}% historical fix rate)`;
  });

  const markdown = [
    `## StrataDesk Escalation Packet`,
    `- **Priority / SLA:** ${sla.priority} (${sla.label}) — Response ${sla.response}, Target ${sla.target}`,
    `- **Category:** ${diagnosis.category.name}`,
    `- **Assigned Team:** ${top?.escalationTeam || diagnosis.category.escalationTeam}`,
    `- **Resolution Success Score:** ${diagnosis.successLikelihood}% (${diagnosis.confidenceBand})`,
    `- **Reporter:** ${session.reporter || 'Unspecified'}`,
    `- **Device OS:** ${osLabel} | **Scope:** ${session.scope || 'single'} | **Recent Change:** ${(session.recentChange || 'none').replace(/_/g, ' ')}`,
    session.errorCode ? `- **Error Code:** \`${session.errorCode}\`` : null,
    ``,
    `### Reported Symptom`,
    session.symptom || 'No symptom description provided.',
    ``,
    `### Ranked Root-Cause Hypotheses`,
    ...hypLines,
    ``,
    `### Diagnostic Checks Completed (${diagnosis.completedChecks}/${diagnosis.totalChecks})`,
    ...checkLines,
    ``,
    `### Recommended Next Action for Tier 2/3`,
    top?.fixSteps?.[0] || 'Continue investigation using attached evidence above.',
    session.notes ? `\n### Technician Notes\n${session.notes}` : null,
  ]
    .filter((line) => line !== null)
    .join('\n');

  const json = {
    generatedAt: new Date().toISOString(),
    priority: sla.priority,
    sla: { label: sla.label, response: sla.response, target: sla.target },
    category: diagnosis.category.id,
    assignedTeam: top?.escalationTeam || diagnosis.category.escalationTeam,
    successLikelihood: diagnosis.successLikelihood,
    context: {
      reporter: session.reporter || '',
      os: osLabel,
      scope: session.scope || 'single',
      recentChange: session.recentChange || 'none',
      errorCode: session.errorCode || '',
      symptom: session.symptom || '',
    },
    hypotheses: diagnosis.rankedHypotheses.slice(0, 3).map((h) => ({
      id: h.id,
      title: h.title,
      confidencePct: h.confidencePct,
      historicalFixPct: h.stats.percent,
    })),
    checks: diagnosis.category.checks.map((c) => ({
      id: c.id,
      title: c.title,
      status: session.checkResults?.[c.id]?.status || 'pending',
      note: session.checkResults?.[c.id]?.note || '',
    })),
    notes: session.notes || '',
  };

  return { markdown, json, sla };
}

/**
 * Validate structural and mathematical integrity of the knowledge base.
 */
export function validateKnowledgeBase(categories = CATEGORIES) {
  const errors = [];
  const catIds = new Set();

  for (const cat of categories) {
    if (catIds.has(cat.id)) errors.push(`Duplicate category id: ${cat.id}`);
    catIds.add(cat.id);

    if (!cat.hypotheses?.length) {
      errors.push(`Category ${cat.id} has no hypotheses`);
      continue;
    }
    if (!cat.checks?.length) {
      errors.push(`Category ${cat.id} has no checks`);
      continue;
    }

    const hypIds = new Set();
    for (const h of cat.hypotheses) {
      if (hypIds.has(h.id)) errors.push(`Duplicate hypothesis id: ${h.id}`);
      hypIds.add(h.id);
      if (!(h.basePrior > 0)) errors.push(`Hypothesis ${h.id} has non-positive basePrior`);
      if (!h.fixSteps?.length) errors.push(`Hypothesis ${h.id} has no fixSteps`);
      for (const os of ['windows', 'macos', 'linux']) {
        if (!h.commands?.[os]) errors.push(`Hypothesis ${h.id} missing ${os} command`);
      }
    }

    const checkIds = new Set();
    for (const c of cat.checks) {
      if (checkIds.has(c.id)) errors.push(`Duplicate check id: ${c.id}`);
      checkIds.add(c.id);
      for (const os of ['windows', 'macos', 'linux']) {
        if (!c.commands?.[os]) errors.push(`Check ${c.id} missing ${os} command`);
      }
      for (const [hId, pair] of Object.entries(c.likelihoods || {})) {
        if (!hypIds.has(hId)) errors.push(`Check ${c.id} references unknown hypothesis ${hId}`);
        if (!(pair.pass > 0 && pair.fail > 0)) {
          errors.push(`Check ${c.id} has invalid likelihood multiplier for ${hId}`);
        }
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Compute help desk performance metrics from stored tickets.
 */
export function computeMetrics(tickets = []) {
  const total = tickets.length;
  const resolved = tickets.filter((t) => t.status === 'resolved');
  const escalated = tickets.filter((t) => t.status === 'escalated');
  const open = tickets.filter((t) => t.status === 'open');
  const closedCount = resolved.length + escalated.length;

  const fcrRate = closedCount > 0 ? Math.round((resolved.length / closedCount) * 100) : 0;
  const avgChecks = resolved.length
    ? (resolved.reduce((s, t) => s + (t.checksRun || 0), 0) / resolved.length).toFixed(1)
    : '0.0';
  const avgDuration = resolved.length
    ? (resolved.reduce((s, t) => s + (t.durationMin || 0), 0) / resolved.length).toFixed(1)
    : '0.0';
  const avgLikelihood = total
    ? Math.round(tickets.reduce((s, t) => s + (t.successLikelihood || 0), 0) / total)
    : 0;

  const byCategory = CATEGORIES.map((cat) => {
    const catTickets = tickets.filter((t) => t.categoryId === cat.id);
    const catResolved = catTickets.filter((t) => t.status === 'resolved');
    const catClosed = catTickets.filter((t) => t.status === 'resolved' || t.status === 'escalated');
    return {
      id: cat.id,
      name: cat.shortName,
      total: catTickets.length,
      resolved: catResolved.length,
      rate: catClosed.length ? Math.round((catResolved.length / catClosed.length) * 100) : null,
    };
  }).filter((c) => c.total > 0);

  return {
    total,
    open: open.length,
    resolved: resolved.length,
    escalated: escalated.length,
    fcrRate,
    avgChecks,
    avgDuration,
    avgLikelihood,
    byCategory,
  };
}
