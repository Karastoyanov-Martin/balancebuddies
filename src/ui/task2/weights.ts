/*
 * Task 2 weights: the communities at the table share 100 points. Kept apart from the page so the Persona Creator's
 * state (assistant.ts) can fit its suggestions without importing the page.
 */
import type { Community } from '../../agents/analysis';

/** the weights of the communities at the table share this budget: one can grow only into what the others leave */
export const WEIGHT_BUDGET = 100;
export const clampWeight = (v: number) => Math.max(0, Math.min(WEIGHT_BUDGET, Math.round(Number.isFinite(v) ? v : 0)));

/** The most a community's weight can be: what the others at the table leave of the budget (never below 0). */
export function weightCap(communities: Community[], id: string): number {
  const others = communities.filter((c) => c.included && c.id !== id).reduce((a, c) => a + c.weight, 0);
  return Math.max(0, WEIGHT_BUDGET - others);
}

/**
 * Suggested weights that add up to more than the budget (the Persona Creator's defaults by stake can reach 140) are
 * scaled down to fill it exactly, keeping their ratio; benched communities scale by the same factor for later.
 */
export function fitToBudget(communities: Community[]): Community[] {
  const inc = communities.filter((c) => c.included);
  const total = inc.reduce((a, c) => a + c.weight, 0);
  if (total <= WEIGHT_BUDGET) return communities;
  const f = WEIGHT_BUDGET / total;
  const raw = new Map(inc.map((c) => [c.id, c.weight * f]));
  const floor = new Map(inc.map((c) => [c.id, Math.floor(raw.get(c.id)!)]));
  let left = WEIGHT_BUDGET - [...floor.values()].reduce((a, b) => a + b, 0);
  // largest remainders first, so the shares add up to exactly the budget
  for (const c of [...inc].sort((a, b) => raw.get(b.id)! - floor.get(b.id)! - (raw.get(a.id)! - floor.get(a.id)!))) if (left-- > 0) floor.set(c.id, floor.get(c.id)! + 1);
  return communities.map((c) => ({ ...c, weight: floor.has(c.id) ? floor.get(c.id)! : Math.round(c.weight * f) }));
}

