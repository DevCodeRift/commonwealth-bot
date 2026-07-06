import http from "node:http";
import { Client, Events, GatewayIntentBits, REST, Routes } from "discord.js";
import { refreshAlliancePowersOnStartup, startAlliancePowerRefresh } from "./alliancePower.js";
import { loadConfig } from "./config.js";
import { commandDefinitions, handleInteraction } from "./commands.js";
import { syncVerifiedMembers } from "./discordRoles.js";
import { logError, logInfo } from "./logger.js";
import { NexusClient } from "./nexusClient.js";
import { handleMemberJoin, startVerificationReminderLoop } from "./onboarding.js";
import { updateCommonwealthSharesPanel } from "./serverSetup.js";
import { Store } from "./store.js";

const config = loadConfig();
const store = new Store(config.dataDir);
await store.init();

const nexus = new NexusClient({
  serviceUrl: config.coreServiceUrl,
  instanceId: config.serviceInstanceId,
  instanceKey: config.serviceInstanceKey,
  clientVersion: process.env.npm_package_version || "0.1.0",
  timeoutMs: config.serviceTimeoutMs,
});

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
  ],
});

client.once(Events.ClientReady, () => {
  onReady().catch((error) => {
    logError("startup.failed", error);
    process.exitCode = 1;
    client.destroy();
    setTimeout(() => process.exit(1), 100).unref?.();
  });
});

async function onReady() {
  console.log(`Commonwealth service logged in as ${client.user.tag}`);
  await nexus.validate(serviceContext());
  await registerCommands();
  const startupRefresh = await refreshAlliancePowersOnStartup({ store, nexus, config });
  if (startupRefresh) await refreshSharePanel();
  await syncVerifiedMembersOnStartup();
  startServiceSessionRefresh();
  startAlliancePowerRefresh({
    store,
    nexus,
    config,
    afterRefresh: async () => refreshSharePanel(),
  });
  startVerificationReminderLoop({ client, store, config });
}

client.on("interactionCreate", async (interaction) => {
  await handleInteraction({ interaction, store, nexus, config });
});

client.on(Events.GuildMemberAdd, async (member) => {
  try {
    await nexus.assertOperational({ event: "guildMemberAdd", guildId: member.guild.id });
    await handleMemberJoin({ member, store });
  } catch (error) {
    logError("guildMemberAdd.skipped", error, { guildId: member.guild.id, memberId: member.id });
  }
});

client.on("error", (error) => {
  console.error("Discord client error", error);
});

startHealthServer(config.port);
await client.login(config.discordToken);

async function registerCommands() {
  const body = commandDefinitions();
  const rest = new REST({ version: "10" }).setToken(config.discordToken);
  const clientId = config.discordClientId || client.user.id;
  if (config.discordGuildId) {
    await rest.put(Routes.applicationGuildCommands(clientId, config.discordGuildId), { body });
    console.log(`Registered ${body.length} guild slash commands.`);
  } else {
    await rest.put(Routes.applicationCommands(clientId), { body });
    console.log(`Registered ${body.length} global slash commands.`);
  }
}

function startHealthServer(port) {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, app: "commonwealth-service", serviceReady: nexus.operational }));
  });
  server.listen(port, () => {
    console.log(`Health server listening on ${port}`);
  });
}

async function refreshSharePanel() {
  const guild = await primaryGuild();
  if (!guild) return;
  await updateCommonwealthSharesPanel({ guild, store });
}

async function syncVerifiedMembersOnStartup() {
  if (!config.syncVerifiedMembersOnStartup) return;
  const guild = await primaryGuild();
  if (!guild) return;
  try {
    const result = await syncVerifiedMembers({ guild, store });
    logInfo("startup.syncVerifiedMembers.complete", result);
  } catch (error) {
    logError("startup.syncVerifiedMembers.failed", error, { guildId: guild.id });
  }
}

async function primaryGuild() {
  const guild = config.discordGuildId
    ? await client.guilds.fetch(config.discordGuildId).catch(() => null)
    : client.guilds.cache.first();
  return guild || null;
}

function startServiceSessionRefresh() {
  const intervalMs = config.serviceSessionRefreshMinutes * 60 * 1000;
  const timer = setInterval(async () => {
    try {
      await nexus.validate(serviceContext());
    } catch (error) {
      logError("service.session.refresh.failed", error);
    }
  }, intervalMs);
  timer.unref?.();
  logInfo("service.session.refresh.started", { minutes: config.serviceSessionRefreshMinutes });
  return timer;
}

function serviceContext() {
  return {
    discordClientId: client.user?.id || config.discordClientId || null,
    guildId: config.discordGuildId || null,
  };
}
