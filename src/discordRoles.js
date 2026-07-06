import { PermissionFlagsBits } from "discord.js";
import { logError, logInfo, logWarn, summarizePlayer } from "./logger.js";

export const STATUS_LABELS = {
  leader: "Leader",
  deputy: "Deputy",
  officer: "Officer",
  diplomat: "Diplomat",
  member: "Member",
};

export const STATUS_SHORT = {
  leader: "L",
  deputy: "D",
  officer: "O",
  diplomat: "Dip",
  member: "M",
};

export const COMMONWEALTH_ROLES = {
  member: "Commonwealth Member",
  guest: "Commonwealth Guest",
  ambassador: "Commonwealth Ambassador",
};

export const COMMONWEALTH_STATUS_ROLES = Object.fromEntries(
  Object.entries(STATUS_LABELS).map(([status, label]) => [status, `Commonwealth ${label}`]),
);

const SYNC_MANAGED_GLOBAL_ROLES = new Set([
  COMMONWEALTH_ROLES.member,
  COMMONWEALTH_ROLES.guest,
  ...Object.values(COMMONWEALTH_STATUS_ROLES),
]);

export async function applyVerifiedMember({ guild, member, player, store }) {
  return syncVerifiedMember({ guild, member, verified: player, store });
}

export async function syncVerifiedMembers({ guild, store }) {
  const members = await store.members();
  const summary = {
    synced: 0,
    missing: 0,
    failed: 0,
    member: 0,
    guest: 0,
  };

  for (const [discordId, verified] of Object.entries(members)) {
    let guildMember = null;
    try {
      guildMember = await guild.members.fetch(discordId);
    } catch {
      summary.missing += 1;
      continue;
    }

    try {
      const result = await syncVerifiedMember({ guild, member: guildMember, verified, store });
      members[discordId] = {
        ...verified,
        currentAccess: result.access,
        lastSyncedAt: new Date().toISOString(),
      };
      summary.synced += 1;
      summary[result.access] += 1;
    } catch (error) {
      summary.failed += 1;
      logError("discordRoles.syncMember.failed", error, { guildId: guild.id, memberId: discordId });
    }
  }

  await store.saveMembers(members);
  return summary;
}

export async function syncVerifiedMember({ guild, member, verified, store }) {
  if (!guild.members.me?.permissions.has(PermissionFlagsBits.ManageRoles)) {
    logWarn("discordRoles.missingManageRoles", { guildId: guild.id, memberId: member.id, player: summarizePlayer(verified) });
    throw new Error("Bot is missing Manage Roles permission.");
  }

  const tag = verified.allianceTag;
  if (!tag) {
    logWarn("discordRoles.missingAllianceTag", { guildId: guild.id, memberId: member.id, player: summarizePlayer(verified) });
    throw new Error("Could not determine the player's alliance tag.");
  }
  const status = normalizeStatus(verified.status);
  const isCommonwealthMember = await isIncludedAlliance(store, tag);
  const desiredRoles = uniqueRoles(isCommonwealthMember
    ? [
        await ensureRole(guild, COMMONWEALTH_ROLES.member),
        await ensureRole(guild, COMMONWEALTH_STATUS_ROLES[status]),
        await ensureRole(guild, tag),
        await ensureRole(guild, `${tag} ${STATUS_LABELS[status]}`),
      ]
    : [
        await ensureRole(guild, COMMONWEALTH_ROLES.guest),
      ]);

  logInfo("discordRoles.apply.start", {
    guildId: guild.id,
    memberId: member.id,
    player: summarizePlayer(verified),
    normalizedStatus: status,
    access: isCommonwealthMember ? "member" : "guest",
  });

  const desiredIds = new Set(desiredRoles.map((role) => role.id));
  const staleRoles = await managedRolesToRemove(member, desiredIds, store);
  if (staleRoles.length) {
    await member.roles.remove(staleRoles);
    logInfo("discordRoles.roles.removed", {
      guildId: guild.id,
      memberId: member.id,
      roles: staleRoles.map(roleSummary),
    });
  }

  await member.roles.add(desiredRoles);
  logInfo("discordRoles.roles.added", {
    guildId: guild.id,
    memberId: member.id,
    roles: desiredRoles.map(roleSummary),
  });
  await rememberRoles(store, desiredRoles);

  const nickname = verifiedNickname({ tag, status, username: verified.username, isCommonwealthMember });
  if (guild.members.me?.permissions.has(PermissionFlagsBits.ManageNicknames)) {
    try {
      await member.setNickname(nickname.slice(0, 32));
      logInfo("discordRoles.nickname.set", { guildId: guild.id, memberId: member.id, nickname: nickname.slice(0, 32) });
    } catch (error) {
      logError("discordRoles.nickname.failed", error, { guildId: guild.id, memberId: member.id, nickname: nickname.slice(0, 32) });
    }
  } else {
    logWarn("discordRoles.missingManageNicknames", { guildId: guild.id, memberId: member.id });
  }

  return {
    access: isCommonwealthMember ? "member" : "guest",
    status,
    nickname: nickname.slice(0, 32),
    roles: desiredRoles.map(roleSummary),
  };
}

export async function ensureCommonwealthRoles(guild, store) {
  const roles = [];
  for (const name of uniqueValues([
    COMMONWEALTH_ROLES.member,
    COMMONWEALTH_ROLES.guest,
    COMMONWEALTH_ROLES.ambassador,
    ...Object.values(COMMONWEALTH_STATUS_ROLES),
  ])) {
    roles.push(await ensureRole(guild, name));
  }
  await rememberRoles(store, roles);
  return roles;
}

export function normalizeStatus(value) {
  const text = String(value || "").toLowerCase();
  return STATUS_LABELS[text] ? text : "member";
}

export function verifiedNickname({ tag, status, username, isCommonwealthMember = true }) {
  const name = String(username || "Unknown").trim() || "Unknown";
  if (!isCommonwealthMember) return `[Guest] ${name}`;
  return `[${tag}-${STATUS_SHORT[normalizeStatus(status)]}] ${name}`;
}

async function isIncludedAlliance(store, tag) {
  const alliance = await store.getAlliance(tag);
  return Boolean(alliance && alliance.included !== false);
}

async function managedRolesToRemove(member, desiredIds, store) {
  const index = await store.roleIndex();
  return member.roles.cache
    .filter((role) => index[role.id] && isSyncManagedRoleName(index[role.id]) && !desiredIds.has(role.id))
    .map((role) => role);
}

function isSyncManagedRoleName(name) {
  if (SYNC_MANAGED_GLOBAL_ROLES.has(name)) return true;
  const statusLabels = Object.values(STATUS_LABELS).join("|");
  return new RegExp(`^[A-Z0-9_-]{2,8}( (${statusLabels}))?$`).test(name);
}

function uniqueRoles(roles) {
  return [...new Map(roles.map((role) => [role.id, role])).values()];
}

function uniqueValues(values) {
  return [...new Set(values)];
}

async function ensureRole(guild, name) {
  const existing = guild.roles.cache.find((role) => role.name === name);
  if (existing) {
    logInfo("discordRoles.role.exists", { guildId: guild.id, role: roleSummary(existing) });
    return existing;
  }
  const created = await guild.roles.create({
    name,
    reason: "Commonwealth verification role",
  });
  logInfo("discordRoles.role.created", { guildId: guild.id, role: roleSummary(created) });
  return created;
}

async function rememberRoles(store, roles) {
  const index = await store.roleIndex();
  for (const role of roles) {
    index[role.id] = role.name;
  }
  await store.saveRoleIndex(index);
}

function roleSummary(role) {
  return {
    id: role.id,
    name: role.name,
  };
}
