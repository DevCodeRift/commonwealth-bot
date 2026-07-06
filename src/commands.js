import {
  ActionRowBuilder,
  EmbedBuilder,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";
import crypto from "node:crypto";
import { hasStoredAlliancePowers, isRateLimitError, refreshAlliancePowers } from "./alliancePower.js";
import { applyVerifiedMember, syncVerifiedMembers } from "./discordRoles.js";
import {
  EMBASSY_NAME_FIELD_ID,
  EMBASSY_PANEL_BUTTON_ID,
  EMBASSY_PANEL_MODAL_ID,
  EMBASSY_TAG_FIELD_ID,
  setupCommonwealthServer,
  createEmbassyTicket,
  updateCommonwealthInfoPanel,
  updateCommonwealthSharesPanel,
  findVotesChannel,
} from "./serverSetup.js";
import { logError, logInfo, logWarn, summarizePlayer } from "./logger.js";
import { normalizePlayer, normalizeStatus, withNexusRetryProgress } from "./nexusClient.js";
import { markMemberVerified } from "./onboarding.js";
import { normalizeTag } from "./store.js";
import { buildBloc, calculateVoteWeights, pollResults } from "./voting.js";
import {
  VOTE_CHOICES_FIELD_ID,
  VOTE_CREATE_ANONYMOUS_ID,
  VOTE_CREATE_KNOWN_ID,
  VOTE_CREATE_MODAL_PREFIX,
  VOTE_HOURS_FIELD_ID,
  VOTE_ROOT_FIELD_ID,
  VOTE_TITLE_FIELD_ID,
  pollPanelPayload,
} from "./voteVisuals.js";

export function commandDefinitions() {
  return [
    new SlashCommandBuilder()
      .setName("verify")
      .setDescription("Start Nexus in-game verification.")
      .addStringOption((option) => option.setName("username").setDescription("Your exact Nexus username").setRequired(true)),
    new SlashCommandBuilder()
      .setName("verify-code")
      .setDescription("Finish Nexus verification with the code sent in-game.")
      .addStringOption((option) => option.setName("code").setDescription("Verification code").setRequired(true)),
    new SlashCommandBuilder()
      .setName("whois")
      .setDescription("Show live Nexus alliance details.")
      .addStringOption((option) => option.setName("query").setDescription("Alliance ID, tag, or name").setRequired(true)),
    new SlashCommandBuilder()
      .setName("alliance")
      .setDescription("Manage Commonwealth alliance power data.")
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
      .addSubcommand((cmd) => cmd.setName("list").setDescription("List alliance power records."))
      .addSubcommand((cmd) => cmd.setName("set").setDescription("Add or update an alliance.")
        .addStringOption((option) => option.setName("tag").setDescription("Alliance tag").setRequired(true))
        .addStringOption((option) => option.setName("name").setDescription("Alliance name").setRequired(true))
        .addIntegerOption((option) => option.setName("power").setDescription("Fallback manual power; live Nexus refresh overrides this"))
        .addBooleanOption((option) => option.setName("included").setDescription("Included by default")))
      .addSubcommand((cmd) => cmd.setName("ally").setDescription("Link two alliances as powerbloc allies.")
        .addStringOption((option) => option.setName("tag").setDescription("Alliance tag").setRequired(true))
        .addStringOption((option) => option.setName("ally").setDescription("Ally tag").setRequired(true)))
      .addSubcommand((cmd) => cmd.setName("unally").setDescription("Remove an ally link.")
        .addStringOption((option) => option.setName("tag").setDescription("Alliance tag").setRequired(true))
        .addStringOption((option) => option.setName("ally").setDescription("Ally tag").setRequired(true)))
      .addSubcommand((cmd) => cmd.setName("remove").setDescription("Remove an alliance record.")
        .addStringOption((option) => option.setName("tag").setDescription("Alliance tag").setRequired(true)))
      .addSubcommand((cmd) => cmd.setName("refresh-powers").setDescription("Refresh configured alliance powers from live Nexus rankings.")),
    new SlashCommandBuilder()
      .setName("commonwealth")
      .setDescription("Set up and sync Commonwealth server access.")
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
      .addSubcommand((cmd) => cmd.setName("setup").setDescription("Create Commonwealth roles, categories, and channels."))
      .addSubcommand((cmd) => cmd.setName("sync").setDescription("Sync all verified members and refresh public info."))
      .addSubcommand((cmd) => cmd.setName("info").setDescription("Refresh the public Commonwealth member list.")),
    new SlashCommandBuilder()
      .setName("embassy")
      .setDescription("Open an embassy ticket with the Commonwealth.")
      .addSubcommand((cmd) => cmd.setName("open").setDescription("Open a private embassy channel.")
        .addStringOption((option) => option.setName("tag").setDescription("Alliance tag").setRequired(true))
        .addStringOption((option) => option.setName("name").setDescription("Alliance or embassy name"))),
    new SlashCommandBuilder()
      .setName("vote")
      .setDescription("Create and cast weighted Commonwealth votes.")
      .addSubcommand((cmd) => cmd.setName("weights").setDescription("Show current alliance voting weights.")
        .addStringOption((option) => option.setName("root").setDescription("Optional root alliance tag for a powerbloc")))
      .addSubcommand((cmd) => cmd.setName("create").setDescription("Create a weighted vote.")
        .addStringOption((option) => option.setName("title").setDescription("Vote title").setRequired(true))
        .addStringOption((option) => option.setName("choices").setDescription("Comma-separated choices").setRequired(true))
        .addStringOption((option) => option.setName("root").setDescription("Optional root alliance tag for powerbloc"))
        .addIntegerOption((option) => option.setName("total-votes").setDescription("Total voting points, default 99"))
        .addIntegerOption((option) => option.setName("hours").setDescription("Hours until close"))
        .addBooleanOption((option) => option.setName("anonymous").setDescription("Hide which alliance cast each ballot")))
      .addSubcommand((cmd) => cmd.setName("cast").setDescription("Cast your alliance's weighted ballot.")
        .addStringOption((option) => option.setName("poll").setDescription("Poll ID").setRequired(true))
        .addStringOption((option) => option.setName("choice").setDescription("Choice text").setRequired(true)))
      .addSubcommand((cmd) => cmd.setName("results").setDescription("Show weighted poll results.")
        .addStringOption((option) => option.setName("poll").setDescription("Poll ID").setRequired(true)))
      .addSubcommand((cmd) => cmd.setName("close").setDescription("Close a poll.")
        .addStringOption((option) => option.setName("poll").setDescription("Poll ID").setRequired(true))),
  ].map((command) => command.toJSON());
}

export async function handleInteraction({ interaction, store, nexus, config }) {
  try {
    if (!nexus.operational) {
      throw new Error("Service authorization is not ready. Ask an admin to check the deployment.");
    }
    return await withNexusRetryProgress((retry) => notifyInteractionNexusRetry(interaction, retry), async () => {
      if (interaction.isButton()) return await handleButtonInteraction(interaction, store, nexus, config);
      if (interaction.isModalSubmit()) return await handleModalInteraction(interaction, store, nexus, config);
      if (!interaction.isChatInputCommand()) return;
      if (interaction.commandName === "verify") return await verifyStart(interaction, store, nexus, config);
      if (interaction.commandName === "verify-code") return await verifyCode(interaction, store, nexus);
      if (interaction.commandName === "whois") return await whoisCommand(interaction, store, nexus);
      if (interaction.commandName === "alliance") return await allianceCommand(interaction, store, nexus, config);
      if (interaction.commandName === "commonwealth") return await commonwealthCommand(interaction, store, nexus, config);
      if (interaction.commandName === "embassy") return await embassyCommand(interaction, store);
      if (interaction.commandName === "vote") return await voteCommand(interaction, store, nexus, config);
    });
  } catch (error) {
    await replyWithInteractionError(interaction, error);
  }
}

async function handleButtonInteraction(interaction, store, nexus, config) {
  if (interaction.customId === EMBASSY_PANEL_BUTTON_ID) {
    return showEmbassyModal(interaction);
  }
  if (interaction.customId === VOTE_CREATE_KNOWN_ID || interaction.customId === VOTE_CREATE_ANONYMOUS_ID) {
    return showVoteCreateModal(interaction, store, config, interaction.customId === VOTE_CREATE_ANONYMOUS_ID);
  }
  if (interaction.customId.startsWith("commonwealth:vote:cast:")) {
    return castVoteFromButton(interaction, store, nexus, config);
  }
}

async function showEmbassyModal(interaction) {
  const modal = new ModalBuilder()
    .setCustomId(EMBASSY_PANEL_MODAL_ID)
    .setTitle("Open Embassy");

  const tagInput = new TextInputBuilder()
    .setCustomId(EMBASSY_TAG_FIELD_ID)
    .setLabel("Alliance tag")
    .setPlaceholder("ALP")
    .setRequired(true)
    .setMaxLength(12)
    .setStyle(TextInputStyle.Short);

  const nameInput = new TextInputBuilder()
    .setCustomId(EMBASSY_NAME_FIELD_ID)
    .setLabel("Alliance or clan name")
    .setPlaceholder("Navigators")
    .setRequired(false)
    .setMaxLength(80)
    .setStyle(TextInputStyle.Short);

  modal.addComponents(
    new ActionRowBuilder().addComponents(tagInput),
    new ActionRowBuilder().addComponents(nameInput),
  );

  await interaction.showModal(modal);
}

async function handleModalInteraction(interaction, store, nexus, config) {
  if (interaction.customId === EMBASSY_PANEL_MODAL_ID) return handleEmbassyModal(interaction, store);
  if (interaction.customId.startsWith(`${VOTE_CREATE_MODAL_PREFIX}:`)) return handleVoteCreateModal(interaction, store, nexus, config);
}

async function handleEmbassyModal(interaction, store) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const tag = normalizeTag(interaction.fields.getTextInputValue(EMBASSY_TAG_FIELD_ID));
  const name = interaction.fields.getTextInputValue(EMBASSY_NAME_FIELD_ID) || tag;
  const channel = await createEmbassyTicket({
    guild: interaction.guild,
    opener: interaction.member,
    store,
    allianceTag: tag,
    name,
  });
  await interaction.editReply(`Opened embassy ticket: ${channel}.`);
}

async function showVoteCreateModal(interaction, store, config, anonymous) {
  ensureVoteCreator(interaction, await store.members(), config);
  const modal = new ModalBuilder()
    .setCustomId(`${VOTE_CREATE_MODAL_PREFIX}:${anonymous ? "anonymous" : "known"}`)
    .setTitle(anonymous ? "Create Anonymous Vote" : "Create Known Vote");

  modal.addComponents(
    new ActionRowBuilder().addComponents(new TextInputBuilder()
      .setCustomId(VOTE_TITLE_FIELD_ID)
      .setLabel("Vote title")
      .setRequired(true)
      .setMaxLength(120)
      .setStyle(TextInputStyle.Short)),
    new ActionRowBuilder().addComponents(new TextInputBuilder()
      .setCustomId(VOTE_CHOICES_FIELD_ID)
      .setLabel("Choices, comma-separated")
      .setPlaceholder("Accept, Reject, Abstain")
      .setRequired(true)
      .setMaxLength(500)
      .setStyle(TextInputStyle.Paragraph)),
    new ActionRowBuilder().addComponents(new TextInputBuilder()
      .setCustomId(VOTE_HOURS_FIELD_ID)
      .setLabel("Hours until close")
      .setPlaceholder("24")
      .setRequired(false)
      .setMaxLength(4)
      .setStyle(TextInputStyle.Short)),
    new ActionRowBuilder().addComponents(new TextInputBuilder()
      .setCustomId(VOTE_ROOT_FIELD_ID)
      .setLabel("Powerbloc root tag, optional")
      .setPlaceholder("ALP")
      .setRequired(false)
      .setMaxLength(12)
      .setStyle(TextInputStyle.Short)),
  );

  await interaction.showModal(modal);
}

async function handleVoteCreateModal(interaction, store, nexus, config) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  ensureVoteCreator(interaction, await store.members(), config);
  await refreshLivePowersForVote({ store, nexus, guild: interaction.guild });
  const anonymous = interaction.customId.endsWith(":anonymous");
  const title = interaction.fields.getTextInputValue(VOTE_TITLE_FIELD_ID).trim();
  const choices = parseChoices(interaction.fields.getTextInputValue(VOTE_CHOICES_FIELD_ID));
  const hoursText = interaction.fields.getTextInputValue(VOTE_HOURS_FIELD_ID).trim();
  const hours = hoursText ? Number(hoursText) : null;
  if (hours != null && (!Number.isFinite(hours) || hours < 1 || hours > 720)) {
    throw new Error("Hours must be between 1 and 720.");
  }
  const root = normalizeTag(interaction.fields.getTextInputValue(VOTE_ROOT_FIELD_ID));

  const poll = await createPollRecord({
    store,
    title,
    choices,
    root: root || null,
    totalVotes: 99,
    hours,
    anonymous,
    createdBy: interaction.user.id,
  });
  const channel = await findVotesChannel(interaction.guild, store);
  const message = await channel.send(await pollPanelPayload(store, poll));
  poll.channelId = channel.id;
  poll.messageId = message.id;
  await savePollRecord(store, poll);
  await interaction.editReply(`Created ${anonymous ? "anonymous" : "known"} vote in ${channel}: \`${poll.id}\`.`);
}

async function castVoteFromButton(interaction, store, nexus, config) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  await refreshLivePowersForVote({ store, nexus, guild: interaction.guild });
  const [, , , pollId, choiceIndexText] = interaction.customId.split(":");
  const polls = await store.polls();
  const poll = polls[pollId];
  if (!poll || !poll.open) throw new Error("Poll not found or already closed.");
  if (poll.closesAt && new Date(poll.closesAt).getTime() < Date.now()) throw new Error("Poll is closed.");
  const choice = poll.choices[Number(choiceIndexText)];
  if (!choice) throw new Error("Choice not found.");
  const verified = await castVerifiedBallot({ interaction, store, config, poll, choice });
  polls[poll.id] = poll;
  await store.savePolls(polls);
  await refreshPollMessage({ guild: interaction.guild, store, poll });
  await interaction.editReply(`Recorded [${normalizeTag(verified.allianceTag)}] vote for ${choice}.`);
}

async function verifyStart(interaction, store, nexus, config) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const username = interaction.options.getString("username", true).trim();
  const context = verifyContext(interaction, username);
  logInfo("verify.start", {
    ...context,
    nexusEnabled: nexus.enabled,
    requirePlayerLookup: config.verifyRequirePlayerLookup,
  });
  let player = null;
  if (nexus.enabled) {
    try {
      player = await nexus.findPlayer(username);
      logInfo("verify.lookup.complete", { ...context, player: summarizePlayer(player) });
    } catch (error) {
      logError("verify.lookup.failed", error, context);
      if (isRateLimitError(error) && config.verifyRequirePlayerLookup) {
        throw error;
      }
    }
  }
  if (config.verifyRequirePlayerLookup && !player) {
    logWarn("verify.lookup.requiredNoMatch", context);
    await interaction.editReply("I could not find that Nexus username in the rankings. Check spelling or ask an admin to disable strict lookup.");
    return;
  }

  const code = crypto.randomInt(100000, 999999).toString();
  const pending = await store.pendingVerifications();
  pending[interaction.user.id] = {
    username,
    code,
    player,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
  };
  await store.savePendingVerifications(pending);
  logInfo("verify.pending.saved", { ...context, player: summarizePlayer(player), expiresAt: pending[interaction.user.id].expiresAt });

  const body = [
    `Commonwealth Discord verification code: ${code}`,
    "Return to Discord and run /verify-code with this code.",
    "This code expires in 15 minutes.",
  ].join("\n");
  await nexus.sendMessage(username, body);
  logInfo("verify.message.sent", context);

  await interaction.editReply(`Sent an in-game Nexus message to ${username}. Use /verify-code with the code from that message.`);
}

async function verifyCode(interaction, store, nexus) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const code = interaction.options.getString("code", true).trim();
  const pending = await store.pendingVerifications();
  const request = pending[interaction.user.id];
  const context = verifyContext(interaction, request?.username || null);
  logInfo("verifyCode.start", { ...context, hasPending: Boolean(request), nexusEnabled: nexus.enabled });
  if (!request || request.code !== code) {
    logWarn("verifyCode.codeMismatch", { ...context, hasPending: Boolean(request) });
    await interaction.editReply("That code does not match your pending verification.");
    return;
  }
  if (new Date(request.expiresAt).getTime() < Date.now()) {
    delete pending[interaction.user.id];
    await store.savePendingVerifications(pending);
    logWarn("verifyCode.expired", { ...context, expiresAt: request.expiresAt });
    await interaction.editReply("That verification code expired. Run /verify again.");
    return;
  }

  let player = null;
  if (nexus.enabled) {
    let freshPlayer = null;
    let storedPlayer = null;
    try {
      freshPlayer = await nexus.findPlayer(request.username);
      logInfo("verifyCode.freshLookup.complete", { ...context, player: summarizePlayer(freshPlayer) });
    } catch (error) {
      logError("verifyCode.freshLookup.failed", error, context);
    }
    try {
      storedPlayer = request.player ? await nexus.enrichPlayer(request.player) : null;
      logInfo("verifyCode.storedLookup.complete", { ...context, player: summarizePlayer(storedPlayer) });
    } catch (error) {
      logError("verifyCode.storedLookup.failed", error, { ...context, storedPlayer: summarizePlayer(request.player) });
    }
    player = freshPlayer || storedPlayer;
  }
  player ||= normalizePlayer({ username: request.username, ...(request.player?.raw || request.player || {}) });
  if (!player.username) player.username = request.username;
  if (!player.allianceTag) {
    logWarn("verifyCode.missingAlliance", {
      ...context,
      player: summarizePlayer(player),
      pendingPlayer: summarizePlayer(request.player),
    });
    await interaction.editReply("Verification code matched, but I could not determine your alliance. Ask an admin to check the Nexus lookup.");
    return;
  }

  const roleResult = await applyVerifiedMember({ guild: interaction.guild, member: interaction.member, player, store });
  logInfo("verifyCode.rolesApplied", { ...context, player: summarizePlayer(player) });
  const members = await store.members();
  const previous = members[interaction.user.id] || {};
  const verifiedAt = new Date().toISOString();
  members[interaction.user.id] = {
    ...previous,
    discordId: interaction.user.id,
    discordTag: interaction.user.tag,
    username: player.username,
    allianceTag: player.allianceTag,
    allianceName: player.allianceName,
    status: player.status || "member",
    currentAccess: roleResult.access,
    verifiedAt,
    allianceHistory: appendAllianceHistory(previous.allianceHistory, {
      allianceTag: player.allianceTag,
      allianceName: player.allianceName,
      status: player.status || "member",
      verifiedAt,
    }),
  };
  await store.saveMembers(members);
  await markMemberVerified({ store, discordId: interaction.user.id });
  delete pending[interaction.user.id];
  await store.savePendingVerifications(pending);
  logInfo("verifyCode.complete", { ...context, player: summarizePlayer(player) });

  await interaction.editReply(`Verified as [${player.allianceTag}] ${player.username}.`);
}

async function whoisCommand(interaction, store, nexus) {
  await interaction.deferReply();
  const query = interaction.options.getString("query", true).trim();
  if (!nexus.enabled) throw new Error("Private service credentials are not configured.");
  const resolved = await resolveAllianceQuery({ store, nexus, query });
  if (!resolved?.alliance) {
    throw new Error(`Could not find alliance "${query}". Try an exact tag or alliance ID.`);
  }
  await interaction.editReply({ embeds: [allianceWhoisEmbed(resolved.alliance, resolved.ranking)] });
}

async function allianceCommand(interaction, store, nexus, config) {
  ensureAdmin(interaction, config);
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const sub = interaction.options.getSubcommand();
  if (sub === "list") {
    const alliances = await store.allAlliances();
    await interaction.editReply(codeBlock(alliances.map((item) =>
      `${item.included === false ? " " : "*"} [${item.tag}] ${item.name} power=${item.power} allies=${(item.allies || []).join(",") || "-"}`
    ).join("\n") || "No alliances configured."));
    return;
  }
  if (sub === "set") {
    const tag = normalizeTag(interaction.options.getString("tag", true));
    const existing = await store.getAlliance(tag);
    const fallbackPower = interaction.options.getInteger("power") ?? existing?.power ?? 0;
    await store.saveAlliance({
      ...existing,
      tag,
      name: interaction.options.getString("name", true),
      power: fallbackPower,
      included: interaction.options.getBoolean("included") ?? true,
      allies: existing?.allies || [],
    });
    const powerRefresh = await refreshLivePowersForVote({ store, nexus, guild: interaction.guild });
    const sync = await syncVerifiedMembers({ guild: interaction.guild, store });
    await updateCommonwealthInfoPanel({ guild: interaction.guild, store });
    await updateCommonwealthSharesPanel({ guild: interaction.guild, store });
    await interaction.editReply(`Saved [${tag}]. Refreshed ${formatPowerRefreshSummary(powerRefresh)}. Synced ${formatSyncSummary(sync)}.`);
    return;
  }
  if (sub === "ally" || sub === "unally") {
    const tag = normalizeTag(interaction.options.getString("tag", true));
    const allyTag = normalizeTag(interaction.options.getString("ally", true));
    const alliance = await requiredAlliance(store, tag);
    const ally = await requiredAlliance(store, allyTag);
    alliance.allies = sub === "ally"
      ? [...new Set([...(alliance.allies || []), ally.tag])].sort()
      : (alliance.allies || []).filter((item) => item !== ally.tag);
    await store.saveAlliance(alliance);
    await interaction.editReply(`${sub === "ally" ? "Linked" : "Unlinked"} [${tag}] and [${allyTag}].`);
    return;
  }
  if (sub === "remove") {
    const tag = normalizeTag(interaction.options.getString("tag", true));
    await store.deleteAlliance(tag);
    const sync = await syncVerifiedMembers({ guild: interaction.guild, store });
    await updateCommonwealthInfoPanel({ guild: interaction.guild, store });
    await updateCommonwealthSharesPanel({ guild: interaction.guild, store });
    await interaction.editReply(`Removed [${tag}]. Synced ${formatSyncSummary(sync)}.`);
    return;
  }
  if (sub === "refresh-powers") {
    const result = await refreshAlliancePowers({ store, nexus, force: true });
    await updateCommonwealthSharesPanel({ guild: interaction.guild, store });
    await interaction.editReply(codeBlock(formatPowerRefresh(result)));
  }
}

async function commonwealthCommand(interaction, store, nexus, config) {
  ensureAdmin(interaction, config);
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const sub = interaction.options.getSubcommand();
  if (sub === "setup") {
    await refreshLivePowersForVote({ store, nexus, guild: interaction.guild });
    const setup = await setupCommonwealthServer({ guild: interaction.guild, store });
    await interaction.editReply([
      "Commonwealth setup complete.",
      `Roles: ${setup.roles.length}`,
      `Categories: ${setup.categories.join(", ")}`,
      `Channels: ${setup.channels.map((channel) => `#${channel}`).join(", ")}`,
    ].join("\n"));
    return;
  }
  if (sub === "sync") {
    await refreshLivePowersForVote({ store, nexus, guild: interaction.guild });
    const sync = await syncVerifiedMembers({ guild: interaction.guild, store });
    await updateCommonwealthInfoPanel({ guild: interaction.guild, store });
    await updateCommonwealthSharesPanel({ guild: interaction.guild, store });
    await interaction.editReply(`Synced ${formatSyncSummary(sync)} and refreshed #commonwealth-info.`);
    return;
  }
  if (sub === "info") {
    await refreshLivePowersForVote({ store, nexus, guild: interaction.guild });
    await updateCommonwealthInfoPanel({ guild: interaction.guild, store });
    await updateCommonwealthSharesPanel({ guild: interaction.guild, store });
    await interaction.editReply("Refreshed Commonwealth information channels.");
  }
}

async function embassyCommand(interaction, store) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const sub = interaction.options.getSubcommand();
  if (sub !== "open") return;

  const tag = normalizeTag(interaction.options.getString("tag", true));
  const name = interaction.options.getString("name") || tag;
  const channel = await createEmbassyTicket({
    guild: interaction.guild,
    opener: interaction.member,
    store,
    allianceTag: tag,
    name,
  });

  await interaction.editReply(`Opened embassy ticket: ${channel}.`);
}

async function voteCommand(interaction, store, nexus, config) {
  const sub = interaction.options.getSubcommand();
  if (sub === "weights") return voteWeights(interaction, store, nexus);
  if (sub === "create") return voteCreate(interaction, store, nexus, config);
  if (sub === "cast") return voteCast(interaction, store, nexus, config);
  if (sub === "results") return voteResults(interaction, store, nexus);
  if (sub === "close") return voteClose(interaction, store, nexus, config);
}

async function voteWeights(interaction, store, nexus) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  await refreshLivePowersForVote({ store, nexus, guild: interaction.guild });
  const alliances = buildBloc(await store.allAlliances(), interaction.options.getString("root"));
  const weights = calculateVoteWeights(alliances, 99);
  await interaction.editReply(codeBlock(formatWeights(weights)));
}

async function voteCreate(interaction, store, nexus, config) {
  ensureVoteCreator(interaction, await store.members(), config);
  await interaction.deferReply();
  await refreshLivePowersForVote({ store, nexus, guild: interaction.guild });
  const choices = parseChoices(interaction.options.getString("choices", true));
  const root = interaction.options.getString("root");
  const poll = await createPollRecord({
    store,
    title: interaction.options.getString("title", true),
    choices,
    root: root ? normalizeTag(root) : null,
    totalVotes: interaction.options.getInteger("total-votes") || 99,
    hours: interaction.options.getInteger("hours"),
    anonymous: interaction.options.getBoolean("anonymous") || false,
    createdBy: interaction.user.id,
  });
  const channel = await findVotesChannel(interaction.guild, store);
  const message = await channel.send(await pollPanelPayload(store, poll));
  poll.channelId = channel.id;
  poll.messageId = message.id;
  await savePollRecord(store, poll);
  await interaction.editReply(`Vote created in ${channel}: ${poll.title}\nPoll ID: \`${poll.id}\`\nChoices: ${choices.join(", ")}`);
}

async function voteCast(interaction, store, nexus, config) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  await refreshLivePowersForVote({ store, nexus, guild: interaction.guild });
  const polls = await store.polls();
  const poll = polls[interaction.options.getString("poll", true)];
  if (!poll || !poll.open) throw new Error("Poll not found or already closed.");
  if (poll.closesAt && new Date(poll.closesAt).getTime() < Date.now()) throw new Error("Poll is closed.");
  const choice = matchChoice(poll, interaction.options.getString("choice", true));
  const verified = await castVerifiedBallot({ interaction, store, config, poll, choice });
  polls[poll.id] = poll;
  await store.savePolls(polls);
  await refreshPollMessage({ guild: interaction.guild, store, poll });
  await interaction.editReply(`Recorded [${verified.allianceTag}] vote for ${choice}.`);
}

async function voteResults(interaction, store, nexus) {
  await interaction.deferReply();
  await refreshLivePowersForVote({ store, nexus, guild: interaction.guild });
  const polls = await store.polls();
  const poll = polls[interaction.options.getString("poll", true)];
  if (!poll) throw new Error("Poll not found.");
  const alliances = buildBloc(await store.allAlliances(), poll.root);
  const results = pollResults(poll, alliances);
  const weights = calculateVoteWeights(alliances, poll.totalVotes || 99);
  await interaction.editReply(codeBlock([
    `${poll.title} (${poll.open ? "open" : "closed"})`,
    "",
    ...results.map((row) => `${row.choice}: ${row.votes} votes (${row.alliances.map((item) => `[${item.tag}]`).join(", ") || "none"})`),
    "",
    "Weights:",
    formatWeights(weights),
  ].join("\n")));
}

async function voteClose(interaction, store, nexus, config) {
  ensureVoteCreator(interaction, await store.members(), config);
  await interaction.deferReply();
  await refreshLivePowersForVote({ store, nexus, guild: interaction.guild });
  const polls = await store.polls();
  const poll = polls[interaction.options.getString("poll", true)];
  if (!poll) throw new Error("Poll not found.");
  poll.open = false;
  poll.closedAt = new Date().toISOString();
  await store.savePolls(polls);
  await refreshPollMessage({ guild: interaction.guild, store, poll });
  await interaction.editReply(`Closed poll ${poll.id}.`);
}

async function requiredAlliance(store, tag) {
  const alliance = await store.getAlliance(tag);
  if (!alliance) throw new Error(`Alliance [${tag}] does not exist.`);
  return alliance;
}

async function resolveAllianceQuery({ store, nexus, query }) {
  const trimmed = String(query || "").trim();
  if (/^\d+$/.test(trimmed)) {
    const alliance = await nexus.getAlliance(trimmed);
    return { alliance, ranking: rankingFromAlliance(alliance) };
  }

  const normalizedTag = normalizeTag(trimmed.replace(/^\[|\]$/g, ""));
  const stored = normalizedTag ? await store.getAlliance(normalizedTag) : null;
  if (stored?.allianceId) {
    const alliance = await nexus.getAlliance(stored.allianceId);
    return { alliance, ranking: rankingFromAlliance(alliance) || stored };
  }

  const rankings = await nexus.getAllianceRankings({ category: "overall" });
  const needle = trimmed.toLowerCase();
  const exact = rankings.find((row) =>
    row.tag.toLowerCase() === needle
    || row.name.toLowerCase() === needle
    || `[${row.tag}]`.toLowerCase() === needle
  );
  const fuzzy = exact || rankings.find((row) =>
    row.name.toLowerCase().includes(needle)
    || row.tag.toLowerCase().includes(needle)
  );
  if (!fuzzy?.allianceId) return { alliance: null, ranking: fuzzy || null };
  return {
    alliance: await nexus.getAlliance(fuzzy.allianceId),
    ranking: fuzzy,
  };
}

function allianceWhoisEmbed(alliance, ranking = null) {
  const scores = alliance.scores || {};
  const members = Array.isArray(alliance.members) ? alliance.members : [];
  const roles = groupAllianceMembersByRole(members, alliance.leaderId);
  const diplomacy = Array.isArray(alliance.diplomacy) ? alliance.diplomacy : [];
  const territories = Array.isArray(alliance.territories) ? alliance.territories : [];
  const overall = scores.totalOverall ?? ranking?.totalOverall ?? ranking?.score;
  const rank = scores.overallRank ?? ranking?.rank;

  return new EmbedBuilder()
    .setTitle(`[${alliance.tag || "?"}] ${alliance.name || "Unknown Alliance"}`)
    .setDescription([
      alliance.id ? `Alliance ID: \`${alliance.id}\`` : null,
      alliance.isRecruiting != null ? `Recruiting: **${alliance.isRecruiting ? "Yes" : "No"}**` : null,
      alliance.chatLanguage ? `Language: **${String(alliance.chatLanguage).toUpperCase()}**` : null,
    ].filter(Boolean).join(" • "))
    .setColor(0x2563eb)
    .addFields(
      {
        name: "Score",
        value: [
          `Overall: **${formatNumber(overall)}**${rank ? ` (#${rank})` : ""}`,
          `Military: ${formatNumber(scores.totalMilitary ?? ranking?.totalMilitary)}${scores.militaryRank ? ` (#${scores.militaryRank})` : ""}`,
          `Economy: ${formatNumber(scores.totalEconomy ?? ranking?.totalEconomy)}${scores.economyRank ? ` (#${scores.economyRank})` : ""}`,
          `Research: ${formatNumber(scores.totalResearch ?? ranking?.totalResearch)}${scores.researchRank ? ` (#${scores.researchRank})` : ""}`,
        ].join("\n"),
        inline: true,
      },
      {
        name: "Membership",
        value: [
          `Members: **${formatNumber(alliance.memberCount ?? members.length)}${alliance.maxMembers ? `/${alliance.maxMembers}` : ""}**`,
          `Leader: ${formatMemberList(roles.leader, 1)}`,
          `Deputy: ${formatMemberList(roles.deputy, 5)}`,
          `Officer: ${formatMemberList(roles.officer, 8)}`,
          roles.diplomat.length ? `Diplomat: ${formatMemberList(roles.diplomat, 5)}` : null,
        ].filter(Boolean).join("\n"),
        inline: true,
      },
      {
        name: "Diplomacy",
        value: formatDiplomacy(diplomacy),
        inline: false,
      },
      {
        name: "Territories",
        value: territories.length ? `${territories.length} territory marker${territories.length === 1 ? "" : "s"}` : "None listed",
        inline: true,
      },
      {
        name: "Updated",
        value: scores.lastCalculatedAt ? `<t:${Math.floor(new Date(scores.lastCalculatedAt).getTime() / 1000)}:R>` : "Unknown",
        inline: true,
      },
    );
}

function groupAllianceMembersByRole(members, leaderId) {
  const roles = { leader: [], deputy: [], officer: [], diplomat: [], member: [] };
  for (const member of members) {
    const role = Number(member.userId) === Number(leaderId) ? "leader" : normalizeStatus(member.role);
    roles[role]?.push(member);
  }
  for (const list of Object.values(roles)) {
    list.sort((left, right) => Number(right.overallScore || 0) - Number(left.overallScore || 0));
  }
  return roles;
}

function rankingFromAlliance(alliance) {
  if (!alliance?.scores) return null;
  return {
    allianceId: alliance.id,
    rank: alliance.scores.overallRank,
    tag: alliance.tag,
    name: alliance.name,
    memberCount: alliance.memberCount,
    totalMilitary: alliance.scores.totalMilitary,
    totalEconomy: alliance.scores.totalEconomy,
    totalResearch: alliance.scores.totalResearch,
    totalOverall: alliance.scores.totalOverall,
    score: alliance.scores.totalOverall,
  };
}

function formatMemberList(members, limit) {
  if (!members.length) return "None";
  const names = members.slice(0, limit).map((member) => member.username || `User ${member.userId}`);
  const remaining = members.length - names.length;
  return remaining > 0 ? `${names.join(", ")} +${remaining}` : names.join(", ");
}

function formatDiplomacy(rows) {
  if (!rows.length) return "None listed";
  const byStatus = new Map();
  for (const row of rows) {
    const status = String(row.status || "unknown").replace(/_/g, " ");
    const label = `[${row.targetTag || "?"}] ${row.targetName || row.targetAllianceId || "Unknown"}`;
    byStatus.set(status, [...(byStatus.get(status) || []), label]);
  }
  return [...byStatus.entries()]
    .map(([status, labels]) => `${titleCase(status)}: ${labels.slice(0, 8).join(", ")}${labels.length > 8 ? ` +${labels.length - 8}` : ""}`)
    .join("\n")
    .slice(0, 1024);
}

function formatNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number.toLocaleString() : "Unknown";
}

function titleCase(value) {
  return String(value).replace(/\b\w/g, (char) => char.toUpperCase());
}

async function createPollRecord({ store, title, choices, root, totalVotes = 99, hours = null, anonymous = false, createdBy }) {
  const polls = await store.polls();
  const id = crypto.randomBytes(3).toString("hex");
  const poll = {
    id,
    title,
    choices,
    root: root ? normalizeTag(root) : null,
    totalVotes,
    closesAt: hours ? new Date(Date.now() + Number(hours) * 60 * 60 * 1000).toISOString() : null,
    open: true,
    anonymous,
    ballots: {},
    createdBy,
    createdAt: new Date().toISOString(),
  };
  polls[id] = poll;
  await store.savePolls(polls);
  return poll;
}

async function savePollRecord(store, poll) {
  const polls = await store.polls();
  polls[poll.id] = poll;
  await store.savePolls(polls);
}

async function castVerifiedBallot({ interaction, store, config, poll, choice }) {
  const members = await store.members();
  const verified = members[interaction.user.id];
  if (!verified) throw new Error("You must verify first with /verify.");
  if (String(verified.status || "member").toLowerCase() !== "leader") {
    throw new Error("Only the verified leader of an alliance can cast that alliance's vote.");
  }
  poll.ballots[normalizeTag(verified.allianceTag)] = {
    choice,
    by: poll.anonymous ? null : interaction.user.id,
    byName: poll.anonymous ? null : verified.username,
    at: new Date().toISOString(),
  };
  return verified;
}

async function refreshPollMessage({ guild, store, poll }) {
  const payload = await pollPanelPayload(store, poll);
  let message = null;
  if (poll.channelId && poll.messageId) {
    try {
      const channel = await guild.channels.fetch(poll.channelId);
      message = await channel.messages.fetch(poll.messageId);
    } catch {
      message = null;
    }
  }
  if (message) {
    await message.edit({ ...payload, attachments: [] });
    return message;
  }
  const channel = await findVotesChannel(guild, store);
  message = await channel.send(payload);
  poll.channelId = channel.id;
  poll.messageId = message.id;
  await savePollRecord(store, poll);
  return message;
}

function parseChoices(value) {
  const choices = [...new Set(String(value || "").split(",").map((item) => item.trim()).filter(Boolean))];
  if (choices.length < 2) throw new Error("Provide at least two comma-separated choices.");
  if (choices.length > 20) throw new Error("Votes can have up to 20 choices.");
  return choices;
}

function matchChoice(poll, value) {
  const exact = poll.choices.find((choice) => choice.toLowerCase() === value.toLowerCase());
  if (!exact) throw new Error(`Choice must be one of: ${poll.choices.join(", ")}`);
  return exact;
}

function formatWeights(weights) {
  const totalPower = weights.reduce((sum, row) => sum + row.power, 0);
  return [
    ...weights.map((row) => `[${row.tag}] ${row.name}: ${(row.share * 100).toFixed(1)}% = ${row.votes} votes (${row.power.toLocaleString()} power)`),
    `${weights.length} alliances, ${totalPower.toLocaleString()} power`,
  ].join("\n");
}

function codeBlock(value) {
  return `\`\`\`\n${String(value).slice(0, 1900)}\n\`\`\``;
}

function appendAllianceHistory(history = [], entry) {
  const rows = Array.isArray(history) ? history : [];
  const last = rows[rows.length - 1];
  if (
    last
    && last.allianceTag === entry.allianceTag
    && String(last.status || "member").toLowerCase() === String(entry.status || "member").toLowerCase()
  ) {
    return rows;
  }
  return [...rows, entry].slice(-20);
}

function formatSyncSummary(sync) {
  return `${sync.synced} verified members (${sync.member} member, ${sync.guest} guest, ${sync.missing} missing, ${sync.failed} failed)`;
}

function formatPowerRefresh(result) {
  return [
    `Updated ${result.updated.length}/${result.checked} alliances from Nexus rankings.`,
    result.missing.length ? `Missing: ${result.missing.map((tag) => `[${tag}]`).join(", ")}` : "Missing: none",
    "",
    ...result.updated
      .sort((left, right) => left.rank - right.rank)
      .map((row) => `[${row.tag}] ${row.name}: rank ${row.rank}, power ${Number(row.power || 0).toLocaleString()}`),
  ].join("\n");
}

function formatPowerRefreshSummary(result) {
  return `${result.updated.length}/${result.checked} alliance powers from live Nexus rankings`;
}

async function refreshLivePowersForVote({ store, nexus, guild = null }) {
  if (!nexus.enabled) {
    throw new Error("Private service credentials are not configured, so live alliance powers cannot be refreshed.");
  }
  let result = null;
  try {
    result = await refreshAlliancePowers({ store, nexus, minAgeSeconds: 900 });
    logInfo("alliancePower.liveRefresh.complete", {
      checked: result.checked,
      updated: result.updated.length,
      missing: result.missing,
      skipped: Boolean(result.skipped),
      reason: result.reason || null,
    });
  } catch (error) {
    if (!isRateLimitError(error) || !hasStoredAlliancePowers(await store.allAlliances())) {
      throw error;
    }
    logWarn("alliancePower.liveRefresh.rateLimitedUsingCache", {
      error: { name: error.name, message: error.message },
    });
    result = {
      updated: [],
      missing: [],
      checked: 0,
      updatedAt: null,
      skipped: true,
      reason: "rate-limited-cache",
    };
  }
  if (guild) {
    await updateCommonwealthSharesPanel({ guild, store });
  }
  return result;
}

function ensureVoteCreator(interaction, members, config = null) {
  if (hasAdminPermission(interaction, config)) return;
  const verified = members[interaction.user.id];
  if (String(verified?.status || "").toLowerCase() === "leader") return;
  throw new Error("Only verified alliance leaders or bot admins can create and close Commonwealth votes.");
}

function ensureAdmin(interaction, config = null) {
  if (hasAdminPermission(interaction, config)) {
    return;
  }
  throw new Error("You need Manage Server or a configured bot admin role for this command.");
}

function hasAdminPermission(interaction, config = null) {
  if (interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    return true;
  }
  const roleNames = config?.adminRoles || [];
  if (roleNames.length) {
    const roles = interaction.member?.roles?.cache;
    if (roles?.some((role) => roleNames.includes(role.name) || roleNames.includes(role.id))) {
      return true;
    }
  }
  return false;
}

function verifyContext(interaction, username) {
  return {
    guildId: interaction.guildId || null,
    discordUserId: interaction.user?.id || null,
    username,
  };
}

async function replyWithInteractionError(interaction, error) {
  const message = interactionErrorMessage(error);
  logError("interaction.failed", error, {
    commandName: interaction.commandName || null,
    customId: interaction.customId || null,
    guildId: interaction.guildId || null,
    discordUserId: interaction.user?.id || null,
  });
  try {
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply({ content: `Error: ${message}`, components: [], embeds: [], files: [] });
    } else {
      await interaction.reply({ content: `Error: ${message}`, flags: MessageFlags.Ephemeral });
    }
  } catch (replyError) {
    logError("interaction.errorReply.failed", replyError, {
      commandName: interaction.commandName || null,
      customId: interaction.customId || null,
      guildId: interaction.guildId || null,
      discordUserId: interaction.user?.id || null,
    });
  }
}

async function notifyInteractionNexusRetry(interaction, retry) {
  if (!interaction.deferred && !interaction.replied) return;
  const seconds = Math.ceil(retry.delayMs / 1000);
  try {
    await interaction.editReply({
      content: `Nexus is rate-limiting requests. Please wait ${seconds} seconds; you do not need to re-run the command.`,
      components: [],
      embeds: [],
      files: [],
    });
  } catch (error) {
    logError("interaction.retryNotice.failed", error, {
      commandName: interaction.commandName || null,
      customId: interaction.customId || null,
      guildId: interaction.guildId || null,
      discordUserId: interaction.user?.id || null,
      retry,
    });
  }
}

function interactionErrorMessage(error) {
  if (isRateLimitError(error)) {
    return "Nexus is still rate-limiting requests after retrying. Please try again in a minute.";
  }
  if (isServiceAccessError(error)) {
    return "Service authorization is unavailable. Ask an admin to check the deployment.";
  }
  return error instanceof Error ? error.message : String(error);
}

function isServiceAccessError(error) {
  return error instanceof Error && /Private service|Service authorization|session token|credentials/i.test(error.message);
}
