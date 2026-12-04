/**
 * js/notifications.js
 * In-app notification center, threshold alert evaluator, and toast dispatcher.
 */

import { getSessionElapsedSeconds } from './appliances.js';
import { formatCurrency, toLocalDateKey, toLocalMonthKey } from './calculator.js';
import { generateId, readStore, writeStore } from './storage.js';

let toastListener = null;

export function setToastListener(fn) {
  toastListener = typeof fn === 'function' ? fn : null;
}

export function emitToast(message, severity = 'info') {
  if (toastListener) {
    toastListener({ message, severity });
  }
}

export function getNotifications() {
  return readStore('user_notifications').slice().sort(
    (a, b) => Date.parse(b.created_utc) - Date.parse(a.created_utc)
  );
}

export function getUnreadCount() {
  return readStore('user_notifications').filter((n) => !n.read).length;
}

export function pushNotification({ type, severity = 'info', title, message, dedupeKey = null, nowDate = new Date() }) {
  const list = readStore('user_notifications');
  if (dedupeKey && list.some((n) => n.dedupe_key === dedupeKey)) {
    return null;
  }
  const entry = {
    id: generateId('notif'),
    type: type || 'system',
    severity,
    title: String(title || 'Alert'),
    message: String(message || ''),
    created_utc: nowDate.toISOString(),
    read: false,
    dedupe_key: dedupeKey
  };
  list.unshift(entry);
  // Keep list bounded to latest 150 entries
  writeStore('user_notifications', list.slice(0, 150));
  emitToast(`${entry.title}: ${entry.message}`, severity);
  return entry;
}

export function markAllNotificationsRead() {
  const list = readStore('user_notifications').map((n) => ({ ...n, read: true }));
  writeStore('user_notifications', list);
  return list;
}

export function clearAllNotifications() {
  writeStore('user_notifications', []);
}

export function evaluateAlertThresholds({
  nowDate = new Date(),
  upsStatus,
  todayCalc,
  monthCalc,
  runningAppliances = []
}) {
  const profile = readStore('household_profile');
  const todayKey = toLocalDateKey(nowDate);
  const monthKey = toLocalMonthKey(nowDate);
  const created = [];

  if (upsStatus && upsStatus.mode === 'ups' && upsStatus.activeOutage) {
    const outId = upsStatus.activeOutage.id;
    if (upsStatus.isDepleted) {
      const n = pushNotification({
        type: 'ups_depleted',
        severity: 'danger',
        title: 'UPS Battery Estimated Depleted',
        message: 'Estimated usable UPS battery capacity has reached 0%. Reduce load immediately.',
        dedupeKey: `ups_depleted_${outId}`,
        nowDate
      });
      if (n) created.push(n);
    } else if (upsStatus.isLowBattery) {
      const n = pushNotification({
        type: 'ups_low',
        severity: 'warn',
        title: 'Low Estimated UPS Battery',
        message: `Estimated battery is at ${upsStatus.batteryPct.toFixed(0)}% (${upsStatus.runtimeFormatted} remaining).`,
        dedupeKey: `ups_low_${outId}`,
        nowDate
      });
      if (n) created.push(n);
    }

    if (upsStatus.isOverloaded) {
      const n = pushNotification({
        type: 'ups_overload',
        severity: 'danger',
        title: 'Inverter Overload Warning',
        message: `Current UPS load (${upsStatus.currentLoadWatts} W) exceeds max inverter limit (${upsStatus.maxInverterWatts} W).`,
        dedupeKey: `ups_overload_${outId}_${upsStatus.currentLoadWatts}`,
        nowDate
      });
      if (n) created.push(n);
    }
  }

  if (todayCalc && todayCalc.totalKwh >= Number(profile.daily_kwh_alert || 15)) {
    const n = pushNotification({
      type: 'daily_high',
      severity: 'warn',
      title: 'High Daily Consumption',
      message: `Today's estimated usage reached ${todayCalc.totalKwh.toFixed(2)} kWh (limit: ${profile.daily_kwh_alert} kWh).`,
      dedupeKey: `daily_high_${todayKey}`,
      nowDate
    });
    if (n) created.push(n);
  }

  if (monthCalc) {
    const mLimit = Number(profile.monthly_kwh_alert || 300);
    if (monthCalc.totalKwh >= mLimit) {
      const n = pushNotification({
        type: 'monthly_limit',
        severity: 'danger',
        title: 'Monthly Consumption Limit Reached',
        message: `Monthly usage reached ${monthCalc.totalKwh.toFixed(2)} kWh (limit: ${mLimit} kWh).`,
        dedupeKey: `monthly_limit_${monthKey}`,
        nowDate
      });
      if (n) created.push(n);
    } else if (monthCalc.totalKwh >= mLimit * 0.85) {
      const n = pushNotification({
        type: 'monthly_approaching',
        severity: 'warn',
        title: 'Approaching Monthly Consumption Limit',
        message: `Monthly usage is ${monthCalc.totalKwh.toFixed(2)} kWh (${Math.round((monthCalc.totalKwh / mLimit) * 100)}% of ${mLimit} kWh limit).`,
        dedupeKey: `monthly_approaching_${monthKey}`,
        nowDate
      });
      if (n) created.push(n);
    }

    const billLimit = Number(profile.monthly_bill_alert || 12000);
    if (monthCalc.estimatedCost >= billLimit) {
      const n = pushNotification({
        type: 'high_bill',
        severity: 'warn',
        title: 'High Estimated Monthly Bill',
        message: `Estimated bill reached ${formatCurrency(monthCalc.estimatedCost, monthCalc.currency)} (alert at ${formatCurrency(billLimit, monthCalc.currency)}).`,
        dedupeKey: `high_bill_${monthKey}`,
        nowDate
      });
      if (n) created.push(n);
    }
  }

  const longRunHours = Number(profile.long_run_hours_alert || 12);
  const longRunThresholdSec = longRunHours * 3600;
  for (const item of runningAppliances) {
    const sec = getSessionElapsedSeconds(item.session, nowDate);
    if (sec >= longRunThresholdSec) {
      const n = pushNotification({
        type: 'long_running',
        severity: 'warn',
        title: 'Appliance Running Long Period',
        message: `${item.appliance.name} has been ON for ${(sec / 3600).toFixed(1)} hours.`,
        dedupeKey: `long_run_${item.session.origin_start_utc || item.session.start_utc}_${item.appliance.id}`,
        nowDate
      });
      if (n) created.push(n);
    }
  }

  return created;
}
