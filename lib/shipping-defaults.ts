import type { AccountOptions } from "./ebay/publish";
import type { ShippingSelection } from "./validation";
const keys = {
  fulfillmentPolicyId: "fulfillment",
  paymentPolicyId: "payment",
  returnPolicyId: "returns",
  locationKey: "locations",
} as const;
const names = {
  fulfillmentPolicyId: "USPS Ground Advantage ($7.95), 2 day handling",
  paymentPolicyId: "Managed Payments",
  returnPolicyId: "Returns Accepted,Seller,30 Days,Money Back#1",
  locationKey: "Hustle at Home Mom HQ",
};
const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");

// The seller's last successfully used policies and location, remembered on
// this device so every new item starts with them already chosen.
type Remembered = Partial<Record<keyof typeof keys, string>>;
const REMEMBER_KEY = "listing-writer:shipping-choice";
export function readRememberedShipping(): Remembered {
  try {
    if (typeof window === "undefined") return {};
    const raw = JSON.parse(window.localStorage.getItem(REMEMBER_KEY) || "{}");
    const out: Remembered = {};
    for (const key of Object.keys(keys) as (keyof typeof keys)[])
      if (typeof raw?.[key] === "string" && raw[key]) out[key] = raw[key];
    return out;
  } catch {
    return {};
  }
}
export function rememberShipping(
  selection: Partial<ShippingSelection> | undefined,
): void {
  try {
    if (typeof window === "undefined" || !selection) return;
    const out: Remembered = {};
    for (const key of Object.keys(keys) as (keyof typeof keys)[])
      if (selection[key]) out[key] = selection[key];
    window.localStorage.setItem(REMEMBER_KEY, JSON.stringify(out));
  } catch {
    /* private browsing: the choice just isn't remembered */
  }
}

// Order of preference for an empty field: the choice remembered on this
// device (if it still exists on the account), then the named default, then
// the only option when the account has exactly one.
export function applyShippingDefaults(
  current: Partial<ShippingSelection>,
  options: AccountOptions,
  remembered: Remembered = readRememberedShipping(),
): Partial<ShippingSelection> {
  const next = { ...current };
  for (const key of Object.keys(keys) as (keyof typeof keys)[]) {
    if (next[key]) continue;
    const wanted = remembered[key];
    if (wanted && options[keys[key]].some((o) => o.id === wanted)) {
      next[key] = wanted;
      continue;
    }
    const matches = options[keys[key]].filter((o) =>
      key === "locationKey"
        ? normalize(o.name.split("·")[0]) === normalize(names[key])
        : normalize(o.name) === normalize(names[key]),
    );
    if (matches.length === 1) next[key] = matches[0].id;
    else if (options[keys[key]].length === 1)
      next[key] = options[keys[key]][0].id;
  }
  return next;
}
