"use strict";

function observedHarnessStats(report) {
  const groups = new Map();
  for (const session of report.sessions || []) {
    const observation = session?.stats?.observation;
    if (!observation || observation.measurement !== "observed-only") continue;
    const key = [observation.agent, observation.provider, observation.model].join("\u0000");
    let row = groups.get(key);
    if (!row) {
      row = {
        agent: observation.agent || "unknown",
        provider: observation.provider || "unknown",
        model: observation.model || "(unknown model)",
        project: observation.project || "(unknown project)",
        projectCount: 0,
        projects: [],
        measurement: "observed-only",
        exactUsageAvailable: false,
        sessionCount: 0,
        latestSourceTimestamp: null,
        contextTokens: null,
        contextWindowTokens: null,
        requestCount: 0,
      };
      groups.set(key, row);
    }
    row.sessionCount += 1;
    row.requestCount += Number.isFinite(observation.requestCount) ? observation.requestCount : 0;
    // Missing counters have no observation. Preserve zero when explicitly reported.
    for (const field of [
      "premiumRequests", "aiUnits", "reportedCopilotCredits", "reportedOutputTokens",
      "reportedPromptTokens", "reportedCompletionTokens", "reportedToolCallRounds",
    ]) {
      if (Number.isFinite(observation[field])) row[field] = (row[field] ?? 0) + observation[field];
    }
    const project = observation.project || "(unknown project)";
    if (!row.projects.includes(project)) {
      row.projectCount += 1;
      row.projects.push(project);
    }
    const candidate = observation.sourceTimestamp;
    if (candidate && (!row.latestSourceTimestamp || Date.parse(candidate) > Date.parse(row.latestSourceTimestamp))) {
      row.latestSourceTimestamp = candidate;
      row.sourceTimestampProvenance = observation.sourceTimestampProvenance || "unknown";
      row.contextTokens = observation.contextTokens ?? null;
      row.contextWindowTokens = observation.contextWindowTokens ?? null;
    }
  }
  return [...groups.values()]
    .map((row) => ({ ...row, projects: row.projects.slice(0, 5) }))
    .sort((a, b) =>
      a.agent.localeCompare(b.agent) || a.provider.localeCompare(b.provider) || a.model.localeCompare(b.model) || a.project.localeCompare(b.project));
}

module.exports = { observedHarnessStats };
