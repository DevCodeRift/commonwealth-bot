import path from "node:path";
import dotenv from "dotenv";

dotenv.config();

export function loadConfig() {
  return {
    discordToken: required("DISCORD_TOKEN"),
    discordClientId: process.env.DISCORD_CLIENT_ID || null,
    discordGuildId: process.env.DISCORD_GUILD_ID || null,
    coreServiceUrl: required("CORE_SERVICE_URL").replace(/\/+$/, ""),
    serviceInstanceId: required("SERVICE_INSTANCE_ID"),
    serviceInstanceKey: required("SERVICE_INSTANCE_KEY"),
    serviceTimeoutMs: Math.max(5000, Number(process.env.SERVICE_TIMEOUT_MS || 30000)),
    serviceSessionRefreshMinutes: Math.max(1, Number(process.env.SERVICE_SESSION_REFRESH_MINUTES || 10)),
    dataDir: process.env.DATA_DIR || path.join(process.cwd(), "data"),
    port: Number(process.env.PORT || 3000),
    voteAllowedStatuses: csv(process.env.VOTE_ALLOWED_STATUSES || "leader,deputy,officer,diplomat").map((item) => item.toLowerCase()),
    verifyRequirePlayerLookup: process.env.VERIFY_REQUIRE_PLAYER_LOOKUP === "true",
    adminRoles: csv(process.env.BOT_ADMIN_ROLES || "Admin,Commonwealth Admin"),
    alliancePowerRefreshMinutes: Math.max(0, Number(process.env.ALLIANCE_POWER_REFRESH_MINUTES || 60)),
    alliancePowerRefreshOnStartup: process.env.ALLIANCE_POWER_REFRESH_ON_STARTUP !== "false",
    alliancePowerMinRefreshSeconds: Math.max(0, Number(process.env.ALLIANCE_POWER_MIN_REFRESH_SECONDS || 900)),
    syncVerifiedMembersOnStartup: process.env.SYNC_VERIFIED_MEMBERS_ON_STARTUP !== "false",
    verificationReminderChannelId: process.env.VERIFICATION_REMINDER_CHANNEL_ID || "",
    verificationReminderHours: Math.max(1, Number(process.env.VERIFICATION_REMINDER_HOURS || 24)),
    verificationReminderCheckMinutes: Math.max(1, Number(process.env.VERIFICATION_REMINDER_CHECK_MINUTES || 15)),
  };
}

function required(name) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable ${name}.`);
  }
  return value;
}

function csv(value) {
  return String(value || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}
