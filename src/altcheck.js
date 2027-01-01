// Finds giveaway entries that are likely one person with several accounts. Only arithmetic on what Discord says about the
// members, so it can be tried on any list: nothing here talks to Discord or the database.
//
// Alt accounts are made in one sitting, or join in one sitting, sometimes years later. Friends and strangers rarely line up
// like that, so every match is weighed against how often it would happen by chance among the same people.
const MIN = 60000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const NEARBY = 7 * DAY;          // how busy account creation is around a date is measured at least this far on each side
// A match counts when fewer than this many like it are expected by chance in the whole list. A batch costs everyone in it
// their entry, a pair only one of the two, so a batch has to be surer.
const CHANCE_BATCH = 0.01;
const CHANCE_PAIR = 0.2;
const MAX_RUN_SPAN = 3 * HOUR;
// The first and last account of a run have to be this close to it, or a stranger from the same hours would be pulled in.
const LOOSE_END = 0.02;
const MAX_END_GAP = HOUR;
const MAX_PAIR_GAP = DAY;
const JOIN_WINDOW = 10 * MIN;
const JOIN_BATCH = 4;
const JOIN_MADE_WITHIN = 90 * DAY;
const RUSH_AROUND = HOUR;
const RUSH_NEARBY = 45 * DAY;
const CROWDED = 5;               // a batch is at least this many times bigger than usual: in a big rush small differences look certain
const INVITE_BURST = 3 * MIN;
const INVITE_MADE_WITHIN = 120 * DAY; // friends who come in together have accounts of all ages
const SMALL_INVITE = 25;         // an invite more people used was posted somewhere
const OWNER_SHARE = 0.7;         // how much of what someone invited has to be one group before they count as its owner
const NAME_LETTERS = 8;
const NAME_MADE = 7 * DAY;
const SPAMMER = 1 << 20;         // Discord's own mark for likely spam accounts

const madeAt = (id) => Number(BigInt(id) >> 22n) + 1420070400000;
// Discord names deleted accounts "deleted_user_...", so those all look alike.
const plainName = (name) => String(name || '').toLowerCase().replace(/[^a-z]/g, '').replace(/^deleteduser.*/, '');
const byMade = (a, b) => a.made - b.made;
const byJoined = (a, b) => a.joined - b.joined;

/** How many of a sorted list of times are between two times. */
function countBetween(sorted, from, to) {
  const at = (x) => { let lo = 0; let hi = sorted.length; while (lo < hi) { const m = (lo + hi) >> 1; if (sorted[m] < x) lo = m + 1; else hi = m; } return lo; };
  return Math.max(0, at(to + 1) - at(from));
}
function groupBy(list, keyOf) {
  const out = new Map();
  for (const x of list) { const k = keyOf(x); if (k) out.set(k, [...(out.get(k) || []), x]); }
  return out;
}

/**
 * Groups of people that look like one person. people: [{ id, made, joined, name, inviter, invite }], times in ms.
 * inviteUses / invitedBy: how many members each invite and each inviter brought in, over the whole server.
 * Returns [{ ids, why: Set }], biggest first. An owner (whoever invited most of a group) is in ids too.
 */
function groups(people, { inviteUses = new Map(), invitedBy = new Map() } = {}) {
  const list = [...people].sort(byMade);
  const n = list.length;
  if (n < 2) return [];
  const made = list.map((p) => p.made);
  const timed = list.filter((p) => Number.isFinite(p.joined)).sort(byJoined);
  const joined = timed.map((p) => p.joined);
  const parent = new Map(list.map((p) => [p.id, p.id]));
  const why = new Map();
  const root = (id) => {
    let r = id;
    while (parent.get(r) !== r) r = parent.get(r);
    for (let x = id; x !== r;) { const next = parent.get(x); parent.set(x, r); x = next; } // so the next look is short
    return r;
  };
  const link = (ps, reason) => {
    for (const { id } of ps) {
      why.set(id, (why.get(id) || new Set()).add(reason));
      parent.set(root(id), root(ps[0].id));
    }
  };
  /** Accounts made per ms between two times and `pad` around them, leaving out the ones being judged. */
  const rate = (start, end, pad, judged) => {
    const [from, to] = [Math.max(start - pad, made[0]), Math.min(end + pad, made[n - 1])]; // there is nobody past either end
    return (Math.max(0, countBetween(made, from, to) - judged(from, to)) + 1) / Math.max(DAY, to - from);
  };

  for (let i = 0; i < n; i++) {
    const a = list[i];
    let run = 0; // the last account of the longest batch that starts here
    let logChance = Math.log(n); // of this many accounts in this time, without the part that depends on the time
    for (let j = i + 1; j < n && list[j].made - a.made <= MAX_PAIR_GAP; j++) {
      const b = list[j];
      const gap = Math.max(MIN, b.made - a.made);
      const size = j - i + 1;
      logChance -= Math.log(size - 1);
      // Three or more made in one sitting, whenever they joined.
      if (size >= 3 && b.made - a.made <= MAX_RUN_SPAN) {
        const pace = rate(a.made, a.made, NEARBY, () => size);
        const tight = (x, y) => y.made - x.made <= MAX_END_GAP && pace * (y.made - x.made) < LOOSE_END;
        if (logChance + (size - 1) * Math.log(pace * gap) < Math.log(CHANCE_BATCH) && tight(a, list[i + 1]) && tight(list[j - 1], b)) run = j;
      }
      // Two made close together that also joined close together.
      if (!Number.isFinite(a.joined) || !Number.isFinite(b.joined) || root(a.id) === root(b.id)) continue;
      const apart = Math.max(5 * MIN, Math.abs(a.joined - b.joined));
      const sameJoin = countBetween(joined, a.joined - apart, a.joined + apart) / n;
      const sameMade = Math.min(1, (2 * gap * rate(a.made, a.made, NEARBY, () => 2)) / n);
      const both = sameMade * sameJoin;
      // Two things that are each a bit unusual multiply to something that looks rare: the logarithm makes up for that.
      if (((n * n) / 2) * both * (1 - Math.log(both)) < CHANCE_PAIR) link([a, b], 'made_joined');
    }
    if (run) link(list.slice(i, run + 1), 'made');
  }

  // Joined in one sitting, with accounts too close in age for that many newcomers. In a rush the window is full of strangers,
  // who have accounts of all ages.
  for (let i = 0, end = 0, size; i < timed.length; i += Math.max(1, size >> (size > 200 ? 2 : 4))) { // fewer looks in a big rush: this runs on the bot's only thread
    while (end < timed.length && timed[end].joined - timed[i].joined <= JOIN_WINDOW) end++;
    size = end - i;
    if (size < JOIN_BATCH) continue;
    const here = timed.slice(i, end).sort(byMade);
    const madeHere = here.map((p) => p.made);
    const [first, last] = [timed[i].joined, timed[end - 1].joined];
    const rush = timed.filter((p) => p.joined >= first - RUSH_AROUND && p.joined <= last + RUSH_AROUND).map((p) => p.made).sort((a, b) => a - b);
    for (let x = 0; x + JOIN_BATCH <= size; x++) {
      let run = 0;
      let logChance = Math.log(n * size);
      for (let y = x + 1; y < size && madeHere[y] - madeHere[x] <= JOIN_MADE_WITHIN; y++) {
        const k = y - x;
        logChance += Math.log((size - k) / k);
        if (k + 1 < JOIN_BATCH) continue;
        const span = Math.max(MIN, madeHere[y] - madeHere[x]);
        // The share of strangers with an account from these days: in the whole list, or among the others who came in around then if that
        // is more, because an advert can bring in people whose accounts are newer than everyone else's.
        const usual = (rate(madeHere[x], madeHere[y], Math.max(NEARBY, span), (from, to) => countBetween(madeHere, from, to)) * span) / Math.max(1, n - size);
        const pad = Math.max(RUSH_NEARBY, span);
        const [from, to] = [Math.max(madeHere[x] - pad, rush[0]), Math.min(madeHere[y] + pad, rush[rush.length - 1])];
        const others = countBetween(rush, from, to) - (k + 1);
        const around = others > 0 ? ((others + 1) * span) / (Math.max(DAY, to - from - span) * rush.length) : 0;
        const share = Math.min(1, Math.max(usual, around));
        if (logChance + k * Math.log(share) < Math.log(CHANCE_BATCH) && k + 1 >= CROWDED * size * share) run = y;
      }
      if (run) link(here.slice(x, run + 1), 'joined');
    }
  }

  const invited = groupBy(timed, (p) => p.inviter);
  for (const ps of invited.values()) {
    const small = ps.filter((p) => (inviteUses.get(p.invite) || 0) <= SMALL_INVITE);
    for (let i = 0; i + JOIN_BATCH <= small.length; i++) {
      const burst = small.slice(i).filter((p) => p.joined - small[i].joined <= INVITE_BURST).sort(byMade);
      for (let x = 0; x + JOIN_BATCH <= burst.length; x++) {
        const alike = burst.slice(x).filter((p) => p.made - burst[x].made <= INVITE_MADE_WITHIN);
        if (alike.length >= JOIN_BATCH) link(alike, 'invite');
      }
    }
  }

  // Plenty of strangers share a name, so it only counts with something else.
  for (const ps of groupBy(list, (p) => { const k = plainName(p.name); return k.length >= NAME_LETTERS ? k : null; }).values()) {
    for (let i = 0; i < ps.length; i++) {
      for (let j = i + 1; j < ps.length; j++) {
        const [a, b] = [ps[i], ps[j]];
        if (b.made - a.made <= NAME_MADE || Math.abs(a.joined - b.joined) <= HOUR || (a.inviter && a.inviter === b.inviter)) link([a, b], 'name');
      }
    }
  }

  const found = [...groupBy(list.filter((p) => why.has(p.id)), (p) => root(p.id)).values()]
    .map((ps) => ({ ids: ps.map((p) => p.id), why: new Set(ps.flatMap((p) => [...why.get(p.id)])) }));
  for (const g of found) {
    for (const [inviter, ps] of invited) {
      const own = ps.filter((p) => g.ids.includes(p.id)).length;
      if (parent.has(inviter) && !g.ids.includes(inviter) && own >= 3 && own >= OWNER_SHARE * (invitedBy.get(inviter) || ps.length)) { g.ids.push(inviter); g.why.add('inviter'); }
    }
  }
  return found.sort((a, b) => b.ids.length - a.ids.length);
}

module.exports = { groups, madeAt, SPAMMER, DAY };
