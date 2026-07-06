import { ChannelType, PermissionFlagsBits } from "discord.js";
import {
  COMMONWEALTH_ROLES,
  COMMONWEALTH_STATUS_ROLES,
  ensureCommonwealthRoles,
} from "./discordRoles.js";
import { normalizeTag } from "./store.js";
import { commonwealthSharesPayload, voteCreatePanelPayload } from "./voteVisuals.js";

const INTERNAL_CATEGORY = "Commonwealth";
const PUBLIC_CATEGORY = "Commonwealth Public";
const EMBASSY_CATEGORY = "Commonwealth Embassies";

const CHANNELS = {
  info: "commonwealth-info",
  privateInfo: "commonwealth-information",
  general: "commonwealth-general",
  council: "commonwealth-council",
  officer: "commonwealth-officer",
  votes: "commonwealth-votes",
  embassyOpen: "open-embassy",
};

export const EMBASSY_PANEL_BUTTON_ID = "commonwealth:embassy:open";
export const EMBASSY_PANEL_MODAL_ID = "commonwealth:embassy:modal";
export const EMBASSY_TAG_FIELD_ID = "alliance_tag";
export const EMBASSY_NAME_FIELD_ID = "alliance_name";

const TEXT_PERMISSIONS = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.SendMessages,
  PermissionFlagsBits.ReadMessageHistory,
];

const READ_PERMISSIONS = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.ReadMessageHistory,
];

export async function setupCommonwealthServer({ guild, store }) {
  ensureCanManageServer(guild);
  await ensureCommonwealthRoles(guild, store);

  const roles = rolesByName(guild);
  const publicCategory = await ensureCategory(guild, PUBLIC_CATEGORY);
  const internalCategory = await ensureCategory(guild, INTERNAL_CATEGORY);
  const embassyCategory = await ensureCategory(guild, EMBASSY_CATEGORY);

  const infoChannel = await ensureTextChannel(guild, CHANNELS.info, publicCategory, [
    allowEveryoneReadOnly(guild),
  ]);
  await updateCommonwealthInfoPanel({ guild, store, channel: infoChannel });

  const privateInfoChannel = await ensureTextChannel(guild, CHANNELS.privateInfo, internalCategory, [
    denyEveryone(guild),
    allowRole(roles.get(COMMONWEALTH_ROLES.member)),
  ]);
  await updateCommonwealthSharesPanel({ guild, store, channel: privateInfoChannel });

  await ensureTextChannel(guild, CHANNELS.general, internalCategory, [
    denyEveryone(guild),
    allowRole(roles.get(COMMONWEALTH_ROLES.member)),
    allowRole(roles.get(COMMONWEALTH_ROLES.ambassador)),
  ]);

  await ensureTextChannel(guild, CHANNELS.council, internalCategory, [
    denyEveryone(guild),
    allowRole(roles.get(COMMONWEALTH_STATUS_ROLES.leader)),
    allowRole(roles.get(COMMONWEALTH_STATUS_ROLES.deputy)),
  ]);

  await ensureTextChannel(guild, CHANNELS.officer, internalCategory, [
    denyEveryone(guild),
    allowRole(roles.get(COMMONWEALTH_STATUS_ROLES.leader)),
    allowRole(roles.get(COMMONWEALTH_STATUS_ROLES.deputy)),
    allowRole(roles.get(COMMONWEALTH_STATUS_ROLES.officer)),
    allowRole(roles.get(COMMONWEALTH_STATUS_ROLES.diplomat)),
    allowRole(roles.get(COMMONWEALTH_ROLES.ambassador)),
  ]);

  const votesChannel = await ensureTextChannel(guild, CHANNELS.votes, internalCategory, [
    denyEveryone(guild),
    allowRole(roles.get(COMMONWEALTH_ROLES.member)),
  ]);
  await ensureVoteCreatePanel(votesChannel);

  const embassyOpen = await ensureTextChannel(guild, CHANNELS.embassyOpen, publicCategory, [
    allowEveryone(guild),
    allowRole(roles.get(COMMONWEALTH_ROLES.member)),
    allowRole(roles.get(COMMONWEALTH_ROLES.guest)),
  ]);
  await ensureEmbassyPanel(embassyOpen);

  return {
    roles: uniqueValues([
      COMMONWEALTH_ROLES.member,
      COMMONWEALTH_ROLES.guest,
      COMMONWEALTH_ROLES.ambassador,
      ...Object.values(COMMONWEALTH_STATUS_ROLES),
    ]),
    categories: [PUBLIC_CATEGORY, INTERNAL_CATEGORY, EMBASSY_CATEGORY],
    channels: Object.values(CHANNELS),
  };
}

export async function updateCommonwealthInfoPanel({ guild, store, channel = null }) {
  ensureCanManageServer(guild);
  const publicCategory = await ensureCategory(guild, PUBLIC_CATEGORY);
  const infoChannel = channel || await ensureTextChannel(guild, CHANNELS.info, publicCategory, [
    allowEveryoneReadOnly(guild),
  ]);
  const recentMessages = await infoChannel.messages.fetch({ limit: 20 }).catch(() => null);
  const existing = recentMessages?.find((message) =>
    message.author?.id === infoChannel.client.user.id
    && message.content?.startsWith("**Commonwealth Members**")
  );
  const payload = await commonwealthInfoPayload(store);
  if (existing) {
    await existing.edit(payload);
    return existing;
  }
  return infoChannel.send(payload);
}

export async function updateCommonwealthSharesPanel({ guild, store, channel = null }) {
  ensureCanManageServer(guild);
  const internalCategory = await ensureCategory(guild, INTERNAL_CATEGORY);
  const roles = rolesByName(guild);
  const infoChannel = channel || await ensureTextChannel(guild, CHANNELS.privateInfo, internalCategory, [
    denyEveryone(guild),
    allowRole(roles.get(COMMONWEALTH_ROLES.member)),
  ]);
  const recentMessages = await infoChannel.messages.fetch({ limit: 20 }).catch(() => null);
  const existing = recentMessages?.find((message) =>
    message.author?.id === infoChannel.client.user.id
    && message.content?.startsWith("**Commonwealth Vote Shares**")
  );
  const payload = await commonwealthSharesPayload(store);
  if (existing) {
    await existing.edit({ ...payload, attachments: [] });
    return existing;
  }
  return infoChannel.send(payload);
}

export async function ensureEmbassyPanel(channel) {
  const recentMessages = await channel.messages.fetch({ limit: 20 }).catch(() => null);
  const existing = recentMessages?.find((message) =>
    message.author?.id === channel.client.user.id
    && message.components?.some((row) =>
      row.components?.some((component) => component.customId === EMBASSY_PANEL_BUTTON_ID)
    )
  );
  const payload = embassyPanelPayload();
  if (existing) {
    await existing.edit(payload);
    return existing;
  }
  return channel.send(payload);
}

export async function ensureVoteCreatePanel(channel) {
  const recentMessages = await channel.messages.fetch({ limit: 20 }).catch(() => null);
  const existing = recentMessages?.find((message) =>
    message.author?.id === channel.client.user.id
    && message.components?.some((row) =>
      row.components?.some((component) => String(component.customId || "").startsWith("commonwealth:vote:create:"))
    )
  );
  const payload = voteCreatePanelPayload();
  if (existing) {
    await existing.edit(payload);
    return existing;
  }
  return channel.send(payload);
}

export async function findVotesChannel(guild, store) {
  ensureCanManageServer(guild);
  const internalCategory = await ensureCategory(guild, INTERNAL_CATEGORY);
  const roles = rolesByName(guild);
  const channel = await ensureTextChannel(guild, CHANNELS.votes, internalCategory, [
    denyEveryone(guild),
    allowRole(roles.get(COMMONWEALTH_ROLES.member)),
  ]);
  await ensureVoteCreatePanel(channel);
  return channel;
}

export async function createEmbassyTicket({ guild, opener, store, allianceTag, name }) {
  ensureCanManageServer(guild);
  await ensureCommonwealthRoles(guild, store);

  const tag = normalizeTag(allianceTag);
  if (!tag) throw new Error("Provide a valid alliance tag.");

  const embassyCategory = await ensureCategory(guild, EMBASSY_CATEGORY);
  const roles = rolesByName(guild);
  const safeName = channelSafeName(name || tag).slice(0, 36);
  const channelName = `embassy-${tag.toLowerCase()}-${safeName}`.slice(0, 90);
  const existing = guild.channels.cache.find((channel) =>
    channel.type === ChannelType.GuildText
    && channel.parentId === embassyCategory.id
    && channel.name === channelName
  );
  if (existing) return existing;

  return guild.channels.create({
    name: channelName,
    type: ChannelType.GuildText,
    parent: embassyCategory.id,
    reason: "Commonwealth embassy ticket",
    permissionOverwrites: [
      botAccess(guild),
      denyEveryone(guild),
      allowMember(opener),
      allowRole(roles.get(COMMONWEALTH_ROLES.ambassador)),
      allowRole(roles.get(COMMONWEALTH_STATUS_ROLES.leader)),
      allowRole(roles.get(COMMONWEALTH_STATUS_ROLES.deputy)),
      allowRole(roles.get(COMMONWEALTH_STATUS_ROLES.officer)),
      allowRole(roles.get(COMMONWEALTH_STATUS_ROLES.diplomat)),
    ].filter(Boolean),
  });
}

function ensureCanManageServer(guild) {
  const me = guild.members.me;
  if (!me?.permissions.has(PermissionFlagsBits.ManageRoles)) {
    throw new Error("Bot is missing Manage Roles permission.");
  }
  if (!me.permissions.has(PermissionFlagsBits.ManageChannels)) {
    throw new Error("Bot is missing Manage Channels permission.");
  }
}

async function ensureCategory(guild, name) {
  const existing = guild.channels.cache.find((channel) =>
    channel.type === ChannelType.GuildCategory && channel.name === name
  );
  if (existing) return existing;
  return guild.channels.create({
    name,
    type: ChannelType.GuildCategory,
    reason: "Commonwealth server setup",
  });
}

async function ensureTextChannel(guild, name, parent, permissionOverwrites) {
  const existing = guild.channels.cache.find((channel) =>
    channel.type === ChannelType.GuildText && channel.name === name
  );
  const overwrites = [botAccess(guild), ...permissionOverwrites].filter(Boolean);
  if (existing) {
    if (existing.parentId !== parent.id) {
      await existing.setParent(parent.id, { lockPermissions: false });
    }
    await existing.permissionOverwrites.set(overwrites);
    return existing;
  }

  return guild.channels.create({
    name,
    type: ChannelType.GuildText,
    parent: parent.id,
    reason: "Commonwealth server setup",
    permissionOverwrites: overwrites,
  });
}

function rolesByName(guild) {
  return new Map(guild.roles.cache.map((role) => [role.name, role]));
}

function denyEveryone(guild) {
  return {
    id: guild.roles.everyone.id,
    deny: [PermissionFlagsBits.ViewChannel],
  };
}

function allowEveryone(guild) {
  return {
    id: guild.roles.everyone.id,
    allow: TEXT_PERMISSIONS,
  };
}

function allowEveryoneReadOnly(guild) {
  return {
    id: guild.roles.everyone.id,
    allow: READ_PERMISSIONS,
    deny: [PermissionFlagsBits.SendMessages],
  };
}

function allowRole(role) {
  if (!role) return null;
  return {
    id: role.id,
    allow: TEXT_PERMISSIONS,
  };
}

function allowMember(member) {
  return {
    id: member.id,
    allow: TEXT_PERMISSIONS,
  };
}

function botAccess(guild) {
  const me = guild.members.me;
  if (!me) return null;
  return {
    id: me.id,
    allow: [
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.SendMessages,
      PermissionFlagsBits.ReadMessageHistory,
      PermissionFlagsBits.ManageChannels,
    ],
  };
}

function channelSafeName(value) {
  return String(value || "ticket")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    || "ticket";
}

function uniqueValues(values) {
  return [...new Set(values)];
}

function embassyPanelPayload() {
  return {
    content: [
      "**Commonwealth Embassy**",
      "Open a private embassy channel for your alliance or clan.",
    ].join("\n"),
    components: [
      {
        type: 1,
        components: [
          {
            type: 2,
            custom_id: EMBASSY_PANEL_BUTTON_ID,
            label: "Open Embassy",
            style: 1,
          },
        ],
      },
    ],
  };
}

async function commonwealthInfoPayload(store) {
  const alliances = (await store.allAlliances()).filter((alliance) => alliance.included !== false);
  const lines = alliances.map((alliance) => {
    return `[${alliance.tag}] ${alliance.name}`;
  });
  const listed = lines.length ? lines : ["No Commonwealth alliances are currently listed."];
  const updated = Math.floor(Date.now() / 1000);
  const content = [
    "**Commonwealth Members**",
    "These alliances are currently listed as members of the Commonwealth.",
    "",
    ...listed,
    "",
    `Last updated: <t:${updated}:R>`,
  ].join("\n");

  return {
    content: content.slice(0, 1900),
    components: [],
  };
}
