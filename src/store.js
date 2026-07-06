import fs from "node:fs/promises";
import path from "node:path";

export class Store {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.allianceDir = path.join(dataDir, "alliances");
  }

  async init() {
    await fs.mkdir(this.allianceDir, { recursive: true });
    await this.seedAlliances();
    await this.ensureJson("members.json", {});
    await this.ensureJson("pending-verifications.json", {});
    await this.ensureJson("onboarding-reminders.json", {});
    await this.ensureJson("polls.json", {});
    await this.ensureJson("role-index.json", {});
  }

  async allAlliances() {
    const files = await fs.readdir(this.allianceDir);
    const rows = [];
    for (const file of files.filter((item) => item.endsWith(".json"))) {
      rows.push(await this.readJson(path.join("alliances", file), null));
    }
    return rows.filter(Boolean).sort((left, right) => left.tag.localeCompare(right.tag));
  }

  async getAlliance(tag) {
    return this.readJson(path.join("alliances", `${normalizeTag(tag)}.json`), null);
  }

  async saveAlliance(alliance) {
    const tag = normalizeTag(alliance.tag);
    await this.writeJson(path.join("alliances", `${tag}.json`), {
      tag,
      name: alliance.name || tag,
      power: Math.max(0, Number(alliance.power || 0)),
      included: alliance.included !== false,
      allies: [...new Set((alliance.allies || []).map(normalizeTag).filter(Boolean))].filter((item) => item !== tag).sort(),
      allianceId: alliance.allianceId || null,
      rank: finiteNumberOrNull(alliance.rank),
      memberCount: finiteNumberOrNull(alliance.memberCount),
      totalMilitary: finiteNumberOrNull(alliance.totalMilitary),
      totalEconomy: finiteNumberOrNull(alliance.totalEconomy),
      totalResearch: finiteNumberOrNull(alliance.totalResearch),
      totalOverall: finiteNumberOrNull(alliance.totalOverall),
      powerUpdatedAt: alliance.powerUpdatedAt || null,
    });
  }

  async deleteAlliance(tag) {
    await fs.rm(path.join(this.allianceDir, `${normalizeTag(tag)}.json`), { force: true });
  }

  async members() {
    return this.readJson("members.json", {});
  }

  async saveMembers(value) {
    await this.writeJson("members.json", value);
  }

  async pendingVerifications() {
    return this.readJson("pending-verifications.json", {});
  }

  async savePendingVerifications(value) {
    await this.writeJson("pending-verifications.json", value);
  }

  async onboardingReminders() {
    return this.readJson("onboarding-reminders.json", {});
  }

  async saveOnboardingReminders(value) {
    await this.writeJson("onboarding-reminders.json", value);
  }

  async polls() {
    return this.readJson("polls.json", {});
  }

  async savePolls(value) {
    await this.writeJson("polls.json", value);
  }

  async roleIndex() {
    return this.readJson("role-index.json", {});
  }

  async saveRoleIndex(value) {
    await this.writeJson("role-index.json", value);
  }

  async readJson(relativePath, fallback) {
    try {
      return JSON.parse(await fs.readFile(path.join(this.dataDir, relativePath), "utf8"));
    } catch {
      return fallback;
    }
  }

  async writeJson(relativePath, value) {
    const fullPath = path.join(this.dataDir, relativePath);
    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.writeFile(fullPath, `${JSON.stringify(value, null, 2)}\n`);
  }

  async ensureJson(relativePath, fallback) {
    const existing = await this.readJson(relativePath, null);
    if (existing == null) {
      await this.writeJson(relativePath, fallback);
    }
  }

  async seedAlliances() {
    const existing = await fs.readdir(this.allianceDir).catch(() => []);
    if (existing.some((file) => file.endsWith(".json"))) {
      return;
    }
    const seedPath = path.join(process.cwd(), "seed", "alliances.json");
    const seed = JSON.parse(await fs.readFile(seedPath, "utf8"));
    for (const alliance of seed) {
      await this.saveAlliance(alliance);
    }
  }
}

export function normalizeTag(tag) {
  return String(tag || "").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "");
}

function finiteNumberOrNull(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}
