// Workshop master data. Prices are integer paise, fixed in code (never model judgment).
export const BRANCHES = [
  { id: 'KOTHRUD', name: 'Pune - Kothrud (this bay)' },
  { id: 'BANER', name: 'Pune - Baner' },
  { id: 'HADAPSAR', name: 'Pune - Hadapsar' },
];

export const HOME_BRANCH = 'KOTHRUD';

// code: { name, hi (Hinglish words mechanics use), part (paise), labour (paise), sided }
export const CATALOG = {
  BRAKE_SHOE_REAR: { name: 'Rear brake shoe set', hi: 'peeche ka brake shoe', part: 38000, labour: 15000 },
  BRAKE_PAD_FRONT: { name: 'Front disc brake pad set', hi: 'aage ka brake pad', part: 52000, labour: 15000 },
  ENGINE_OIL_CHANGE: { name: 'Engine oil change (10W-30, 0.8 L)', hi: 'oil change', part: 42000, labour: 10000 },
  OIL_FILTER: { name: 'Oil filter', hi: 'oil filter', part: 12000, labour: 5000 },
  AIR_FILTER: { name: 'Air filter', hi: 'air filter', part: 26000, labour: 5000 },
  SPARK_PLUG: { name: 'Spark plug', hi: 'plug', part: 18000, labour: 5000 },
  CHAIN_ADJUST: { name: 'Drive chain clean, lube and adjust', hi: 'chain adjust / chain loose / chain tight', part: 0, labour: 12000 },
  CHAIN_SPROCKET_KIT: { name: 'Chain sprocket kit', hi: 'chain set', part: 145000, labour: 30000 },
  BATTERY_12V: { name: 'Battery 12V 5Ah', hi: 'battery', part: 165000, labour: 10000 },
  SELF_START_SERVICE: { name: 'Self-start motor service', hi: 'self motor service / self start weak', part: 0, labour: 35000 },
  CLUTCH_CABLE: { name: 'Clutch cable', hi: 'clutch wire', part: 22000, labour: 12000 },
  ACCEL_CABLE: { name: 'Accelerator cable', hi: 'race wire / accelerator wire', part: 19000, labour: 12000 },
  TYRE_REAR: { name: 'Rear tyre 90/100-10', hi: 'peeche ka tyre', part: 190000, labour: 15000 },
  TYRE_FRONT: { name: 'Front tyre 90/90-12', hi: 'aage ka tyre', part: 175000, labour: 15000 },
  HEADLIGHT_BULB: { name: 'Headlight bulb', hi: 'headlight bulb', part: 15000, labour: 5000 },
  GENERAL_SERVICE: { name: 'General service (labour)', hi: 'general service / servicing', part: 0, labour: 45000 },
  WASH_POLISH: { name: 'Wash and polish', hi: 'washing', part: 0, labour: 12000 },
};

// Starting stock per branch. Rear brake shoe is deliberately out at the home branch to show cross-branch reservation.
export function seedStock() {
  const base = {};
  for (const code of Object.keys(CATALOG)) base[code] = { KOTHRUD: 6, BANER: 4, HADAPSAR: 3 };
  base.BRAKE_SHOE_REAR = { KOTHRUD: 0, BANER: 3, HADAPSAR: 1 };
  base.BATTERY_12V = { KOTHRUD: 1, BANER: 2, HADAPSAR: 0 };
  base.TYRE_REAR = { KOTHRUD: 0, BANER: 0, HADAPSAR: 2 };
  return base;
}

export const LANGUAGES = {
  mr: 'Marathi', hi: 'Hindi', ta: 'Tamil', te: 'Telugu', kn: 'Kannada', bn: 'Bengali', gu: 'Gujarati', en: 'English',
};
