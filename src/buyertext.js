// Text a buyer typed, on its way to a Discord channel or a public page.

// A 25 character cape code, with or without dashes, and the 43 character token in a private order link.
const SECRETS = [/(?<![a-z0-9])(?:[a-z0-9]{5}-?){4}[a-z0-9]{5}(?![a-z0-9])/gi, /(?<![\w-])[\w-]{43}(?![\w-])/g];
const hideSecrets = (s) => SECRETS.reduce((out, re) => out.replace(re, '(hidden)'), s);

// Control characters, zero width spaces and the marks that flip text direction. The joiner inside emojis stays.
const INVISIBLE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

/** What someone typed on the website, as one line with no codes or order links in it. */
const oneLine = (s) => hideSecrets(String(s).replace(INVISIBLE, '').replace(/\s+/g, ' ').trim());

/** Makes Discord show the text exactly as typed: no mentions, links or formatting. */
const forDiscord = (s) => s.replace(/[\\*_~|`<>[\]()#@:-]/g, '\\$&');

/** A Discord comment as plain text for the website: emojis by name, no mentions (they hold user ids). */
const forWebsite = (s) => hideSecrets(String(s).replace(/<a?(:\w+:)\d+>/g, '$1').replace(/<(?:@[!&]?|#)\d+>/g, '').replace(INVISIBLE, '').replace(/\s+/g, ' ').trim());

module.exports = { oneLine, forDiscord, forWebsite };
