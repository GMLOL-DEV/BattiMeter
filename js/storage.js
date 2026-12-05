/**
 * js/storage.js
 * Validated, atomic client-side storage layer for BattiMeter.
 * Manages all 10 required collections in localStorage with safe fallbacks,
 * referential IDs, default seeding, and JSON export/import.
 */

const STORAGE_PREFIX = 'battimeter_v1_';

export const STORE_KEYS = {
  household_profile: `${STORAGE_PREFIX}household_profile`,
  appliances: `${STORAGE_PREFIX}appliances`,
  appliance_sessions: `${STORAGE_PREFIX}appliance_sessions`,
  power_outages: `${STORAGE_PREFIX}power_outages`,
  battery_configurations: `${STORAGE_PREFIX}battery_configurations`,
  electricity_tariffs: `${STORAGE_PREFIX}electricity_tariffs`,
  daily_consumption_summaries: `${STORAGE_PREFIX}daily_consumption_summaries`,
  monthly_consumption_summaries: `${STORAGE_PREFIX}monthly_consumption_summaries`,
  archived_consumption_records: `${STORAGE_PREFIX}archived_consumption_records`,
  archived_outage_records: `${STORAGE_PREFIX}archived_outage_records`,
  user_notifications: `${STORAGE_PREFIX}user_notifications`
};

export const APPLIANCE_CATEGORIES = [
  'Cooling & Fans',
  'Lighting',
  'Kitchen & Refrigeration',
  'Entertainment & Computing',
  'Laundry & Heating',
  'Water & Motors',
  'Other'
];

export const APPLIANCE_ICONS = [
  { value: '🌀', label: 'Ceiling Fan' },
  { value: '💡', label: 'Light / LED' },
  { value: '🧊', label: 'Refrigerator' },
  { value: '📺', label: 'Television' },
  { value: '🧺', label: 'Washing Machine' },
  { value: '💧', label: 'Water Pump' },
  { value: '❄️', label: 'Air Conditioner' },
  { value: '💻', label: 'Computer / Laptop' },
  { value: '👔', label: 'Electric Iron' },
  { value: '📡', label: 'Wi-Fi Router' },
  { value: '🔥', label: 'Microwave / Heater' },
  { value: '🔌', label: 'Other Appliance' }
];

export const PREDEFINED_APPLIANCES = [
  { key: 'ceiling_fan', name: 'Ceiling Fan', category: 'Cooling & Fans', wattage: 75, icon: '🌀', starter: true },
  { key: 'led_bulb', name: 'LED Bulb (12W)', category: 'Lighting', wattage: 12, icon: '💡', starter: true },
  { key: 'tube_light', name: 'LED Tube Light', category: 'Lighting', wattage: 20, icon: '💡', starter: false },
  { key: 'refrigerator', name: 'Refrigerator', category: 'Kitchen & Refrigeration', wattage: 180, icon: '🧊', starter: true },
  { key: 'television', name: 'LED Television', category: 'Entertainment & Computing', wattage: 90, icon: '📺', starter: false },
  { key: 'washing_machine', name: 'Washing Machine', category: 'Laundry & Heating', wattage: 500, icon: '🧺', starter: false },
  { key: 'water_pump', name: 'Water Pump (1 HP)', category: 'Water & Motors', wattage: 750, icon: '💧', starter: false },
  { key: 'air_conditioner', name: 'Air Conditioner (1.5 Ton)', category: 'Cooling & Fans', wattage: 1500, icon: '❄️', starter: false },
  { key: 'desktop_computer', name: 'Desktop Computer', category: 'Entertainment & Computing', wattage: 200, icon: '💻', starter: false },
  { key: 'laptop', name: 'Laptop Charger', category: 'Entertainment & Computing', wattage: 65, icon: '💻', starter: false },
  { key: 'electric_iron', name: 'Electric Iron', category: 'Laundry & Heating', wattage: 1000, icon: '👔', starter: false },
  { key: 'wifi_router', name: 'Wi-Fi Router', category: 'Entertainment & Computing', wattage: 12, icon: '📡', starter: true },
  { key: 'microwave', name: 'Microwave Oven', category: 'Kitchen & Refrigeration', wattage: 1200, icon: '🔥', starter: false }
];

const memoryFallback = new Map();

function getStorageBackend() {
  try {
    if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Restricted storage environment fallback
  }
  return {
    getItem: (k) => (memoryFallback.has(k) ? memoryFallback.get(k) : null),
    setItem: (k, v) => { memoryFallback.set(k, String(v)); },
    removeItem: (k) => { memoryFallback.delete(k); }
  };
}

export function generateId(prefix = 'id') {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

export function getDefaultHouseholdProfile() {
  return {
    id: 'household_default',
    household_name: 'My Household',
    currency_symbol: 'PKR',
    daily_kwh_alert: 15,
    monthly_kwh_alert: 300,
    monthly_bill_alert: 12000,
    long_run_hours_alert: 12,
    theme: 'dark',
    updated_utc: new Date().toISOString()
  };
}

export function getDefaultBatteryConfigs() {
  return [
    {
      id: 'bat_default',
      voltage_v: 12,
      capacity_ah: 150,
      usable_discharge_fraction: 0.80,
      inverter_efficiency: 0.85,
      max_inverter_watts: 1000,
      updated_utc: new Date().toISOString()
    }
  ];
}

export function getDefaultTariffs() {
  return [
    {
      id: 'tariff_default',
      rate_per_kwh: 35,
      currency_symbol: 'PKR',
      effective_from_utc: new Date().toISOString()
    }
  ];
}

function getDefaultCollectionValue(collectionName) {
  switch (collectionName) {
    case 'household_profile':
      return getDefaultHouseholdProfile();
    case 'battery_configurations':
      return getDefaultBatteryConfigs();
    case 'electricity_tariffs':
      return getDefaultTariffs();
    case 'appliances':
    case 'appliance_sessions':
    case 'power_outages':
    case 'daily_consumption_summaries':
    case 'monthly_consumption_summaries':
    case 'archived_consumption_records':
    case 'archived_outage_records':
    case 'user_notifications':
      return [];
    default:
      return null;
  }
}

export function validateCollection(collectionName, value) {
  if (collectionName === 'household_profile') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    return typeof value.household_name === 'string' && typeof value.currency_symbol === 'string';
  }
  const arrayStores = new Set([
    'appliances',
    'appliance_sessions',
    'power_outages',
    'battery_configurations',
    'electricity_tariffs',
    'daily_consumption_summaries',
    'monthly_consumption_summaries',
    'archived_consumption_records',
    'archived_outage_records',
    'user_notifications'
  ]);
  if (arrayStores.has(collectionName)) {
    return Array.isArray(value);
  }
  return false;
}

export function readStore(collectionName) {
  const key = STORE_KEYS[collectionName];
  if (!key) {
    throw new Error(`Unknown storage collection: ${collectionName}`);
  }
  const backend = getStorageBackend();
  const raw = backend.getItem(key);
  if (raw === null) {
    return getDefaultCollectionValue(collectionName);
  }
  try {
    const parsed = JSON.parse(raw);
    if (!validateCollection(collectionName, parsed)) {
      return getDefaultCollectionValue(collectionName);
    }
    return parsed;
  } catch {
    return getDefaultCollectionValue(collectionName);
  }
}

export function writeStore(collectionName, value) {
  const key = STORE_KEYS[collectionName];
  if (!key) {
    throw new Error(`Unknown storage collection: ${collectionName}`);
  }
  if (!validateCollection(collectionName, value)) {
    throw new Error(`Validation failed for collection: ${collectionName}`);
  }
  const serialized = JSON.stringify(value);
  const backend = getStorageBackend();
  backend.setItem(key, serialized);
  return value;
}

export function initializeStorage() {
  const backend = getStorageBackend();

  if (backend.getItem(STORE_KEYS.household_profile) === null) {
    writeStore('household_profile', getDefaultHouseholdProfile());
  }
  if (backend.getItem(STORE_KEYS.battery_configurations) === null) {
    writeStore('battery_configurations', getDefaultBatteryConfigs());
  }
  if (backend.getItem(STORE_KEYS.electricity_tariffs) === null) {
    writeStore('electricity_tariffs', getDefaultTariffs());
  }

  if (backend.getItem(STORE_KEYS.appliances) === null) {
    const now = new Date().toISOString();
    const starters = PREDEFINED_APPLIANCES.filter((p) => p.starter).map((p) => ({
      id: generateId('app'),
      catalog_key: p.key,
      name: p.name,
      category: p.category,
      wattage: p.wattage,
      icon: p.icon,
      is_predefined: true,
      is_active: true,
      created_utc: now,
      updated_utc: now
    }));
    writeStore('appliances', starters);
  }

  const listStores = [
    'appliance_sessions',
    'power_outages',
    'daily_consumption_summaries',
    'monthly_consumption_summaries',
    'archived_consumption_records',
    'archived_outage_records',
    'user_notifications'
  ];
  for (const store of listStores) {
    if (backend.getItem(STORE_KEYS[store]) === null) {
      writeStore(store, []);
    }
  }
}

export function getActiveBatteryConfig() {
  const configs = readStore('battery_configurations');
  return configs[0] || getDefaultBatteryConfigs()[0];
}

export function saveBatteryConfig(input) {
  const voltage_v = Number(input.voltage_v);
  const capacity_ah = Number(input.capacity_ah);
  const usable_discharge_fraction = Number(input.usable_discharge_fraction);
  const inverter_efficiency = Number(input.inverter_efficiency);
  const max_inverter_watts = Number(input.max_inverter_watts);

  if (!(voltage_v > 0 && voltage_v <= 480)) throw new Error('Battery voltage must be between 1 and 480 V.');
  if (!(capacity_ah > 0 && capacity_ah <= 5000)) throw new Error('Battery capacity must be between 1 and 5000 Ah.');
  if (!(usable_discharge_fraction >= 0.1 && usable_discharge_fraction <= 1.0)) {
    throw new Error('Usable discharge fraction must be between 0.10 and 1.00.');
  }
  if (!(inverter_efficiency >= 0.5 && inverter_efficiency <= 1.0)) {
    throw new Error('Inverter efficiency must be between 0.50 and 1.00.');
  }
  if (!(max_inverter_watts >= 100 && max_inverter_watts <= 50000)) {
    throw new Error('Max inverter load must be between 100 and 50000 W.');
  }

  const existing = readStore('battery_configurations');
  const updated = {
    id: existing[0]?.id || 'bat_default',
    voltage_v,
    capacity_ah,
    usable_discharge_fraction,
    inverter_efficiency,
    max_inverter_watts,
    updated_utc: new Date().toISOString()
  };
  writeStore('battery_configurations', [updated]);
  return updated;
}

export function getActiveTariff() {
  const tariffs = readStore('electricity_tariffs');
  return tariffs[tariffs.length - 1] || getDefaultTariffs()[0];
}

export function saveTariff(ratePerKwh, currencySymbol) {
  const rate = Number(ratePerKwh);
  if (!(rate >= 0 && rate <= 100000)) {
    throw new Error('Tariff per kWh must be 0 or greater.');
  }
  const cleanCurrency = String(currencySymbol || 'PKR').trim().slice(0, 8) || 'PKR';
  const tariffs = readStore('electricity_tariffs');
  const entry = {
    id: generateId('tariff'),
    rate_per_kwh: rate,
    currency_symbol: cleanCurrency,
    effective_from_utc: new Date().toISOString()
  };
  tariffs.push(entry);
  writeStore('electricity_tariffs', tariffs);
  return entry;
}

function parsePositiveLimit(val, fallback) {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? Math.max(0.01, n) : fallback;
}

export function updateHouseholdProfile(patch) {
  const current = readStore('household_profile');
  const next = {
    ...current,
    ...patch,
    household_name: String(patch.household_name ?? current.household_name).trim().slice(0, 60) || 'My Household',
    currency_symbol: String(patch.currency_symbol ?? current.currency_symbol).trim().slice(0, 8) || 'PKR',
    daily_kwh_alert: parsePositiveLimit(patch.daily_kwh_alert, current.daily_kwh_alert || 15),
    monthly_kwh_alert: parsePositiveLimit(patch.monthly_kwh_alert, current.monthly_kwh_alert || 300),
    monthly_bill_alert: parsePositiveLimit(patch.monthly_bill_alert, current.monthly_bill_alert || 12000),
    long_run_hours_alert: parsePositiveLimit(patch.long_run_hours_alert, current.long_run_hours_alert || 12),
    theme: patch.theme === 'light' ? 'light' : (patch.theme === 'dark' ? 'dark' : current.theme),
    updated_utc: new Date().toISOString()
  };
  writeStore('household_profile', next);
  return next;
}

export function exportDatabase() {
  const payload = {
    app: 'BattiMeter',
    schema_version: 1,
    exported_utc: new Date().toISOString(),
    collections: {}
  };
  for (const name of Object.keys(STORE_KEYS)) {
    payload.collections[name] = readStore(name);
  }
  return payload;
}

export function importDatabase(payload) {
  if (!payload || typeof payload !== 'object' || !payload.collections || typeof payload.collections !== 'object') {
    throw new Error('Invalid BattiMeter backup JSON format.');
  }
  const validated = {};
  for (const name of Object.keys(STORE_KEYS)) {
    if (name in payload.collections) {
      if (!validateCollection(name, payload.collections[name])) {
        throw new Error(`Backup collection "${name}" failed validation.`);
      }
      validated[name] = payload.collections[name];
    }
  }
  if (Object.keys(validated).length === 0) {
    throw new Error('Backup contains no valid BattiMeter collections.');
  }
  for (const [name, data] of Object.entries(validated)) {
    writeStore(name, data);
  }
  initializeStorage();
  return true;
}

export function clearAllStoresForTest() {
  const backend = getStorageBackend();
  for (const key of Object.values(STORE_KEYS)) {
    backend.removeItem(key);
  }
}
