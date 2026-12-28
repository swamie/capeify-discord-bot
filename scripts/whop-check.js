// Tries the Whop connection with pretend money. No order, no code and no database is touched.
// Needs a key and account from https://sandbox.whop.com in the environment:
//   WHOP_SANDBOX=1 WHOP_API_KEY=... WHOP_ACCOUNT_ID=biz_... node scripts/whop-check.js
// It makes a checkout, prints the link, waits for you to pay it with a test card, then closes it and shows every answer.
// Test cards: 4242 4242 4242 4242 pays, 4000 0000 0000 0002 is declined, 5385 3083 6013 5181 asks for 3-D Secure (Checkout1!).
const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
const whop = require('../src/payments/whop');

const WAIT_MINUTES = 15;
async function main() {
  if (!whop.sandbox()) throw new Error('Set WHOP_SANDBOX=1 with a sandbox key. This script never runs with real money.');
  if (whop.missing().length) throw new Error(`Missing: ${whop.missing().join(', ')}`);
  const order = { id: Math.floor(Date.now() / 1000), created_at: Date.now(), status: 'pending', quantity: 1, total_cents: 1075 };
  const made = await whop.create(order, null, { item: 'Test cape code', returnUrl: 'https://capeify.com/order' });
  order.payment_id = made.paymentId;
  console.log(`Checkout made for $10.75. Pay it with a test card:\n${made.url}`);
  let last = null;
  const end = Date.now() + WAIT_MINUTES * 60000;
  while (Date.now() < end && last !== 'paid') {
    await new Promise((r) => setTimeout(r, 5000));
    const now = await whop.check(order);
    if (now !== last) console.log(`Status: ${now}`);
    last = now;
  }
  await whop.close(order);
  console.log('Link closed.');
  for (const kind of whop.kinds) console.log(`Looking up ${kind}s works (${(await whop.takenBack(kind, Date.now() - 86400000)).length} found).`);
  const mine = (await whop.recentPaid(Date.now() - 3600000)).filter((p) => p.orderId === order.id);
  console.log(last === 'paid' ? `Paid, and found again after closing: ${mine.length === 1 ? 'yes' : 'NO, tell Claude'}` : `Not paid within ${WAIT_MINUTES} minutes.`);
}
main().catch((e) => { console.error(`Failed: ${e.message}`); process.exitCode = 1; });
