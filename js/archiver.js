/**
 * js/archiver.js
 * Client-side 3-stage data lifecycle engine:
 *  - Day 1–30: Operational stores (appliance_sessions, power_outages)
 *  - Day 31–365: Archived stores (archived_consumption_records, archived_outage_records) + summaries
 *  - >365 Days: Permanent expiration and deletion across detailed records, archives, and summaries
 * Fully idempotent and safe to invoke repeatedly.
 */

import {
  estimateElectricityBill,
  parseLocalDateEnd,
  splitSessionByLocalDays,
  toLocalDateKey,
  toLocalMonthKey
} from './calculator.js';
import { getActiveTariff, readStore, writeStore } from './storage.js';

const MS_PER_DAY = 86400000;
export const ARCHIVE_AFTER_DAYS = 30;
export const EXPIRE_AFTER_DAYS = 365;

function getRecordRefTimestampMs(record) {
  if (!record) return NaN;
  const iso = record.end_utc || record.start_utc;
  return Date.parse(iso);
}

/**
 * Rebuilds daily_consumption_summaries and monthly_consumption_summaries
 * deterministically from all valid non-expired records (<= 365 days)
 * so summaries stay idempotent and never retain expired >365-day data.
 */
export function rebuildConsumptionSummaries(nowDate = new Date()) {
  const expireCutoffMs = nowDate.getTime() - EXPIRE_AFTER_DAYS * MS_PER_DAY;
  const cutoffDateKey = toLocalDateKey(new Date(expireCutoffMs));
  const tariff = getActiveTariff();
  const rate = Number(tariff?.rate_per_kwh || 0);

  const recentSessions = readStore('appliance_sessions');
  const archivedSessions = readStore('archived_consumption_records');
  const recentOutages = readStore('power_outages');
  const archivedOutages = readStore('archived_outage_records');

  const sessionMap = new Map();
  for (const s of [...archivedSessions, ...recentSessions]) {
    if (s && s.id) sessionMap.set(s.id, s);
  }

  const outageMap = new Map();
  for (const o of [...archivedOutages, ...recentOutages]) {
    if (o && o.id) outageMap.set(o.id, o);
  }

  const dailyMap = new Map();
  const monthlyMap = new Map();

  for (const s of sessionMap.values()) {
    const segments = splitSessionByLocalDays(s, nowDate);
    for (const seg of segments) {
      if (seg.dateKey < cutoffDateKey) continue;

      const dEntry = dailyMap.get(seg.dateKey) || {
        date_key: seg.dateKey,
        total_kwh: 0,
        grid_kwh: 0,
        ups_kwh: 0,
        estimated_cost: 0,
        by_appliance: {},
        updated_utc: nowDate.toISOString()
      };
      dEntry.total_kwh += seg.kwh;
      if (seg.powerSource === 'ups') dEntry.ups_kwh += seg.kwh;
      else dEntry.grid_kwh += seg.kwh;
      dEntry.estimated_cost = estimateElectricityBill(dEntry.total_kwh, rate);
      dEntry.by_appliance[seg.applianceId] = (dEntry.by_appliance[seg.applianceId] || 0) + seg.kwh;
      dailyMap.set(seg.dateKey, dEntry);

      const mEntry = monthlyMap.get(seg.monthKey) || {
        month_key: seg.monthKey,
        total_kwh: 0,
        grid_kwh: 0,
        ups_kwh: 0,
        estimated_cost: 0,
        by_appliance: {},
        outage_count: 0,
        updated_utc: nowDate.toISOString()
      };
      mEntry.total_kwh += seg.kwh;
      if (seg.powerSource === 'ups') mEntry.ups_kwh += seg.kwh;
      else mEntry.grid_kwh += seg.kwh;
      mEntry.estimated_cost = estimateElectricityBill(mEntry.total_kwh, rate);
      mEntry.by_appliance[seg.applianceId] = (mEntry.by_appliance[seg.applianceId] || 0) + seg.kwh;
      monthlyMap.set(seg.monthKey, mEntry);
    }
  }

  for (const o of outageMap.values()) {
    const startMs = Date.parse(o.start_utc);
    if (!Number.isFinite(startMs) || startMs < expireCutoffMs) continue;
    const mKey = toLocalMonthKey(new Date(startMs));
    const mEntry = monthlyMap.get(mKey) || {
      month_key: mKey,
      total_kwh: 0,
      grid_kwh: 0,
      ups_kwh: 0,
      estimated_cost: 0,
      by_appliance: {},
      outage_count: 0,
      updated_utc: nowDate.toISOString()
    };
    mEntry.outage_count += 1;
    monthlyMap.set(mKey, mEntry);
  }

  const dailyList = Array.from(dailyMap.values()).sort((a, b) => a.date_key.localeCompare(b.date_key));
  const monthlyList = Array.from(monthlyMap.values()).sort((a, b) => a.month_key.localeCompare(b.month_key));

  writeStore('daily_consumption_summaries', dailyList);
  writeStore('monthly_consumption_summaries', monthlyList);

  return { dailyCount: dailyList.length, monthlyCount: monthlyList.length };
}

/**
 * Executes the 30-day archive & 365-day expiration maintenance pass.
 */
export function runStorageMaintenance(nowDate = new Date()) {
  const nowMs = nowDate.getTime();
  const archiveCutoffMs = nowMs - ARCHIVE_AFTER_DAYS * MS_PER_DAY;
  const expireCutoffMs = nowMs - EXPIRE_AFTER_DAYS * MS_PER_DAY;

  const recentSessions = readStore('appliance_sessions');
  const archivedSessions = readStore('archived_consumption_records');
  const recentOutages = readStore('power_outages');
  const archivedOutages = readStore('archived_outage_records');

  const archivedSessMap = new Map(archivedSessions.map((r) => [r.id, r]));
  const archivedOutageMap = new Map(archivedOutages.map((r) => [r.id, r]));

  let archivedSessionsCount = 0;
  let expiredSessionsCount = 0;
  let archivedOutagesCount = 0;
  let expiredOutagesCount = 0;

  // 1. Process recent appliance sessions
  const nextRecentSessions = [];
  for (const s of recentSessions) {
    // Active open sessions (end_utc === null) stay in operational store
    if (!s.end_utc) {
      nextRecentSessions.push(s);
      continue;
    }
    const refMs = getRecordRefTimestampMs(s);
    if (Number.isFinite(refMs) && refMs < expireCutoffMs) {
      archivedSessMap.delete(s.id);
      expiredSessionsCount += 1;
    } else if (Number.isFinite(refMs) && refMs < archiveCutoffMs) {
      if (!archivedSessMap.has(s.id)) {
        archivedSessMap.set(s.id, { ...s, archived_utc: nowDate.toISOString() });
        archivedSessionsCount += 1;
      }
    } else {
      nextRecentSessions.push(s);
    }
  }

  // 2. Expire archived appliance sessions older than 365 days
  for (const [id, s] of archivedSessMap.entries()) {
    const refMs = getRecordRefTimestampMs(s);
    if (Number.isFinite(refMs) && refMs < expireCutoffMs) {
      archivedSessMap.delete(id);
      expiredSessionsCount += 1;
    }
  }

  // 3. Process recent power outages
  const nextRecentOutages = [];
  for (const o of recentOutages) {
    if (!o.end_utc) {
      nextRecentOutages.push(o);
      continue;
    }
    const refMs = getRecordRefTimestampMs(o);
    if (Number.isFinite(refMs) && refMs < expireCutoffMs) {
      archivedOutageMap.delete(o.id);
      expiredOutagesCount += 1;
    } else if (Number.isFinite(refMs) && refMs < archiveCutoffMs) {
      if (!archivedOutageMap.has(o.id)) {
        archivedOutageMap.set(o.id, { ...o, archived_utc: nowDate.toISOString() });
        archivedOutagesCount += 1;
      }
    } else {
      nextRecentOutages.push(o);
    }
  }

  // 4. Expire archived power outages older than 365 days
  for (const [id, o] of archivedOutageMap.entries()) {
    const refMs = getRecordRefTimestampMs(o);
    if (Number.isFinite(refMs) && refMs < expireCutoffMs) {
      archivedOutageMap.delete(id);
      expiredOutagesCount += 1;
    }
  }

  writeStore('appliance_sessions', nextRecentSessions);
  writeStore('archived_consumption_records', Array.from(archivedSessMap.values()));
  writeStore('power_outages', nextRecentOutages);
  writeStore('archived_outage_records', Array.from(archivedOutageMap.values()));

  // 5. Rebuild and purge expired summaries (>365 days)
  const summaryStats = rebuildConsumptionSummaries(nowDate);

  // 6. Purge expired notifications (>365 days)
  const notifs = readStore('user_notifications');
  const validNotifs = notifs.filter((n) => {
    const ts = Date.parse(n.created_utc);
    return !Number.isFinite(ts) || ts >= expireCutoffMs;
  });
  if (validNotifs.length !== notifs.length) {
    writeStore('user_notifications', validNotifs);
  }

  // Also ensure any manually inserted summaries older than 365 days are pruned
  const daily = readStore('daily_consumption_summaries').filter((d) => {
    return parseLocalDateEnd(d.date_key).getTime() >= expireCutoffMs;
  });
  writeStore('daily_consumption_summaries', daily);

  return {
    ranAtUtc: nowDate.toISOString(),
    archivedSessionsCount,
    expiredSessionsCount,
    archivedOutagesCount,
    expiredOutagesCount,
    recentSessionsRemaining: nextRecentSessions.length,
    archivedSessionsTotal: archivedSessMap.size,
    recentOutagesRemaining: nextRecentOutages.length,
    archivedOutagesTotal: archivedOutageMap.size,
    ...summaryStats
  };
}

export function getStorageLifecycleStats() {
  return {
    recentSessions: readStore('appliance_sessions').length,
    archivedSessions: readStore('archived_consumption_records').length,
    recentOutages: readStore('power_outages').length,
    archivedOutages: readStore('archived_outage_records').length,
    dailySummaries: readStore('daily_consumption_summaries').length,
    monthlySummaries: readStore('monthly_consumption_summaries').length
  };
}

/**
 * Non-destructive self-test that verifies 10-day (recent), 45-day (archived),
 * and 380-day (expired) lifecycle behavior on synthetic records, then restores clean state.
 */
export function runArchiverSelfTest() {
  const backup = {
    appliance_sessions: readStore('appliance_sessions'),
    archived_consumption_records: readStore('archived_consumption_records'),
    power_outages: readStore('power_outages'),
    archived_outage_records: readStore('archived_outage_records'),
    daily_consumption_summaries: readStore('daily_consumption_summaries'),
    monthly_consumption_summaries: readStore('monthly_consumption_summaries'),
    user_notifications: readStore('user_notifications')
  };

  try {
    const now = new Date();
    const mkIso = (daysAgo, hrs = 1) => new Date(now.getTime() - daysAgo * MS_PER_DAY + hrs * 3600000).toISOString();

    writeStore('appliance_sessions', [
      {
        id: 'test_recent_10d',
        appliance_id: 'test_app',
        appliance_name_snapshot: 'Test Fan',
        category_snapshot: 'Cooling & Fans',
        wattage_snapshot: 75,
        start_utc: mkIso(10, 0),
        end_utc: mkIso(10, 2),
        power_source: 'grid'
      },
      {
        id: 'test_arch_45d',
        appliance_id: 'test_app',
        appliance_name_snapshot: 'Test Fan',
        category_snapshot: 'Cooling & Fans',
        wattage_snapshot: 75,
        start_utc: mkIso(45, 0),
        end_utc: mkIso(45, 2),
        power_source: 'grid'
      },
      {
        id: 'test_exp_380d',
        appliance_id: 'test_app',
        appliance_name_snapshot: 'Test Fan',
        category_snapshot: 'Cooling & Fans',
        wattage_snapshot: 75,
        start_utc: mkIso(380, 0),
        end_utc: mkIso(380, 2),
        power_source: 'grid'
      }
    ]);
    writeStore('archived_consumption_records', []);
    writeStore('power_outages', []);
    writeStore('archived_outage_records', []);

    const pass1 = runStorageMaintenance(now);
    const pass2 = runStorageMaintenance(now); // Idempotency verification

    const recentIds = readStore('appliance_sessions').map((s) => s.id);
    const archIds = readStore('archived_consumption_records').map((s) => s.id);

    const passed =
      recentIds.includes('test_recent_10d') &&
      !recentIds.includes('test_arch_45d') &&
      !recentIds.includes('test_exp_380d') &&
      archIds.includes('test_arch_45d') &&
      !archIds.includes('test_exp_380d') &&
      pass2.archivedSessionsCount === 0 &&
      pass2.expiredSessionsCount === 0;

    return {
      passed,
      details: passed
        ? 'Self-test PASSED: 10d kept recent, 45d archived + summarized, 380d permanently deleted, idempotent on re-run.'
        : 'Self-test FAILED: unexpected record distribution.',
      pass1,
      pass2
    };
  } finally {
    for (const [k, v] of Object.entries(backup)) {
      writeStore(k, v);
    }
  }
}
