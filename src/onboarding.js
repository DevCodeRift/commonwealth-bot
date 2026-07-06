import { logError, logInfo } from "./logger.js";

const OPEN_EMBASSY_CHANNEL = "open-embassy";

export async function handleMemberJoin({ member, store }) {
  if (member.user?.bot) return;
  await recordMemberJoin({ member, store });
  await sendWelcomeMessage(member);
}

export function startVerificationReminderLoop({ client, store, config }) {
  const intervalMs = config.verificationReminderCheckMinutes * 60 * 1000;
  const run = async () => {
    try {
      await processVerificationReminders({ client, store, config });
    } catch (error) {
      logError("onboarding.reminders.failed", error);
    }
  };
  setTimeout(run, 30 * 1000).unref?.();
  const timer = setInterval(run, intervalMs);
  timer.unref?.();
  logInfo("onboarding.reminders.started", {
    reminderHours: config.verificationReminderHours,
    checkMinutes: config.verificationReminderCheckMinutes,
    channelId: config.verificationReminderChannelId,
  });
  return timer;
}

async function recordMemberJoin({ member, store }) {
  const reminders = await store.onboardingReminders();
  const existing = reminders[member.id] || {};
  reminders[member.id] = {
    discordId: member.id,
    discordTag: member.user?.tag || null,
    guildId: member.guild.id,
    joinedAt: existing.joinedAt || member.joinedAt?.toISOString() || new Date().toISOString(),
    remindedAt: existing.remindedAt || null,
    verifiedAt: existing.verifiedAt || null,
  };
  await store.saveOnboardingReminders(reminders);
  logInfo("onboarding.join.recorded", { guildId: member.guild.id, memberId: member.id });
}

async function sendWelcomeMessage(member) {
  const openEmbassy = member.guild.channels.cache.find((channel) => channel.name === OPEN_EMBASSY_CHANNEL);
  const embassyTarget = openEmbassy ? `<#${openEmbassy.id}>` : "#open-embassy";
  const message = [
    `Welcome to ${member.guild.name}.`,
    "",
    `For diplomatic talks, go to ${embassyTarget} and open an embassy ticket.`,
    "If you are a member of a Commonwealth alliance, use `/verify username` to verify your Nexus account and get access.",
  ].join("\n");

  try {
    await member.send(message);
    logInfo("onboarding.welcome.dmSent", { guildId: member.guild.id, memberId: member.id });
    return;
  } catch (error) {
    logError("onboarding.welcome.dmFailed", error, { guildId: member.guild.id, memberId: member.id });
  }

  const fallbackChannel = member.guild.systemChannel;
  if (!fallbackChannel) return;
  try {
    await fallbackChannel.send(`${member}\n${message}`);
    logInfo("onboarding.welcome.systemSent", { guildId: member.guild.id, memberId: member.id, channelId: fallbackChannel.id });
  } catch (error) {
    logError("onboarding.welcome.systemFailed", error, { guildId: member.guild.id, memberId: member.id, channelId: fallbackChannel.id });
  }
}

export async function markMemberVerified({ store, discordId }) {
  const reminders = await store.onboardingReminders();
  if (!reminders[discordId]) return;
  reminders[discordId] = {
    ...reminders[discordId],
    verifiedAt: new Date().toISOString(),
  };
  await store.saveOnboardingReminders(reminders);
}

async function processVerificationReminders({ client, store, config }) {
  const reminders = await store.onboardingReminders();
  const verifiedMembers = await store.members();
  const now = Date.now();
  const thresholdMs = config.verificationReminderHours * 60 * 60 * 1000;
  let changed = false;
  let sent = 0;

  for (const [discordId, record] of Object.entries(reminders)) {
    if (record.remindedAt || record.verifiedAt || verifiedMembers[discordId]) {
      if (verifiedMembers[discordId] && !record.verifiedAt) {
        reminders[discordId] = { ...record, verifiedAt: verifiedMembers[discordId].verifiedAt || new Date().toISOString() };
        changed = true;
      }
      continue;
    }
    const joinedAt = Date.parse(record.joinedAt || "");
    if (!Number.isFinite(joinedAt) || now - joinedAt < thresholdMs) continue;

    await sendVerificationReminder({ client, config, record });
    reminders[discordId] = {
      ...record,
      remindedAt: new Date().toISOString(),
    };
    changed = true;
    sent += 1;
  }

  if (changed) await store.saveOnboardingReminders(reminders);
  if (sent) logInfo("onboarding.reminders.sent", { sent });
}

async function sendVerificationReminder({ client, config, record }) {
  const message = [
    "You have not verified in The Commonwealth Discord yet.",
    "If you are a member of a Commonwealth alliance, use `/verify username` to verify your Nexus account and get access.",
  ].join("\n");

  try {
    const user = await client.users.fetch(record.discordId);
    await user.send(message);
    logInfo("onboarding.reminder.dmSent", { guildId: record.guildId, memberId: record.discordId });
  } catch (error) {
    logError("onboarding.reminder.dmFailed", error, { guildId: record.guildId, memberId: record.discordId });
  }

  if (config.verificationReminderChannelId) {
    try {
      const channel = await client.channels.fetch(config.verificationReminderChannelId);
      if (channel?.isTextBased()) {
        await channel.send(`<@${record.discordId}> ${message}`);
        logInfo("onboarding.reminder.channelSent", {
          guildId: record.guildId,
          memberId: record.discordId,
          channelId: config.verificationReminderChannelId,
        });
      }
    } catch (error) {
      logError("onboarding.reminder.channelFailed", error, {
        guildId: record.guildId,
        memberId: record.discordId,
        channelId: config.verificationReminderChannelId,
      });
    }
  }
}
