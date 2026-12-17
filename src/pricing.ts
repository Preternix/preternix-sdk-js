import { PreternixValidationError } from './errors.js';
import { ACTORS, PLAN_TIERS, type ActorName, type Plan } from './generated/catalog.js';
import { checkCount } from './validate.js';

/**
 * What `rows` dataset rows of an Actor cost at its list price on an Apify plan, in USD. Handy as a spend cap:
 * `maxTotalChargeUsd: estimateUsd('google-maps-scraper', 5000)`. Prices can change; check the Actor's Store page.
 */
export function estimateUsd(actor: ActorName, rows: number, plan: Plan = 'free'): number {
  const info = Object.prototype.hasOwnProperty.call(ACTORS, actor) ? ACTORS[actor] : undefined;
  if (!info) throw new PreternixValidationError(`Unknown Preternix Actor "${String(actor)}".`);
  checkCount('rows', rows, 0);
  const tier = Object.prototype.hasOwnProperty.call(PLAN_TIERS, plan) ? PLAN_TIERS[plan] : undefined;
  if (!tier) throw new PreternixValidationError(`plan must be free, starter, scale or business, got ${String(plan)}.`);
  const price = info.events[info.primaryEvent]?.usd[tier];
  if (price === undefined) throw new PreternixValidationError(`No ${plan} price for ${info.storeName}.`);
  return (rows * Math.round(price * 1e6)) / 1e6;
}
