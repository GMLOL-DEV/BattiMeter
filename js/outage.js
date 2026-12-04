/**
 * js/outage.js
 * Power Outage (Electricity Gone / Restored) and UPS Runtime Estimation Engine.
 * Tracks segmented load intervals during outages, prevents duplicate active outages,
 * avoids division-by-zero on 0 W load, and persists state across browser refreshes.
 */

import {
  getCurrentTotalLoadWatts,
  splitActiveSessionsOnPowerSourceChange
} from './appliances.js';
import { formatHoursMinutes } from './calculator.js';
import {
  generateId,
  getActiveBatteryConfig,
  readStore,
  writeStore
} from './storage.js';

export function calculateUsableBatteryWh(config) {
  if (!config) return 0;
  const v = Number(config.voltage_v || 0);
  const ah = Number(config.capacity_ah || 0);
  const dod = Number(config.usable_discharge_fraction || 0);
  const eff = Number(config.inverter_efficiency || 0);
  if (v <= 0 || ah <= 0 || dod <= 0 || eff <= 0) return 0;
  return v * ah * dod * eff;
}

export function getActiveOutage() {
  const outages = readStore('power_outages');
  return outages.find((o) => o.end_utc === null) || null;
}

export function isUpsMode() {
  return Boolean(getActiveOutage());
}

export function getCurrentPowerSource() {
  return isUpsMode() ? 'ups' : 'grid';
}

export function getAllOutagesUnified() {
  const recent = readStore('power_outages');
  const archived = readStore('archived_outage_records');
  const byId = new Map();
  for (const o of archived) {
    if (o && o.id) byId.set(o.id, o);
  }
  for (const o of recent) {
    if (o && o.id) byId.set(o.id, o);
  }
  return Array.from(byId.values()).sort(
    (a, b) => Date.parse(b.start_utc) - Date.parse(a.start_utc)
  );
}

function computeIntervalWh(interval, nowMs) {
  const startMs = Date.parse(interval.start_utc);
  const endMs = interval.end_utc ? Date.parse(interval.end_utc) : nowMs;
  const clampedEnd = Math.max(startMs, endMs);
  const hours = (clampedEnd - startMs) / 3600000;
  return Number(interval.watts || 0) * hours;
}

export function computeOutageConsumedWh(outage, nowDate = new Date()) {
  if (!outage || !Array.isArray(outage.load_intervals)) return 0;
  const nowMs = nowDate.getTime();
  return outage.load_intervals.reduce(
    (sum, seg) => sum + computeIntervalWh(seg, nowMs),
    0
  );
}

export function startOutage(nowDate = new Date()) {
  const existing = getActiveOutage();
  if (existing) {
    return { outage: existing, duplicatePrevented: true };
  }

  const nowIso = nowDate.toISOString();
  // Move currently running appliances from grid -> ups session source
  splitActiveSessionsOnPowerSourceChange('ups', nowDate);

  const batteryConfig = getActiveBatteryConfig();
  const initialUsableWh = calculateUsableBatteryWh(batteryConfig);
  const currentLoad = getCurrentTotalLoadWatts();

  const outage = {
    id: generateId('outage'),
    start_utc: nowIso,
    end_utc: null,
    initial_usable_wh: initialUsableWh,
    total_wh_consumed: 0,
    battery_pct_end: 100,
    duration_seconds: 0,
    load_intervals: [
      {
        start_utc: nowIso,
        end_utc: null,
        watts: currentLoad,
        wh_consumed: 0
      }
    ]
  };

  const outages = readStore('power_outages');
  outages.push(outage);
  writeStore('power_outages', outages);

  return { outage, duplicatePrevented: false };
}

/**
 * Snapshots energy drained up to `nowDate` and opens a new load interval
 * whenever appliances are toggled or modified mid-outage.
 */
export function recordOutageLoadChange(nowDate = new Date()) {
  const outages = readStore('power_outages');
  const idx = outages.findIndex((o) => o.end_utc === null);
  if (idx === -1) return null;

  const outage = outages[idx];
  const nowMs = nowDate.getTime();
  const nowIso = nowDate.toISOString();
  const newWatts = getCurrentTotalLoadWatts();

  const intervals = Array.isArray(outage.load_intervals)
    ? outage.load_intervals.map((seg) => ({ ...seg }))
    : [];

  const last = intervals[intervals.length - 1];
  if (last && last.end_utc === null) {
    if (Number(last.watts) === newWatts) {
      return outage;
    }
    const segStartMs = Date.parse(last.start_utc);
    const closeIso = new Date(Math.max(segStartMs, nowMs)).toISOString();
    last.end_utc = closeIso;
    last.wh_consumed = computeIntervalWh(last, nowMs);
  }

  intervals.push({
    start_utc: nowIso,
    end_utc: null,
    watts: newWatts,
    wh_consumed: 0
  });

  const updated = {
    ...outage,
    load_intervals: intervals,
    total_wh_consumed: intervals.reduce((sum, seg) => sum + computeIntervalWh(seg, nowMs), 0)
  };
  outages[idx] = updated;
  writeStore('power_outages', outages);
  return updated;
}

export function endOutage(nowDate = new Date()) {
  const outages = readStore('power_outages');
  const idx = outages.findIndex((o) => o.end_utc === null);
  if (idx === -1) {
    return null;
  }

  const outage = outages[idx];
  const startMs = Date.parse(outage.start_utc);
  const endMs = Math.max(startMs, nowDate.getTime());
  const endIso = new Date(endMs).toISOString();

  const intervals = (outage.load_intervals || []).map((seg) => {
    if (seg.end_utc === null) {
      const closedSeg = { ...seg, end_utc: endIso };
      closedSeg.wh_consumed = computeIntervalWh(closedSeg, endMs);
      return closedSeg;
    }
    return seg;
  });

  const totalWhConsumed = intervals.reduce((sum, seg) => sum + Number(seg.wh_consumed || 0), 0);
  const usableWh = Number(outage.initial_usable_wh || calculateUsableBatteryWh(getActiveBatteryConfig()));
  const remainingWh = Math.max(0, usableWh - totalWhConsumed);
  const batteryPctEnd = usableWh > 0 ? Math.max(0, Math.min(100, (remainingWh / usableWh) * 100)) : 0;

  const closedOutage = {
    ...outage,
    end_utc: endIso,
    duration_seconds: Math.floor((endMs - startMs) / 1000),
    load_intervals: intervals,
    total_wh_consumed: totalWhConsumed,
    battery_pct_end: batteryPctEnd
  };

  outages[idx] = closedOutage;
  writeStore('power_outages', outages);

  // Switch running appliances back to grid source without stopping them
  splitActiveSessionsOnPowerSourceChange('grid', new Date(endMs));

  return closedOutage;
}

export function getUpsLiveStatus(nowDate = new Date()) {
  const config = getActiveBatteryConfig();
  const usableCapacityWh = calculateUsableBatteryWh(config);
  const currentLoadWatts = getCurrentTotalLoadWatts();
  const maxInverterWatts = Number(config.max_inverter_watts || 1000);
  const activeOutage = getActiveOutage();

  let whConsumed = 0;
  let elapsedOutageSeconds = 0;
  if (activeOutage) {
    whConsumed = computeOutageConsumedWh(activeOutage, nowDate);
    elapsedOutageSeconds = Math.max(
      0,
      Math.floor((nowDate.getTime() - Date.parse(activeOutage.start_utc)) / 1000)
    );
  }

  const remainingWh = Math.max(0, usableCapacityWh - whConsumed);
  const batteryPct = usableCapacityWh > 0
    ? Math.max(0, Math.min(100, (remainingWh / usableCapacityWh) * 100))
    : 0;

  let runtimeHours = null;
  let runtimeFormatted = 'Standby / No Load';
  if (currentLoadWatts > 0) {
    if (remainingWh <= 0) {
      runtimeHours = 0;
      runtimeFormatted = '0m (Estimated Depleted)';
    } else {
      runtimeHours = remainingWh / currentLoadWatts;
      runtimeFormatted = formatHoursMinutes(runtimeHours);
    }
  }

  const isOverloaded = currentLoadWatts > maxInverterWatts;
  const isLowBattery = Boolean(activeOutage) && batteryPct <= 20;
  const isDepleted = Boolean(activeOutage) && remainingWh <= 0;

  return {
    mode: activeOutage ? 'ups' : 'grid',
    activeOutage,
    config,
    usableCapacityWh,
    currentLoadWatts,
    maxInverterWatts,
    whConsumed,
    remainingWh,
    batteryPct,
    runtimeHours,
    runtimeFormatted,
    elapsedOutageSeconds,
    isOverloaded,
    isLowBattery,
    isDepleted
  };
}
