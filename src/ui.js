// Small helpers for building Components V2 messages.
const fs = require('node:fs');
const path = require('node:path');
const {
  ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize, MediaGalleryBuilder,
  MediaGalleryItemBuilder, AttachmentBuilder, MessageFlags, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  SectionBuilder, ThumbnailBuilder, FileBuilder,
} = require('discord.js');
const config = require('../config.json');
const { t } = require('./content');
const cards = require('./payments/cards');

const THEMES = require('../scripts/themes');
const hex = (h) => parseInt(h.replace('#', ''), 16);
const ACCENT = hex(config.accentColor || THEMES.default.bg[1]);
const BANNERS = path.join(__dirname, '..', 'assets', 'banners');
const V2 = MessageFlags.IsComponentsV2;

const usd = (cents) => `$${(cents / 100).toFixed(2).replace(/\.00$/, '')}`;
const TEXT_LIMIT = 4000;
function capLines(lines, max = TEXT_LIMIT - 200, more = (n) => `-# …and ${n} more`) {
  const out = [];
  let len = 0;
  for (const l of lines) {
    if (len + l.length + 1 > max) break;
    out.push(l);
    len += l.length + 1;
  }
  if (out.length < lines.length) out.push(more(lines.length - out.length));
  return out.join('\n');
}
/**
 * Dollars someone typed, as cents, or null. "3,99" is 3.99 (a comma before one or two last digits is a decimal),
 * "1,000" is a thousand. Anything unclear, like "3 99", is null so nobody ends up at 100 times their price.
 */
function parseUsd(raw) {
  const s = String(raw).trim().replace(/^\$\s*|\s*\$$/g, '');
  let n;
  if (/^(\d+\.?\d*|\.\d+)$/.test(s)) n = s;
  else if (/^\d*,\d{1,2}$/.test(s)) n = s.replace(',', '.');
  else if (/^[1-9]\d{0,2}(,\d{3})+(\.\d{1,2})?$/.test(s)) n = s.replace(/,/g, '');
  else return null;
  return Math.round(Number(n) * 100);
}
const usdExact = (cents) => `$${(cents / 100).toFixed(2)}`;

/** Returns a { file, item } for a banner png, or null if it hasn't been generated. */
function banner(name) {
  const file = path.join(BANNERS, `${name}.png`);
  if (!fs.existsSync(file)) return null;
  return {
    file: new AttachmentBuilder(file, { name: `${name}.png` }),
    gallery: new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(`attachment://${name}.png`)),
  };
}

/** A container wrapper that tracks attached files. */
class Card {
  constructor({ accent = true } = {}) {
    this.c = new ContainerBuilder();
    this.accent = accent;
    if (accent) this.c.setAccentColor(ACCENT);
    this.files = [];
  }
  /** Edge colour of a panel's theme without its banner (eg follow-up messages of a long panel). */
  tint(name) {
    if (this.accent && THEMES[name]) this.c.setAccentColor(hex(THEMES[name].bg[1]));
    return this;
  }
  /** Sets the container's left accent bar to a specific hex color (eg '#00FF66'). */
  color(c) {
    if (this.accent && c != null) this.c.setAccentColor(typeof c === 'string' ? hex(c) : c);
    return this;
  }
  banner(name) {
    // container edge colour follows the banner's theme
    if (this.accent && THEMES[name]) this.c.setAccentColor(hex(THEMES[name].bg[1]));
    const b = banner(name);
    if (b) {
      this.c.addMediaGalleryComponents(b.gallery);
      this.files.push(b.file);
    }
    return this;
  }
  /** Adds text. A line that is just "---" becomes a divider. */
  text(str) {
    if (!str) return this;
    const parts = str.split(/^\s*---\s*$/m);
    parts.forEach((p, i) => {
      if (i > 0) this.divider();
      // Discord refuses a text block over 4000 characters (and the builder throws), so cut it rather than fail.
      const txt = p.trim();
      if (txt) this.c.addTextDisplayComponents(new TextDisplayBuilder().setContent(txt.length > TEXT_LIMIT ? `${txt.slice(0, TEXT_LIMIT - 10)}\n…` : txt));
    });
    return this;
  }
  divider(big = false) {
    this.c.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(big ? SeparatorSpacingSize.Large : SeparatorSpacingSize.Small));
    return this;
  }
  gap() {
    this.c.addSeparatorComponents(new SeparatorBuilder().setDivider(false).setSpacing(SeparatorSpacingSize.Small));
    return this;
  }
  /** A full width image from a file on disk (eg a payment QR code). */
  image(file, name) {
    if (!file || !fs.existsSync(file)) return this;
    this.c.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(`attachment://${name}`)));
    this.files.push(new AttachmentBuilder(file, { name }));
    return this;
  }
  file(buffer, name) {
    this.c.addFileComponents(new FileBuilder().setURL(`attachment://${name}`));
    this.files.push(new AttachmentBuilder(buffer, { name }));
    return this;
  }
  /** Text with a small image on the right (eg an avatar). */
  section(str, thumbUrl) {
    const s = new SectionBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(str));
    s.setThumbnailAccessory(new ThumbnailBuilder().setURL(thumbUrl));
    this.c.addSectionComponents(s);
    return this;
  }
  row(...components) {
    this.c.addActionRowComponents(new ActionRowBuilder().addComponents(...components));
    return this;
  }
  /** Message payload ready for send/reply/edit. */
  payload(extra = {}) {
    return { components: [this.c], files: this.files, flags: V2 | (extra.ephemeral ? MessageFlags.Ephemeral : 0), allowedMentions: extra.allowedMentions ?? { parse: [] } };
  }
}

const button = (id, label, style = ButtonStyle.Secondary, emoji) => {
  const b = new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
  if (emoji) b.setEmoji(emoji);
  return b;
};

const linkButton = (url, label) => new ButtonBuilder().setURL(url).setLabel(label).setStyle(ButtonStyle.Link);

/** Quick ephemeral reply with plain text inside a card. */
const note = (str) => new Card().text(str).payload({ ephemeral: true });

/** Turns a payload into one safe for edits (no ephemeral flag). */
const asEdit = (p) => ({ ...p, flags: V2 });

/** How a buyer is written in anything staff read. A website buyer has no Discord account, so there is nobody to mention. */
const buyerTag = (userId) => (String(userId).startsWith('web:') ? 'a website buyer' : `<@${userId}>`);

// Card and Capeify Credit are known here even while switched off, so old orders keep their name.
const CREDIT_METHOD = { id: 'credit', label: 'Capeify Credit', name: 'Store Balance', color: '#6A2BFF', kind: 'credit' };
const coinById = (id) => config.coins.find((c) => c.id === id) || (cards.isCard(id) ? cards.CARD : id === 'credit' ? CREDIT_METHOD : undefined);

module.exports = { TEXT_LIMIT, capLines, asEdit, Card, button, linkButton, note, banner, usd, parseUsd, usdExact, ACCENT, V2, ButtonStyle, buyerTag, coinById, t };
