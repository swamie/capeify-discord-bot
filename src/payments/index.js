// Payment providers. Each provider has:
//   create(order, coin) -> { paymentId, address, amount, url }
//   check(order)        -> 'waiting' | 'confirming' | 'partial' | 'paid' | 'expired' | 'failed'
// Pick one with "payments.provider" in config.json:
//   "wallet" (default): your own wallet, no fees, watched on-chain. See wallet.js.
//   "nowpayments": hosted gateway, about 0.5% per payment.
//   "manual": shows an address, staff confirm by hand.
const config = require('../../config.json');

const nowpayments = {
  name: 'nowpayments',
  base() {
    return config.payments.nowpaymentsSandbox ? 'https://api-sandbox.nowpayments.io/v1' : 'https://api.nowpayments.io/v1';
  },
  async call(method, path, body) {
    const key = process.env.NOWPAYMENTS_API_KEY;
    if (!key) throw new Error('NOWPAYMENTS_API_KEY is missing from .env');
    const res = await require('../net').httpFetch(this.base() + path, {
      method,
      headers: { 'x-api-key': key, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`NOWPayments ${res.status}: ${data.message || JSON.stringify(data)}`);
    return data;
  },
  async create(order, coin) {
    const dueCents = (order.crypto_cents || 0) > 0 ? order.crypto_cents : order.total_cents;
    const p = await this.call('POST', '/payment', {
      price_amount: dueCents / 100,
      price_currency: 'usd',
      pay_currency: coin.nowpayments,
      order_id: `order-${order.id}`,
      order_description: `Order #${order.id}`,
      is_fixed_rate: true,
      is_fee_paid_by_user: false,
    });
    return { paymentId: String(p.payment_id), address: p.pay_address, amount: String(p.pay_amount), url: null };
  },
  async check(order) {
    const p = await this.call('GET', `/payment/${order.payment_id}`);
    switch (p.payment_status) {
      case 'finished':
      case 'confirmed':
      case 'sending':
        return 'paid';
      case 'confirming':
        return 'confirming';
      case 'partially_paid':
        return 'partial';
      case 'expired':
        return 'expired';
      case 'failed':
      case 'refunded':
        return 'failed';
      default:
        return 'waiting';
    }
  },
  /** Warns about coin codes NOWPayments doesn't know. */
  async verifyCoins() {
    const { currencies } = await this.call('GET', '/currencies');
    const set = new Set((currencies || []).map((c) => String(c).toLowerCase()));
    return config.coins.filter((c) => !set.has(c.nowpayments)).map((c) => c.nowpayments);
  },
};

// Manual: shows your own wallet address; staff press "Mark paid" after checking.
const manual = {
  name: 'manual',
  async create(order, coin) {
    const dueCents = (order.crypto_cents || 0) > 0 ? order.crypto_cents : order.total_cents;
    const address = config.manualWallets[coin.id];
    if (!address) throw new Error(`No wallet set for ${coin.label} in config.json manualWallets`);
    return { paymentId: null, address, amount: `${(dueCents / 100).toFixed(2)} USD worth of`, url: null };
  },
  async check() {
    return 'waiting';
  },
};

const wallet = require('./wallet');
const whop = require('./whop');
const cards = require('./cards');

const providers = { wallet, nowpayments, manual, whop };
const active = () => providers[config.payments.provider] || wallet;

// Card payments sit next to the coins with their own provider. To add another card company, give it the same functions as whop.js.
const cardProvider = () => { const p = providers[cards.settings().provider]; return p?.ready ? p : null; };
const cardsReady = () => cards.settings().enabled === true && Boolean(cardProvider()?.ready());
/** Open to everyone. The texts, the website and the terms only talk about cards from then on. */
const cardsOn = () => cardsReady() && !cards.settings().testers.length;
const canUseCard = (userId) => cardsOn() || (cardsReady() && cards.settings().testers.includes(userId));
require('../content').useCards(cardsOn);
/** Everything this buyer can pay with right now: the coins, plus Card when it is switched on for them. */
const methods = (userId) => (canUseCard(userId) ? [...config.coins, cards.CARD] : config.coins);
const providerFor = (coinId) => (cards.isCard(coinId) ? cardProvider() : active());

module.exports = { active, providers, methods, providerFor, cardsOn, cardProvider, cards };
