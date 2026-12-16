// Server setup values (saved with /setup channels) and ticket helpers.
const { ChannelType, PermissionFlagsBits, TextDisplayBuilder } = require('discord.js');
const { setting } = require('./db');

const KEYS = ['vouches', 'tickets', 'supplierTickets', 'staffRole', 'supplierRole', 'staffLog', 'logActions', 'logOrders', 'logSuppliers', 'logSupplierChanges', 'actionsPingRole', 'transcripts', 'tagRole'];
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

// Staff log channels by kind. Anything without a kind, or a kind whose channel isn't set, goes to staffLog.
//   actions:   needs a staff decision or a hand fix (reviews, payout requests, reports, refunds, stuck orders)
//   orders:    deliveries, cancels and other order events
//   suppliers: applications decided, rules agreed, strikes, bans, trust, money freezes
//   changes:   who changed a price, from what to what, and who was cheapest before (staff side of #price-changes)
const LOG_KEYS = { actions: 'logActions', orders: 'logOrders', suppliers: 'logSuppliers', changes: 'logSupplierChanges' };

/** Every new staff-actions post pings the actionsPingRole (if set), on a line of its own above the card. */
function withActionsPing(payload) {
  const role = get('actionsPingRole');
  if (!role) return payload;
  const am = payload.allowedMentions || { parse: [] };
  return {
    ...payload,
    components: [new TextDisplayBuilder().setContent(`<@&${role}>`), ...(payload.components || [])],
    allowedMentions: { ...am, roles: [...new Set([...(am.roles || []), role])] },
  };
}

async function log(client, payload, kind) {
  const id = (LOG_KEYS[kind] && get(LOG_KEYS[kind])) || get('staffLog');
  if (!id) return null;
  const ch = await client.channels.fetch(id).catch(() => null);
  const out = kind === 'actions' && id === get('logActions') ? withActionsPing(payload) : payload;
  return ch ? ch.send(out).catch(() => null) : null;
}

module.exports = { KEYS, get, set, ready, isStaff, openTicket, log };
