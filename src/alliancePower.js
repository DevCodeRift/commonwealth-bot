import { logError, logInfo, logWarn } from "./logger.js";

export async function refreshAlliancePowers({ store, nexus, minAgeSeconds = 0, force = false } = {}) {
  if (!nexus.enabled) {
    throw new Error("Private service credentials are not configured.");
  }

  const alliances = await store.allAlliances();
  const tags = alliances.map((alliance) => alliance.tag).filter(Boolean);
  if (!tags.length) {
    return { updated: [], missing: [], checked: 0, updatedAt: new Date().toISOString() };
  }
  const cache = powerCacheState(alliances);
  if (!force && minAgeSeconds > 0 && cache.complete && cache.ageSeconds != null && cache.ageSeconds < minAgeSeconds) {
    return {
      updated: [],
      missing: [],
      checked: tags.length,
      updatedAt: cache.oldestUpdatedAt,
      skipped: true,
      reason: "fresh-cache",
      ageSeconds: cache.ageSeconds,
    };
  }

  const rankings = await nexus.findAllianceRankings(tags, { category: "overall" });
  const updatedAt = new Date().toISOString();
  const updated = [];
  const missing = [];

  for (const alliance of alliances) {
    const ranking = rankings.get(alliance.tag);
    if (!ranking) {
      missing.push(alliance.tag);
      continue;
    }

    const power = ranking.totalOverall ?? ranking.score ?? alliance.power;
    await store.saveAlliance({
      ...alliance,
      name: ranking.name || alliance.name,
      power,
      allianceId: ranking.allianceId,
      rank: ranking.rank,
      memberCount: ranking.memberCount,
      totalMilitary: ranking.totalMilitary,
      totalEconomy: ranking.totalEconomy,
      totalResearch: ranking.totalResearch,
      totalOverall: ranking.totalOverall,
      powerUpdatedAt: updatedAt,
    });
    updated.push({ tag: alliance.tag, name: ranking.name, power, rank: ranking.rank });
  }

  return { updated, missing, checked: tags.length, updatedAt, skipped: false };
}

export function startAlliancePowerRefresh({ store, nexus, config, afterRefresh = null }) {
  const minutes = Number(config.alliancePowerRefreshMinutes || 0);
  if (!minutes || minutes < 1) {
    logInfo("alliancePower.timer.disabled");
    return null;
  }

  const intervalMs = minutes * 60 * 1000;
  const timer = setInterval(async () => {
    try {
      const result = await refreshAlliancePowers({ store, nexus, force: true });
      logInfo("alliancePower.refresh.complete", summarizePowerRefresh(result));
      if (afterRefresh) await afterRefresh(result);
    } catch (error) {
      logPowerRefreshFailure("alliancePower.refresh.failed", error);
    }
  }, intervalMs);
  timer.unref?.();
  logInfo("alliancePower.timer.started", { minutes });
  return timer;
}

export async function refreshAlliancePowersOnStartup({ store, nexus, config }) {
  if (!config.alliancePowerRefreshOnStartup) {
    logInfo("alliancePower.startup.disabled");
    return null;
  }
  if (!nexus.enabled) {
    logWarn("alliancePower.startup.serviceDisabled");
    return null;
  }

  try {
    const result = await refreshAlliancePowers({ store, nexus, minAgeSeconds: config.alliancePowerMinRefreshSeconds });
    logInfo("alliancePower.startup.complete", summarizePowerRefresh(result));
    return result;
  } catch (error) {
    logPowerRefreshFailure("alliancePower.startup.failed", error);
    return null;
  }
}

export function summarizePowerRefresh(result) {
  return {
    checked: result.checked,
    updated: result.updated.length,
    missing: result.missing,
    updatedAt: result.updatedAt,
    skipped: Boolean(result.skipped),
    reason: result.reason || null,
  };
}

export function hasStoredAlliancePowers(alliances) {
  return alliances.some((alliance) => Number(alliance.power || 0) > 0);
}

export function isRateLimitError(error) {
  return error instanceof Error && /429|Too many requests/i.test(error.message);
}

function powerCacheState(alliances) {
  const included = alliances.filter((alliance) => alliance.included !== false);
  if (!included.length) {
    return { complete: false, oldestUpdatedAt: null, ageSeconds: null };
  }
  const timestamps = included
    .map((alliance) => Date.parse(alliance.powerUpdatedAt || ""))
    .filter((value) => Number.isFinite(value));
  if (timestamps.length !== included.length) {
    return { complete: false, oldestUpdatedAt: null, ageSeconds: null };
  }
  const oldest = Math.min(...timestamps);
  return {
    complete: true,
    oldestUpdatedAt: new Date(oldest).toISOString(),
    ageSeconds: Math.max(0, Math.floor((Date.now() - oldest) / 1000)),
  };
}

function logPowerRefreshFailure(event, error) {
  if (isRateLimitError(error)) {
    logWarn(event, { rateLimited: true, error: { name: error.name, message: error.message } });
    return;
  }
  logError(event, error);
}
