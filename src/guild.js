// Server setup values (saved with /setup channels) and ticket helpers.
const { ChannelType, PermissionFlagsBits, TextDisplayBuilder } = require('discord.js');
const { setting } = require('./db');
const { ltr } = require('./ui');

const KEYS = ['vouches', 'tickets', 'supplierTickets', 'staffRole', 'supplierRole', 'staffLog', 'logActions', 'logOrders', 'logSuppliers', 'logSupplierChanges', 'actionsPingRole', 'transcripts', 'tagRole', 'verifiedRole'];
const get = (k) => setting.get(`guild.${k}`);
const set = (k, v) => setting.set(`guild.${k}`, v);
const ready = () => get('tickets') && get('staffRole');

// Only these two people can approve, mark paid or reject supplier payouts, and refund or replace a reported code.
// With two staff free to press Approve and Reject on one payout, the supplier could be paid and refunded.
const PAYERS = new Set(['192385710026784768', '1225822912959742099']);
const canPay = (user) => Boolean(user && PAYERS.has(user.id));

// Only this person can say by hand that an order was paid. Everyone else waits for the bot to see the payment.
const MARK_PAID = new Set(['1225822912959742099']);
const canMarkPaid = (user) => Boolean(user && MARK_PAID.has(user.id));
/** Staff may still send a held order: the bot saw the payment or that person marked it paid, only the code check is in the way. */
const canHandDeliver = (user, o) => canMarkPaid(user) || (o.status === 'pending' && o.last_status === 'check_hold');

function isStaff(member) {
  if (!member) return false;
  if (member.permissions?.has(PermissionFlagsBits.Administrator)) return true;
  const role = get('staffRole');
  return role ? member.roles?.cache?.has(role) : false;
}

/** Creates a private text channel only the given users and staff can see. */
async function openTicket(guild, name, userIds, parent) {
  const staff = get('staffRole');
  const overwrites = [
    { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
    { id: guild.client.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageChannels, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks] },
    ...userIds.map((id) => ({ id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles] })),
  ];
  if (staff) overwrites.push({ id: staff, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory] });
  const home = parent || get('tickets') || undefined;
  return guild.channels.create({
    name: name.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 90),
    type: ChannelType.GuildText,
    parent: categoryCount(guild, home) >= CATEGORY_LIMIT ? undefined : home, // full: it still opens, outside the category
    permissionOverwrites: overwrites,
  });
}

const CATEGORY_LIMIT = 50; // Discord's limit
const categoryCount = (guild, id) => (id ? guild.channels.cache?.filter((c) => c.parentId === id).size ?? 0 : 0);

const LOG_KEYS = { actions: 'logActions', orders: 'logOrders', suppliers: 'logSuppliers', changes: 'logSupplierChanges' };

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

/** Puts a ping for both payout owners above a card. They don't need any role for it. */
function pingPayers(payload) {
  const users = [...PAYERS];
  return {
    ...payload,
    components: [new TextDisplayBuilder().setContent(ltr(users.map((id) => `<@${id}>`).join(' '))), ...(payload.components || [])],
    allowedMentions: { users },
  };
}

async function log(client, payload, kind) {
  const id = (LOG_KEYS[kind] && get(LOG_KEYS[kind])) || get('staffLog');
  if (!id) return null;
  const ch = await client.channels.fetch(id).catch(() => null);
  const out = kind === 'actions' && id === get('logActions') ? withActionsPing(payload) : payload;
  return ch ? ch.send(out).catch(() => null) : null;
}

module.exports = { KEYS, get, set, ready, isStaff, PAYERS, canPay, MARK_PAID, canMarkPaid, canHandDeliver, pingPayers, openTicket, categoryCount, CATEGORY_LIMIT, log };
