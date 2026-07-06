import { AsyncLocalStorage } from "node:async_hooks";
import crypto from "node:crypto";
import { logError, logInfo, summarizePlayer } from "./logger.js";

const RATE_LIMIT_RETRY_DELAY_MS = 60 * 1000;
const DEFAULT_RATE_LIMIT_RETRIES = 2;
const DEFAULT_TIMEOUT_MS = 30 * 1000;
const SESSION_REFRESH_SKEW_MS = 60 * 1000;
const retryProgressStore = new AsyncLocalStorage();

export function withNexusRetryProgress(onRetry, action) {
  return retryProgressStore.run({ onRetry }, action);
}

export class NexusClient {
  constructor({
    serviceUrl,
    instanceId,
    instanceKey,
    clientVersion = "0.1.0",
    timeoutMs = DEFAULT_TIMEOUT_MS,
    maxRateLimitRetries = DEFAULT_RATE_LIMIT_RETRIES,
    rateLimitDelayMs = defaultRateLimitDelayMs,
    sleep = delay,
  } = {}) {
    this.serviceUrl = String(serviceUrl || "").replace(/\/+$/, "");
    this.instanceId = String(instanceId || "").trim();
    this.instanceKey = String(instanceKey || "").trim();
    this.clientVersion = clientVersion;
    this.timeoutMs = timeoutMs;
    this.maxRateLimitRetries = maxRateLimitRetries;
    this.rateLimitDelayMs = rateLimitDelayMs;
    this.sleep = sleep;
    this.sessionToken = "";
    this.sessionExpiresAt = null;
    this.sessionPromise = null;
    this.features = {};
  }

  get enabled() {
    return Boolean(this.serviceUrl && this.instanceId && this.instanceKey);
  }

  get operational() {
    return this.hasActiveSession();
  }

  async validate(context = {}) {
    return this.ensureSession({ force: true, context });
  }

  async assertOperational(context = {}) {
    await this.ensureSession({ context });
    return true;
  }

  async sendMessage(recipientUsername, body) {
    await this.request("/v1/nexus/messages/send", "POST", { recipientUsername, body });
    return true;
  }

  async getPlayerProfile(playerId) {
    if (!playerId) return null;
    logInfo("nexus.profile.start", { playerId });
    const data = await this.request(`/v1/nexus/players/${encodeURIComponent(playerId)}/profile`);
    const player = normalizePlayer(data?.player || data?.profile || data);
    logInfo("nexus.profile.complete", { playerId, player: summarizePlayer(player) });
    return player;
  }

  async enrichPlayer(player) {
    const base = normalizePlayer(player);
    if (!base.id) {
      logInfo("nexus.enrich.skipNoId", { player: summarizePlayer(base) });
      return base;
    }
    const data = await this.request("/v1/nexus/players/enrich", "POST", { player: base });
    const profile = normalizePlayer(data?.player || data);
    const merged = mergePlayers(base, profile);
    logInfo("nexus.enrich.complete", {
      base: summarizePlayer(base),
      profile: summarizePlayer(profile),
      merged: summarizePlayer(merged),
    });
    return merged;
  }

  async findPlayer(username) {
    logInfo("nexus.findPlayer.start", { username });
    const data = await this.request("/v1/nexus/players/find", "POST", { username });
    const player = normalizePlayer(data?.player || data);
    if (!player.username) {
      logInfo("nexus.findPlayer.noMatch", { username });
      return null;
    }
    logInfo("nexus.findPlayer.match", { username, player: summarizePlayer(player) });
    return player;
  }

  async getAllianceRankings({ category = "overall", limit = 100, maxOffset = 5000 } = {}) {
    const data = await this.request("/v1/nexus/alliances/rankings", "POST", { category, limit, maxOffset });
    const rows = firstArray(data, ["leaderboard", "alliances", "rankings", "rows", "results", "items", "data"]);
    return rows.map(normalizeAllianceRanking).filter(Boolean);
  }

  async findAllianceRankings(tags, options = {}) {
    const wanted = tags.map(uppercase).filter(Boolean);
    const data = await this.request("/v1/nexus/alliances/rankings/find", "POST", { tags: wanted, ...options });
    const found = new Map();
    const byTag = firstRecord(data?.rankingsByTag, data?.alliancesByTag, data?.byTag);
    for (const [tag, value] of Object.entries(byTag)) {
      const ranking = normalizeAllianceRanking({ tag, ...asRecord(value) });
      if (ranking) found.set(ranking.tag, ranking);
    }
    for (const row of firstArray(data, ["rankings", "alliances", "rows", "results", "items", "data"])) {
      const ranking = normalizeAllianceRanking(row);
      if (ranking) found.set(ranking.tag, ranking);
    }
    return found;
  }

  async getAlliance(allianceId) {
    if (!allianceId) return null;
    const data = await this.request(`/v1/nexus/alliances/${encodeURIComponent(allianceId)}`);
    return data?.alliance || data;
  }

  async request(pathName, method = "GET", body) {
    if (!this.enabled) {
      throw new Error("Private service credentials are not configured.");
    }
    await this.ensureSession();
    return this.fetchJson(pathName, method, body, { useSession: true });
  }

  async ensureSession({ force = false, context = {} } = {}) {
    if (!this.enabled) {
      throw new Error("Private service credentials are not configured.");
    }
    if (!force && this.hasActiveSession()) return this.sessionSummary();
    if (!force && this.sessionPromise) return this.sessionPromise;

    this.sessionPromise = this.fetchJson("/v1/session", "POST", {
      instanceId: this.instanceId,
      clientVersion: this.clientVersion,
      context,
    }, { useSession: false }).then((data) => {
      const token = firstStringFrom([data], ["sessionToken", "accessToken", "token"]);
      if (!token) {
        throw new Error("Private service did not issue a session token.");
      }
      this.sessionToken = token;
      this.sessionExpiresAt = sessionExpiry(data);
      this.features = asRecord(data?.features);
      const summary = this.sessionSummary();
      logInfo("service.session.ready", summary);
      return summary;
    }).finally(() => {
      this.sessionPromise = null;
    });

    return this.sessionPromise;
  }

  hasActiveSession() {
    const expiresAt = Date.parse(this.sessionExpiresAt || "");
    return Boolean(this.sessionToken && Number.isFinite(expiresAt) && expiresAt - Date.now() > SESSION_REFRESH_SKEW_MS);
  }

  sessionSummary() {
    return {
      instanceId: this.instanceId,
      expiresAt: this.sessionExpiresAt,
      features: Object.keys(this.features).sort(),
    };
  }

  async fetchJson(pathName, method = "GET", body, { useSession = true } = {}) {
    const bodyText = body === undefined ? "" : JSON.stringify(body);
    for (let attempt = 0; ; attempt += 1) {
      const response = await this.fetchOnce(pathName, method, bodyText, useSession);
      const text = await response.text();
      const data = parseBody(text);
      if (response.ok) {
        return data;
      }
      if (response.status === 429 && attempt < this.maxRateLimitRetries) {
        const delayMs = this.rateLimitDelayMs();
        const retry = {
          pathName,
          method,
          status: response.status,
          attempt: attempt + 1,
          maxRetries: this.maxRateLimitRetries,
          delayMs,
        };
        logInfo("nexus.request.rateLimitedRetry", retry);
        await notifyRateLimitRetry(retry);
        await this.sleep(delayMs);
        continue;
      }
      throw new Error(apiError(response.status, data, pathName));
    }
  }

  async fetchOnce(pathName, method, bodyText, useSession) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    timeout.unref?.();
    try {
      return await fetch(`${this.serviceUrl}${pathName}`, {
        method,
        headers: this.requestHeaders({ pathName, method, bodyText, useSession }),
        body: bodyText || undefined,
        signal: controller.signal,
      });
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        throw new Error("Private service request timed out.");
      }
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }

  requestHeaders({ pathName, method, bodyText, useSession }) {
    const issuedAt = Math.floor(Date.now() / 1000).toString();
    const nonce = crypto.randomBytes(16).toString("hex");
    const bodyHash = sha256(bodyText || "");
    const signature = hmac(this.instanceKey, [
      method.toUpperCase(),
      pathName,
      issuedAt,
      nonce,
      bodyHash,
    ].join("\n"));
    return {
      Accept: "application/json",
      "Content-Type": "application/json",
      "X-Instance-Id": this.instanceId,
      "X-Client-Version": this.clientVersion,
      "X-Request-At": issuedAt,
      "X-Request-Nonce": nonce,
      "X-Content-SHA256": bodyHash,
      "X-Request-Signature": signature,
      ...(useSession ? { Authorization: `Bearer ${this.sessionToken}` } : {}),
    };
  }
}

export function normalizePlayer(row) {
  const record = asRecord(row);
  const data = asRecord(record.data);
  const profile = firstRecord(record.profile, data.profile, record.playerProfile, data.playerProfile);
  const player = firstRecord(record.player, data.player, profile.player, profile.user, record.user, data.user);
  const member = firstRecord(
    record.member,
    data.member,
    profile.member,
    record.allianceMember,
    data.allianceMember,
    profile.allianceMember,
    record.membership,
    data.membership,
    profile.membership,
  );
  const alliance = firstRecord(
    record.alliance,
    data.alliance,
    profile.alliance,
    player.alliance,
    record.playerAlliance,
    data.playerAlliance,
    profile.playerAlliance,
    record.guild,
    data.guild,
    profile.guild,
    record.allianceInfo,
    data.allianceInfo,
    profile.allianceInfo,
    record.currentAlliance,
    data.currentAlliance,
    profile.currentAlliance,
  );
  const identitySources = [record, data, profile, player];
  const allianceSources = [record, data, profile, member];
  const statusSources = [member, alliance, record, data, profile];
  const allianceName = firstStringFrom(allianceSources, ["allianceName", "playerAllianceName", "guildName"])
    ?? firstStringFrom([alliance], ["name", "allianceName", "playerAllianceName", "guildName"]);
  const allianceTag = uppercase(
    firstStringFrom(allianceSources, [
      "allianceTag",
      "playerAllianceTag",
      "allianceTicker",
      "allianceShortName",
    ]) ?? firstStringFrom([alliance], [
      "tag",
      "ticker",
      "shortName",
    ]) ?? parseAllianceTag(allianceName),
  );
  return {
    id: firstStringFrom(identitySources, ["playerId", "userId", "id", "memberId"]),
    username: firstStringFrom(identitySources, ["username", "name", "playerName", "displayName", "userName"]),
    allianceTag,
    allianceName,
    status: normalizeStatus(firstStringFrom(statusSources, [
      "allianceRole",
      "role",
      "rank",
      "memberRole",
      "allianceRank",
      "membershipRole",
      "position",
      "status",
    ])),
    raw: record,
  };
}

export function normalizeAllianceRanking(row) {
  const record = asRecord(row);
  const tag = uppercase(firstStringFrom([record], ["tag", "allianceTag", "ticker", "shortName"]));
  if (!tag) return null;
  const totalOverall = numberFrom(record, ["totalOverall", "overall", "score", "power"]);
  return {
    allianceId: firstStringFrom([record], ["allianceId", "id"]),
    rank: numberFrom(record, ["rank"]),
    tag,
    name: firstStringFrom([record], ["name", "allianceName"]) || tag,
    memberCount: numberFrom(record, ["memberCount", "members"]),
    score: numberFrom(record, ["score"]) ?? totalOverall,
    totalMilitary: numberFrom(record, ["totalMilitary", "military"]),
    totalEconomy: numberFrom(record, ["totalEconomy", "economy"]),
    totalResearch: numberFrom(record, ["totalResearch", "research"]),
    totalOverall,
    raw: record,
  };
}

export function normalizeStatus(value) {
  const text = String(value || "").toLowerCase();
  if (text.includes("leader") || text === "l") return "leader";
  if (text.includes("deputy") || text.includes("vice") || text === "d") return "deputy";
  if (text.includes("officer") || text === "o") return "officer";
  if (text.includes("diplomat") || text === "dip") return "diplomat";
  return "member";
}

function parseBody(text) {
  if (!text) return null;
  return /^[\[{]/.test(text.trim()) ? JSON.parse(text) : text;
}

function apiError(status, data, pathName) {
  const message = data && typeof data === "object"
    ? data.error || data.message || data.code
    : typeof data === "string" ? data : "";
  const prefix = status === 429 ? "Nexus API 429" : `Private service ${status}`;
  return message ? `${prefix}: ${message}` : `${prefix} for ${pathName}`;
}

function defaultRateLimitDelayMs() {
  return RATE_LIMIT_RETRY_DELAY_MS;
}

function sessionExpiry(data) {
  const explicit = firstStringFrom([data], ["expiresAt", "expires_at", "sessionExpiresAt"]);
  const parsed = Date.parse(explicit || "");
  if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
  const ttl = Number(data?.ttlSeconds || data?.expiresIn || 900);
  return new Date(Date.now() + Math.max(60, ttl) * 1000).toISOString();
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function hmac(secret, value) {
  return crypto.createHmac("sha256", secret).update(value).digest("hex");
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function notifyRateLimitRetry(retry) {
  const onRetry = retryProgressStore.getStore()?.onRetry;
  if (!onRetry) return;
  try {
    await onRetry(retry);
  } catch (error) {
    logError("nexus.request.rateLimitNotice.failed", error, retry);
  }
}

function firstArray(data, keys) {
  for (const key of keys) {
    const value = asRecord(data)[key];
    if (Array.isArray(value)) return value;
  }
  return Array.isArray(data) ? data : [];
}

function firstRecord(...values) {
  return values.find((value) => value && typeof value === "object" && !Array.isArray(value)) || {};
}

function asRecord(value) {
  return value && typeof value === "object" ? value : {};
}

function firstStringFrom(records, keys) {
  for (const record of records) {
    const value = stringFrom(record, keys);
    if (value) return value;
  }
  return null;
}

function stringFrom(record, keys) {
  for (const key of keys) {
    const value = record?.[key];
    if (value != null && value !== "") return String(value);
  }
  return null;
}

function numberFrom(record, keys) {
  for (const key of keys) {
    const value = record?.[key];
    if (value != null && value !== "") {
      const number = Number(value);
      if (Number.isFinite(number)) return number;
    }
  }
  return null;
}

function uppercase(value) {
  return value ? String(value).trim().toUpperCase() : null;
}

function parseAllianceTag(value) {
  const match = String(value || "").match(/\[([A-Za-z0-9]{2,8})\]/);
  return match ? match[1] : null;
}

function mergePlayers(base, profile) {
  if (!profile) return base;
  return {
    id: profile.id || base.id,
    username: profile.username || base.username,
    allianceTag: profile.allianceTag || base.allianceTag,
    allianceName: profile.allianceName || base.allianceName,
    status: profile.status && profile.status !== "member" ? profile.status : base.status || profile.status || "member",
    raw: profile.raw || base.raw,
  };
}
