/**
 * js/calculator.js
 * Pure timestamp-based electricity consumption and bill estimation engine.
 * Supports local midnight-boundary splitting, grid vs. UPS breakdown,
 * and unified querying across recent + archived sessions without double-counting.
 */

import { getActiveTariff, readStore } from './storage.js';

export function calculateEnergyKwh(wattage, operatingHours) {
  const w = Number(wattage);
  const h = Number(operatingHours);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
    return 0;
  }
  return (w * h) / 1000;
}

export function estimateElectricityBill(totalUnitsKwh, tariffPerUnit) {
  const units = Number(totalUnitsKwh);
  const rate = Number(tariffPerUnit);
  if (!Number.isFinite(units) || !Number.isFinite(rate) || units <= 0 || rate <= 0) {
    return 0;
  }
  return units * rate;
}

export function toLocalDateKey(dateInput) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function toLocalMonthKey(dateInput) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

export function parseLocalDateStart(dateKey) {
  const [y, m, d] = dateKey.split('-').map(Number);
  return new Date(y, m - 1, d, 0, 0, 0, 0);
}

export function parseLocalDateEnd(dateKey) {
  const [y, m, d] = dateKey.split('-').map(Number);
  return new Date(y, m - 1, d + 1, 0, 0, 0, 0);
}

/**
 * Combines recent appliance_sessions and archived_consumption_records,
 * deduplicating by session ID so records are never double-counted.
 */
export function getAllSessionsUnified() {
  const recent = readStore('appliance_sessions');
  const archived = readStore('archived_consumption_records');
  const byId = new Map();
  for (const s of archived) {
    if (s && s.id) byId.set(s.id, s);
  }
  for (const s of recent) {
    if (s && s.id) byId.set(s.id, s);
  }
  return Array.from(byId.values());
}

/**
 * Splits a single session across local calendar midnight boundaries.
 * Never mutates the original session.
 */
export function splitSessionByLocalDays(session, nowDate = new Date()) {
  if (!session || !session.start_utc) return [];
  const startMs = Date.parse(session.start_utc);
  const endMs = session.end_utc ? Date.parse(session.end_utc) : nowDate.getTime();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return [];
  }

  const wattage = Number(session.wattage_snapshot || 0);
  const powerSource = session.power_source === 'ups' ? 'ups' : 'grid';
  const segments = [];

  let cursor = startMs;
  while (cursor < endMs) {
    const cursorDate = new Date(cursor);
    const nextMidnight = new Date(
      cursorDate.getFullYear(),
      cursorDate.getMonth(),
      cursorDate.getDate() + 1,
      0, 0, 0, 0
    ).getTime();

    const sliceEnd = Math.min(endMs, nextMidnight);
    const hours = (sliceEnd - cursor) / 3600000;
    const kwh = calculateEnergyKwh(wattage, hours);

    segments.push({
      sessionId: session.id,
      applianceId: session.appliance_id,
      applianceName: session.appliance_name_snapshot || 'Appliance',
      category: session.category_snapshot || 'Other',
      wattage,
      powerSource,
      dateKey: toLocalDateKey(cursorDate),
      monthKey: toLocalMonthKey(cursorDate),
      startMs: cursor,
      endMs: sliceEnd,
      hours,
      kwh
    });

    cursor = sliceEnd;
  }

  return segments;
}

/**
 * Computes detailed consumption & estimated cost over a local date/time range.
 */
export function calculateConsumptionForRange({
  startDate,
  endDate,
  applianceId = 'all',
  nowDate = new Date(),
  sessions = null
} = {}) {
  const startMs = typeof startDate === 'string'
    ? parseLocalDateStart(startDate).getTime()
    : (startDate instanceof Date ? startDate.getTime() : 0);

  let endMs = typeof endDate === 'string'
    ? parseLocalDateEnd(endDate).getTime()
    : (endDate instanceof Date ? endDate.getTime() : nowDate.getTime());

  // Do not project past current time for active sessions
  endMs = Math.min(endMs, nowDate.getTime());

  const tariff = getActiveTariff();
  const profile = readStore('household_profile');
  const currency = profile?.currency_symbol || tariff?.currency_symbol || 'PKR';
  const tariffRate = Number(tariff?.rate_per_kwh ?? 0);

  const sourceSessions = sessions || getAllSessionsUnified();
  const byDayMap = new Map();
  const byApplianceMap = new Map();

  let totalKwh = 0;
  let gridKwh = 0;
  let upsKwh = 0;
  let totalHours = 0;

  if (endMs > startMs) {
    for (const s of sourceSessions) {
      if (applianceId && applianceId !== 'all' && s.appliance_id !== applianceId) {
        continue;
      }
      const sStart = Date.parse(s.start_utc);
      const sEnd = s.end_utc ? Date.parse(s.end_utc) : nowDate.getTime();
      if (!Number.isFinite(sStart) || !Number.isFinite(sEnd)) continue;

      const clampedStart = Math.max(sStart, startMs);
      const clampedEnd = Math.min(sEnd, endMs);
      if (clampedEnd <= clampedStart) continue;

      const clampedSession = {
        ...s,
        start_utc: new Date(clampedStart).toISOString(),
        end_utc: new Date(clampedEnd).toISOString()
      };
      const segments = splitSessionByLocalDays(clampedSession, nowDate);

      for (const seg of segments) {
        totalKwh += seg.kwh;
        totalHours += seg.hours;
        if (seg.powerSource === 'ups') {
          upsKwh += seg.kwh;
        } else {
          gridKwh += seg.kwh;
        }

        // Day aggregation
        const dayEntry = byDayMap.get(seg.dateKey) || {
          dateKey: seg.dateKey,
          totalKwh: 0,
          gridKwh: 0,
          upsKwh: 0,
          hours: 0
        };
        dayEntry.totalKwh += seg.kwh;
        dayEntry.hours += seg.hours;
        if (seg.powerSource === 'ups') dayEntry.upsKwh += seg.kwh;
        else dayEntry.gridKwh += seg.kwh;
        byDayMap.set(seg.dateKey, dayEntry);

        // Appliance aggregation
        const appEntry = byApplianceMap.get(seg.applianceId) || {
          applianceId: seg.applianceId,
          applianceName: seg.applianceName,
          category: seg.category,
          totalKwh: 0,
          gridKwh: 0,
          upsKwh: 0,
          hours: 0,
          estimatedCost: 0
        };
        appEntry.applianceName = seg.applianceName;
        appEntry.totalKwh += seg.kwh;
        appEntry.hours += seg.hours;
        if (seg.powerSource === 'ups') appEntry.upsKwh += seg.kwh;
        else appEntry.gridKwh += seg.kwh;
        appEntry.estimatedCost = estimateElectricityBill(appEntry.totalKwh, tariffRate);
        byApplianceMap.set(seg.applianceId, appEntry);
      }
    }
  }

  const byDay = Array.from(byDayMap.values()).sort((a, b) => a.dateKey.localeCompare(b.dateKey));
  const byAppliance = Array.from(byApplianceMap.values()).sort((a, b) => b.totalKwh - a.totalKwh);
  const estimatedCost = estimateElectricityBill(totalKwh, tariffRate);

  return {
    totalKwh,
    gridKwh,
    upsKwh,
    totalHours,
    estimatedCost,
    currency,
    tariffRate,
    byDay,
    byAppliance
  };
}

export function calculateTodayConsumption(nowDate = new Date()) {
  const todayKey = toLocalDateKey(nowDate);
  return calculateConsumptionForRange({
    startDate: todayKey,
    endDate: todayKey,
    nowDate
  });
}

export function calculateWeeklyConsumption(nowDate = new Date()) {
  const endKey = toLocalDateKey(nowDate);
  const start = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate() - 6, 0, 0, 0, 0);
  const startKey = toLocalDateKey(start);
  return {
    startKey,
    endKey,
    ...calculateConsumptionForRange({
      startDate: startKey,
      endDate: endKey,
      nowDate
    })
  };
}

export function calculateMonthlyConsumption(nowDate = new Date()) {
  const endKey = toLocalDateKey(nowDate);
  const start = new Date(nowDate.getFullYear(), nowDate.getMonth(), 1, 0, 0, 0, 0);
  const startKey = toLocalDateKey(start);
  return {
    startKey,
    endKey,
    ...calculateConsumptionForRange({
      startDate: startKey,
      endDate: endKey,
      nowDate
    })
  };
}

export function getApplianceConsumptionStats(applianceId, nowDate = new Date()) {
  const todayKey = toLocalDateKey(nowDate);
  const todayRes = calculateConsumptionForRange({
    startDate: todayKey,
    endDate: todayKey,
    applianceId,
    nowDate
  });
  const totalRes = calculateConsumptionForRange({
    startDate: new Date(0),
    endDate: nowDate,
    applianceId,
    nowDate
  });
  return {
    todayKwh: todayRes.totalKwh,
    todayHours: todayRes.totalHours,
    totalKwh: totalRes.totalKwh,
    totalHours: totalRes.totalHours
  };
}

export function formatCurrency(amount, currency = 'PKR') {
  const val = Number(amount || 0);
  return `${currency} ${val.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}`;
}

export function formatHoursMinutes(hoursFloat) {
  if (!Number.isFinite(hoursFloat) || hoursFloat <= 0) return '0m';
  const totalMins = Math.round(hoursFloat * 60);
  const h = Math.floor(totalMins / 60);
  const m = totalMins % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}
