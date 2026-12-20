"use strict";

// Bump these independently when their derived values can change for the same source bytes.
// Replay stored Claude history copies imported before zero-total detection.
const ANALYTICS_DERIVATION_VERSION = 9;
// Keep parser-owned revisions separate from the shared analytics counter. Two
// parallel changes can otherwise choose the same next integer and accidentally
// make an old source look current after both branches merge.
const CODEX_USAGE_DERIVATION_VERSION = 4;

function sourceFingerprint(parts, {
  analyticsDerivationVersion = ANALYTICS_DERIVATION_VERSION,
  codexUsageDerivationVersion = CODEX_USAGE_DERIVATION_VERSION,
} = {}) {
  const {
    pricingCatalogVersion: _legacyPricingCatalogVersion,
    pricingRevision: _pricingRevision,
    ...sourceParts
  } = parts;
  return Object.entries({
    ...sourceParts,
    analyticsDerivationVersion,
    codexUsageDerivationVersion,
  })
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => String(key) + "=" + (value ?? ""))
    .join("|");
}

function canonicalSourceFingerprint(fingerprint) {
  return String(fingerprint || "")
    .split("|")
    .filter((part) => !part.startsWith("pricingCatalogVersion=") && !part.startsWith("pricingRevision="))
    .sort()
    .join("|");
}

function sameSourceFingerprint(left, right) {
  return canonicalSourceFingerprint(left) === canonicalSourceFingerprint(right);
}

function canonicalSourceContentFingerprint(fingerprint) {
  return canonicalSourceFingerprint(fingerprint)
    .split("|")
    .filter((part) => (
      !part.startsWith("analyticsDerivationVersion=")
      && !part.startsWith("codexUsageDerivationVersion=")
      && !part.startsWith("copilotVscodeDerivationVersion=")
    ))
    .sort()
    .join("|");
}

function sameSourceContentFingerprint(left, right) {
  if (!left || !right) return false;
  const leftContent = canonicalSourceContentFingerprint(left);
  const rightContent = canonicalSourceContentFingerprint(right);
  return Boolean(leftContent && rightContent && leftContent === rightContent);
}

function analyticsDerivationVersionFromFingerprint(fingerprint) {
  return derivationVersionFromFingerprint(fingerprint, "analyticsDerivationVersion");
}

function codexUsageDerivationVersionFromFingerprint(fingerprint) {
  return derivationVersionFromFingerprint(fingerprint, "codexUsageDerivationVersion");
}

function derivationVersionFromFingerprint(fingerprint, key) {
  const prefix = key + "=";
  const part = String(fingerprint || "")
    .split("|")
    .find((candidate) => candidate.startsWith(prefix));
  if (!part) return null;
  const value = Number(part.slice(prefix.length));
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function sameAnalyticsDerivation(left, right) {
  const leftAnalytics = analyticsDerivationVersionFromFingerprint(left);
  const rightAnalytics = analyticsDerivationVersionFromFingerprint(right);
  const leftCodexUsage = codexUsageDerivationVersionFromFingerprint(left);
  const rightCodexUsage = codexUsageDerivationVersionFromFingerprint(right);
  return leftAnalytics !== null
    && leftAnalytics === rightAnalytics
    && leftCodexUsage !== null
    && leftCodexUsage === rightCodexUsage
    && derivationVersionFromFingerprint(left, "copilotVscodeDerivationVersion")
      === derivationVersionFromFingerprint(right, "copilotVscodeDerivationVersion");
}

module.exports = {
  ANALYTICS_DERIVATION_VERSION,
  CODEX_USAGE_DERIVATION_VERSION,
  analyticsDerivationVersionFromFingerprint,
  canonicalSourceContentFingerprint,
  canonicalSourceFingerprint,
  codexUsageDerivationVersionFromFingerprint,
  sameAnalyticsDerivation,
  sameSourceContentFingerprint,
  sameSourceFingerprint,
  sourceFingerprint,
};
