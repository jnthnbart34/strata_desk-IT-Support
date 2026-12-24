import test from 'node:test';
import assert from 'node:assert/strict';

import { CATEGORIES, SEED_TICKETS } from '../src/data.js';
import {
  inferCategories,
  evaluateDiagnosis,
  calculateSla,
  buildEscalationPacket,
  validateKnowledgeBase,
  computeMetrics,
  entropy,
} from '../src/engine.js';

test('knowledge base passes full structural and mathematical validation', () => {
  const result = validateKnowledgeBase(CATEGORIES);
  assert.equal(result.valid, true, `KB validation errors: ${result.errors.join('; ')}`);
  assert.equal(CATEGORIES.length, 8);
});

test('inferCategories accurately routes symptoms and error codes', () => {
  assert.equal(inferCategories('wifi connected but DNS_PROBE_FINISHED_NXDOMAIN', '')[0].categoryId, 'network');
  assert.equal(inferCategories('GlobalProtect VPN stuck connecting in hotel', 'ERR_TIMED_OUT')[0].categoryId, 'vpn');
  assert.equal(inferCategories('account locked out after password change', 'AADSTS50076')[0].categoryId, 'identity');
  assert.equal(inferCategories('email bounced undeliverable', 'NDR 550')[0].categoryId, 'email');
  assert.equal(inferCategories('printer offline stuck spooler queue', '')[0].categoryId, 'hardware');
  assert.equal(inferCategories('laptop blue screen BSOD crash', '')[0].categoryId, 'os');
  assert.equal(inferCategories('Adobe license activation expired read-only', '')[0].categoryId, 'software');
  assert.equal(inferCategories('received phishing email clicked link entered password', '')[0].categoryId, 'security');
});

test('Bayesian check updates strongly promote the matching root cause and reduce uncertainty', () => {
  const before = evaluateDiagnosis('network', {
    symptom: 'cannot load websites',
    os: 'windows',
    scope: 'single',
    recentChange: 'none',
  });

  const after = evaluateDiagnosis(
    'network',
    {
      symptom: 'cannot load websites',
      os: 'windows',
      scope: 'single',
      recentChange: 'none',
    },
    {
      net_ping_ip: { status: 'pass', note: '4/4 replies from 1.1.1.1' },
      net_dns_lookup: { status: 'fail', note: 'NXDOMAIN timeout' },
    },
  );

  assert.equal(after.rankedHypotheses[0].id, 'dns_cache_resolver');
  assert.ok(after.rankedHypotheses[0].confidencePct > before.rankedHypotheses.find((h) => h.id === 'dns_cache_resolver').confidencePct);
  assert.ok(after.currentEntropy < before.currentEntropy, 'Entropy should decrease after informative checks');
  assert.ok(after.successLikelihood >= before.successLikelihood, 'Success likelihood should increase with confirming evidence');
});

test('posteriors always remain normalized (~1.0)', () => {
  const diag = evaluateDiagnosis(
    'vpn',
    { symptom: 'vpn stuck connecting', scope: 'single', recentChange: 'new_network' },
    {
      vpn_hotspot_test: { status: 'pass' },
      vpn_shows_connected: { status: 'fail' },
    },
  );
  const sum = Object.values(diag.posteriors).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sum - 1) < 1e-6, `Expected posterior sum ~1, got ${sum}`);
  assert.equal(diag.rankedHypotheses[0].id, 'vpn_firewall_udp_block');
});

test('skipped checks leave diagnostic probabilities neutral', () => {
  const baseline = evaluateDiagnosis('email', { symptom: 'outlook stuck' }, {});
  const withSkip = evaluateDiagnosis('email', { symptom: 'outlook stuck' }, { mail_has_ndr: { status: 'skip' } });
  assert.deepEqual(withSkip.posteriors, baseline.posteriors);
});

test('next check ranking orders unrun checks by information gain and excludes completed ones', () => {
  const diag = evaluateDiagnosis('network', { symptom: 'no internet' }, { net_ping_ip: { status: 'fail' } });
  const ids = diag.nextChecks.map((x) => x.check.id);
  assert.equal(ids.includes('net_ping_ip'), false);
  assert.ok(diag.nextChecks[0].utilityScore >= diag.nextChecks[1].utilityScore);
  assert.ok(entropy(diag.posteriors) >= 0);
});

test('local learning stats boost a proven fix rate smoothly', () => {
  const withoutLearning = evaluateDiagnosis('network', {}, {}, {});
  const withLearning = evaluateDiagnosis(
    'network',
    {},
    {},
    { dhcp_lease_apipa: { resolved: 12, attempts: 12 } },
  );
  const baseHyp = withoutLearning.rankedHypotheses.find((h) => h.id === 'dhcp_lease_apipa');
  const learnedHyp = withLearning.rankedHypotheses.find((h) => h.id === 'dhcp_lease_apipa');
  assert.ok(learnedHyp.stats.percent > baseHyp.stats.percent);
  assert.ok(learnedHyp.confidence > baseHyp.confidence);
});

test('calculateSla produces accurate ITIL Impact x Urgency priorities', () => {
  assert.equal(calculateSla('high', 'high').priority, 'P1');
  assert.equal(calculateSla('high', 'medium').priority, 'P2');
  assert.equal(calculateSla('medium', 'high').priority, 'P2');
  assert.equal(calculateSla('medium', 'medium').priority, 'P3');
  assert.equal(calculateSla('low', 'low').priority, 'P4');
});

test('buildEscalationPacket generates complete markdown and JSON handoff payloads', () => {
  const session = {
    symptom: 'Cannot connect to internal HR portal on VPN',
    errorCode: 'ERR_TIMED_OUT',
    os: 'macos',
    scope: 'team',
    recentChange: 'os_update',
    impact: 'high',
    urgency: 'high',
    reporter: 'Alex Rivera',
    notes: 'Observed on macOS 15.2 across 3 laptops.',
    checkResults: {
      vpn_base_internet: { status: 'pass', note: 'HTTP 200' },
      vpn_shows_connected: { status: 'pass', note: 'utun4 up' },
    },
  };
  const diagnosis = evaluateDiagnosis('vpn', session, session.checkResults);
  const packet = buildEscalationPacket(session, diagnosis);

  assert.equal(packet.sla.priority, 'P1');
  assert.ok(packet.markdown.includes('## StrataDesk Escalation Packet'));
  assert.ok(packet.markdown.includes('ERR_TIMED_OUT'));
  assert.ok(packet.markdown.includes('[PASS] Check if VPN tunnel reaches "Connected" state — utun4 up'));
  assert.equal(packet.json.priority, 'P1');
  assert.equal(packet.json.context.reporter, 'Alex Rivera');
  assert.equal(packet.json.checks.filter((c) => c.status === 'pass').length, 2);
});

test('security credential compromise triggers automatic P1 escalation signal', () => {
  const diag = evaluateDiagnosis(
    'security',
    { symptom: 'entered password on phishing page and approved mfa' },
    { sec_creds_entered: { status: 'fail' }, sec_suspicious_mfa: { status: 'fail' } },
  );
  assert.equal(diag.rankedHypotheses[0].id, 'sec_cred_compromise');
  assert.equal(diag.shouldEscalate, true);
});

test('computeMetrics summarizes seed tickets cleanly', () => {
  const m = computeMetrics(SEED_TICKETS);
  assert.equal(m.total, SEED_TICKETS.length);
  assert.equal(m.resolved, 3);
  assert.equal(m.escalated, 1);
  assert.equal(m.open, 1);
  assert.equal(m.fcrRate, 75);
  assert.ok(m.byCategory.length >= 4);
});
