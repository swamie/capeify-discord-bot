// Server setup values (saved with /setup channels) and ticket helpers.
const { ChannelType, PermissionFlagsBits } = require('discord.js');
const { setting } = require('./db');

const KEYS = ['vouches', 'tickets', 'supplierTickets', 'staffRole', 'supplierRole', 'staffLog', 'transcripts', 'tagRole'];
const get = (k) => setting.get(`guild.${k}`);
const set = (k, v) => setting.set(`guild.${k}`, v);
const ready = () => get('tickets') && get('staffRole');

function isStaff(member) {
  if (!member) return false;
  if (member.permissions?.has(PermissionFlagsBits.Administrator)) return true;
  const role = get('staffRole');
  return role ? member.roles?.cache?.has(role) : false;
}

/** Creates a private text channel only the given users and staff can see. */
/** parent: category id, defaults to the tickets category. */
async function openTicket(guild, name, userIds, parent) {
  const staff = get('staffRole');
  const overwrites = [
    { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
    { id: guild.client.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageChannels, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks] },
    ...userIds.map((id) => ({ id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles] })),
  ];
  if (staff) overwrites.push({ id: staff, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory] });
  return guild.channels.create({
    name: name.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 90),
    type: ChannelType.GuildText,
    parent: parent || get('tickets') || undefined,
    permissionOverwrites: overwrites,
  });
}

async function log(client, payload) {
  const id = get('staffLog');
  if (!id) return null;
  const ch = await client.channels.fetch(id).catch(() => null);
  return ch ? ch.send(payload).catch(() => null) : null;
}

module.exports = { KEYS, get, set, ready, isStaff, openTicket, log };
