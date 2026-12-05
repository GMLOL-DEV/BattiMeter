/**
 * js/app.js
 * Main application coordinator wiring all BattiMeter ES6 modules,
 * live UTC-driven UI updates, Service Worker registration, and offline lifecycle hooks.
 */

import {
  addPredefinedAppliance,
  createAppliance,
  formatDurationHMS,
  getActiveSessionForAppliance,
  getApplianceById,
  getAppliances,
  getRunningAppliances,
  getSessionElapsedSeconds,
  removeAppliance,
  setApplianceActive,
  toggleAppliance,
  updateAppliance
} from './appliances.js';
import {
  getStorageLifecycleStats,
  runArchiverSelfTest,
  runStorageMaintenance
} from './archiver.js';
import {
  calculateMonthlyConsumption,
  calculateTodayConsumption,
  formatCurrency,
  formatHoursMinutes,
  getApplianceConsumptionStats,
  toLocalDateKey
} from './calculator.js';
import {
  clearAllNotifications,
  emitToast,
  evaluateAlertThresholds,
  getNotifications,
  getUnreadCount,
  markAllNotificationsRead,
  setToastListener
} from './notifications.js';
import {
  endOutage,
  getAllOutagesUnified,
  getCurrentPowerSource,
  getUpsLiveStatus,
  recordOutageLoadChange,
  startOutage
} from './outage.js';
import { generateReport, renderReportCharts } from './reports.js';
import {
  APPLIANCE_CATEGORIES,
  APPLIANCE_ICONS,
  PREDEFINED_APPLIANCES,
  exportDatabase,
  getActiveBatteryConfig,
  getActiveTariff,
  importDatabase,
  initializeStorage,
  readStore,
  saveBatteryConfig,
  saveTariff,
  updateHouseholdProfile
} from './storage.js';

const state = {
  activeView: 'overview',
  reportPeriod: 'daily',
  customStartDate: '',
  customEndDate: '',
  reportApplianceId: 'all',
  liveTimerId: null,
  maintenanceTimerId: null
};

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function showToast({ message, severity = 'info' }) {
  const container = document.getElementById('toast-container');
  if (!container) return;
  const el = document.createElement('div');
  const cls = severity === 'danger'
    ? 'toast-danger'
    : severity === 'warn'
      ? 'toast-warn'
      : severity === 'success'
        ? 'toast-success'
        : '';
  el.className = `toast ${cls}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 4500);
}

function applyTheme(theme) {
  const target = theme === 'light' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', target);
  const iconEl = document.getElementById('theme-icon');
  if (iconEl) iconEl.textContent = target === 'light' ? '🌙' : '☀️';
}

function updateNetworkStatus() {
  const pill = document.getElementById('network-status-pill');
  if (!pill) return;
  pill.textContent = navigator.onLine ? 'Online • Offline-Ready PWA' : 'Offline Mode (Local Data)';
}

function switchView(viewName) {
  state.activeView = viewName;
  document.querySelectorAll('.view-section').forEach((sec) => {
    sec.classList.toggle('active', sec.id === `view-${viewName}`);
  });
  document.querySelectorAll('.nav-tab, .mobile-nav-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === viewName);
  });

  if (viewName === 'analytics') {
    renderAnalyticsView();
  } else if (viewName === 'settings') {
    populateSettingsForm();
    renderSettingsView();
  } else if (viewName === 'ups') {
    populateBatteryForm();
    renderUpsView();
  } else if (viewName === 'appliances') {
    renderAppliancesView();
  } else {
    renderOverviewView();
  }
}

function populateStaticSelects() {
  const catFilter = document.getElementById('appliance-category-filter');
  const appCat = document.getElementById('app-category');
  const appIcon = document.getElementById('app-icon');

  if (catFilter && catFilter.options.length <= 1) {
    for (const c of APPLIANCE_CATEGORIES) {
      catFilter.add(new Option(c, c));
    }
  }
  if (appCat && appCat.options.length === 0) {
    for (const c of APPLIANCE_CATEGORIES) {
      appCat.add(new Option(c, c));
    }
  }
  if (appIcon && appIcon.options.length === 0) {
    for (const ico of APPLIANCE_ICONS) {
      appIcon.add(new Option(`${ico.value} ${ico.label}`, ico.value));
    }
  }
}

function renderGlobalHeaderAndBanners(upsStatus, todayCalc, monthCalc, running = [], nowDate = new Date()) {
  const isUps = upsStatus.mode === 'ups';
  const badge = document.getElementById('power-mode-badge');
  const modeText = document.getElementById('power-mode-text');
  const headerBtn = document.getElementById('header-outage-btn');

  if (badge && modeText) {
    badge.className = `status-badge ${isUps ? 'status-ups' : 'status-grid'}`;
    modeText.textContent = isUps ? 'UPS Mode' : 'Grid Mode';
  }
  if (headerBtn) {
    headerBtn.textContent = isUps ? 'Electricity Restored' : 'Electricity Gone';
    headerBtn.className = `btn btn-sm ${isUps ? 'btn-success' : 'btn-warning'}`;
  }

  const unread = getUnreadCount();
  const notifBadge = document.getElementById('notif-badge');
  if (notifBadge) {
    notifBadge.textContent = String(unread);
    notifBadge.classList.toggle('hidden', unread === 0);
  }

  const banner = document.getElementById('global-alert-banner');
  if (banner) {
    const profile = readStore('household_profile');
    const warnings = [];
    if (isUps && upsStatus.isDepleted) {
      warnings.push('UPS battery estimated depleted (0%). Switch off heavy loads.');
    } else if (isUps && upsStatus.isLowBattery) {
      warnings.push(`Low estimated UPS battery: ${upsStatus.batteryPct.toFixed(0)}% remaining (${upsStatus.runtimeFormatted}).`);
    }
    if (upsStatus.isOverloaded) {
      warnings.push(`Inverter overload warning: ${upsStatus.currentLoadWatts} W exceeds ${upsStatus.maxInverterWatts} W limit.`);
    }
    if (todayCalc && todayCalc.totalKwh >= Number(profile.daily_kwh_alert || 15)) {
      warnings.push(`Daily usage (${todayCalc.totalKwh.toFixed(2)} kWh) exceeded alert limit (${profile.daily_kwh_alert} kWh).`);
    }
    if (monthCalc) {
      const mLimit = Number(profile.monthly_kwh_alert || 300);
      if (monthCalc.totalKwh >= mLimit) {
        warnings.push(`Monthly usage (${monthCalc.totalKwh.toFixed(2)} kWh) reached limit (${mLimit} kWh).`);
      } else if (monthCalc.totalKwh >= mLimit * 0.85) {
        warnings.push(`Approaching monthly limit (${Math.round((monthCalc.totalKwh / mLimit) * 100)}% of ${mLimit} kWh).`);
      }
      if (monthCalc.estimatedCost >= Number(profile.monthly_bill_alert || 12000)) {
        warnings.push(`Estimated monthly bill (${formatCurrency(monthCalc.estimatedCost, monthCalc.currency)}) exceeded alert limit.`);
      }
    }
    const longRunSec = Number(profile.long_run_hours_alert || 12) * 3600;
    for (const item of running) {
      const sec = getSessionElapsedSeconds(item.session, nowDate);
      if (sec >= longRunSec) {
        warnings.push(`${item.appliance.name} running for ${(sec / 3600).toFixed(1)}h.`);
      }
    }
    if (warnings.length > 0) {
      banner.textContent = warnings.join(' • ');
      banner.classList.remove('hidden');
    } else {
      banner.classList.add('hidden');
    }
  }
}

function renderOverviewView(nowDate = new Date()) {
  const profile = readStore('household_profile');
  const todayCalc = calculateTodayConsumption(nowDate);
  const monthCalc = calculateMonthlyConsumption(nowDate);
  const upsStatus = getUpsLiveStatus(nowDate);
  const running = getRunningAppliances();

  const labelEl = document.getElementById('overview-household-label');
  if (labelEl) {
    labelEl.textContent = `${profile.household_name} • Live UTC-timestamped estimates`;
  }

  document.getElementById('kpi-today-kwh').textContent = `${todayCalc.totalKwh.toFixed(3)} kWh`;
  document.getElementById('kpi-today-cost').textContent = `Est. ${formatCurrency(todayCalc.estimatedCost, todayCalc.currency)}`;
  document.getElementById('kpi-month-kwh').textContent = `${monthCalc.totalKwh.toFixed(3)} kWh`;
  document.getElementById('kpi-month-split').textContent = `Grid: ${monthCalc.gridKwh.toFixed(2)} | UPS: ${monthCalc.upsKwh.toFixed(2)} kWh`;
  document.getElementById('kpi-month-bill').textContent = formatCurrency(monthCalc.estimatedCost, monthCalc.currency);
  document.getElementById('kpi-tariff-rate').textContent = `Tariff: ${formatCurrency(monthCalc.tariffRate, monthCalc.currency)} / kWh`;
  document.getElementById('kpi-current-load').textContent = `${upsStatus.currentLoadWatts} W`;
  document.getElementById('kpi-active-count').textContent = `${running.length} appliance${running.length === 1 ? '' : 's'} running`;

  // UPS Mini Card
  const pct = upsStatus.batteryPct;
  document.getElementById('overview-ups-pct').textContent = `${pct.toFixed(0)}%`;
  const bar = document.getElementById('overview-ups-bar');
  bar.style.width = `${pct.toFixed(1)}%`;
  bar.className = `progress-fill ${pct <= 20 ? 'low' : pct <= 45 ? 'warn' : ''}`;
  document.getElementById('overview-ups-runtime').textContent = upsStatus.runtimeFormatted;
  document.getElementById('overview-ups-load').textContent = `${upsStatus.currentLoadWatts} W`;

  const goneBtn = document.getElementById('overview-gone-btn');
  const resBtn = document.getElementById('overview-restored-btn');
  goneBtn.disabled = upsStatus.mode === 'ups';
  resBtn.disabled = upsStatus.mode !== 'ups';

  // Running Appliances List
  const runContainer = document.getElementById('overview-running-list');
  if (running.length === 0) {
    runContainer.innerHTML = `<p class="muted">No appliances currently marked ON. Open Devices to toggle appliances.</p>`;
  } else {
    runContainer.innerHTML = running.map(({ appliance, session }) => {
      const sec = getSessionElapsedSeconds(session, nowDate);
      return `
        <div class="list-row">
          <div class="list-row-main">
            <span aria-hidden="true">${escapeHtml(appliance.icon || '🔌')}</span>
            <div>
              <div class="list-row-title">${escapeHtml(appliance.name)}</div>
              <div class="list-row-meta">${session.wattage_snapshot} W • ${formatDurationHMS(sec)} (${session.power_source.toUpperCase()})</div>
            </div>
          </div>
          <button class="btn btn-danger btn-xs" data-toggle-appliance="${escapeHtml(appliance.id)}" type="button">Turn OFF</button>
        </div>
      `;
    }).join('');
  }

  // Top Consumers Today
  const topContainer = document.getElementById('overview-top-consumers');
  if (todayCalc.byAppliance.length === 0) {
    topContainer.innerHTML = `<p class="muted">No electricity usage recorded today yet.</p>`;
  } else {
    topContainer.innerHTML = todayCalc.byAppliance.slice(0, 5).map((item) => `
      <div class="list-row">
        <div>
          <div class="list-row-title">${escapeHtml(item.applianceName)}</div>
          <div class="list-row-meta">${formatHoursMinutes(item.hours)} • ${escapeHtml(item.category)}</div>
        </div>
        <div style="text-align:right;">
          <div class="list-row-title">${item.totalKwh.toFixed(3)} kWh</div>
          <div class="list-row-meta">${formatCurrency(item.estimatedCost, todayCalc.currency)}</div>
        </div>
      </div>
    `).join('');
  }
}

function renderAppliancesView(nowDate = new Date()) {
  const search = (document.getElementById('appliance-search')?.value || '').trim().toLowerCase();
  const catFilter = document.getElementById('appliance-category-filter')?.value || 'all';
  const statusFilter = document.getElementById('appliance-status-filter')?.value || 'active';

  const appliances = getAppliances({ includeInactive: true });
  const grid = document.getElementById('appliance-grid');

  const filtered = appliances.filter((app) => {
    const activeSession = getActiveSessionForAppliance(app.id);
    if (statusFilter === 'active' && !app.is_active) return false;
    if (statusFilter === 'deactivated' && app.is_active) return false;
    if (statusFilter === 'running' && !activeSession) return false;
    if (catFilter !== 'all' && app.category !== catFilter) return false;
    if (search && !app.name.toLowerCase().includes(search) && !app.category.toLowerCase().includes(search)) {
      return false;
    }
    return true;
  });

  if (filtered.length === 0) {
    grid.innerHTML = `<div class="panel"><p class="muted">No appliances match the current filter. Add one from the Predefined Catalog or create a Custom Appliance.</p></div>`;
    return;
  }

  grid.innerHTML = filtered.map((app) => {
    const activeSession = getActiveSessionForAppliance(app.id);
    const isOn = Boolean(activeSession);
    const stats = getApplianceConsumptionStats(app.id, nowDate);
    const elapsedSec = activeSession ? getSessionElapsedSeconds(activeSession, nowDate) : 0;

    return `
      <article class="appliance-card ${isOn ? 'is-on' : ''} ${!app.is_active ? 'is-deactivated' : ''}" data-app-card="${escapeHtml(app.id)}">
        <div class="appliance-card-top">
          <div class="appliance-title-wrap">
            <div class="appliance-icon" aria-hidden="true">${escapeHtml(app.icon || '🔌')}</div>
            <div>
              <h3 class="appliance-name">${escapeHtml(app.name)}</h3>
              <span class="appliance-cat">${escapeHtml(app.category)}</span>
            </div>
          </div>
          <span class="status-badge ${isOn ? 'status-grid' : ''}">
            ${!app.is_active ? 'Deactivated' : isOn ? 'ON' : 'OFF'}
          </span>
        </div>

        <div class="appliance-stats">
          <div>
            <span class="muted">Rated</span>
            <strong>${app.wattage} W</strong>
          </div>
          <div>
            <span class="muted">Today</span>
            <strong data-today-kwh="${escapeHtml(app.id)}">${stats.todayKwh.toFixed(3)} kWh</strong>
          </div>
          <div>
            <span class="muted">Total</span>
            <strong data-total-kwh="${escapeHtml(app.id)}">${stats.totalKwh.toFixed(2)} kWh</strong>
          </div>
        </div>

        <div class="appliance-timer" data-timer="${escapeHtml(app.id)}">
          ${isOn ? `Running: ${formatDurationHMS(elapsedSec)}` : '<span class="muted">Idle</span>'}
        </div>

        <div class="appliance-actions">
          <button
            class="btn toggle-power-btn ${isOn ? 'btn-danger' : 'btn-success'}"
            data-toggle-appliance="${escapeHtml(app.id)}"
            ${!app.is_active ? 'disabled' : ''}
            type="button">
            ${isOn ? 'Turn OFF' : 'Turn ON'}
          </button>
          <button class="btn btn-secondary btn-sm" data-edit-appliance="${escapeHtml(app.id)}" type="button" title="Edit Appliance">Edit</button>
          <button class="btn btn-ghost btn-sm" data-deactivate-appliance="${escapeHtml(app.id)}" type="button" title="${app.is_active ? 'Deactivate' : 'Reactivate'}">
            ${app.is_active ? 'Disable' : 'Enable'}
          </button>
          <button class="btn btn-ghost btn-sm" data-remove-appliance="${escapeHtml(app.id)}" type="button" title="Remove Appliance">&times;</button>
        </div>
      </article>
    `;
  }).join('');
}

function updateAppliancesLiveTimers(nowDate = new Date()) {
  const cards = document.querySelectorAll('[data-app-card]');
  if (cards.length === 0) return;
  cards.forEach((card) => {
    const appId = card.dataset.appCard;
    const activeSession = getActiveSessionForAppliance(appId);
    if (!activeSession) return;
    const stats = getApplianceConsumptionStats(appId, nowDate);
    const elapsedSec = getSessionElapsedSeconds(activeSession, nowDate);
    const todayEl = card.querySelector(`[data-today-kwh="${appId}"]`);
    const totalEl = card.querySelector(`[data-total-kwh="${appId}"]`);
    const timerEl = card.querySelector(`[data-timer="${appId}"]`);
    if (todayEl) todayEl.textContent = `${stats.todayKwh.toFixed(3)} kWh`;
    if (totalEl) totalEl.textContent = `${stats.totalKwh.toFixed(2)} kWh`;
    if (timerEl) timerEl.textContent = `Running: ${formatDurationHMS(elapsedSec)}`;
  });
}

function renderUpsView(nowDate = new Date()) {
  const status = getUpsLiveStatus(nowDate);
  const isUps = status.mode === 'ups';

  const chip = document.getElementById('ups-status-chip');
  chip.className = `status-badge ${isUps ? 'status-ups' : 'status-grid'}`;
  chip.textContent = isUps ? `UPS Mode (${formatDurationHMS(status.elapsedOutageSeconds)})` : 'Grid Mode';

  document.getElementById('ups-pct-display').textContent = `${status.batteryPct.toFixed(1)}%`;
  const fill = document.getElementById('ups-progress-fill');
  fill.style.width = `${status.batteryPct.toFixed(1)}%`;
  fill.className = `progress-fill ${status.batteryPct <= 20 ? 'low' : status.batteryPct <= 45 ? 'warn' : ''}`;

  document.getElementById('ups-usable-wh-text').textContent = `Usable Battery Capacity: ${status.usableCapacityWh.toFixed(1)} Wh`;
  document.getElementById('ups-runtime-display').textContent = status.runtimeFormatted;
  document.getElementById('ups-load-display').textContent = `${status.currentLoadWatts} W`;
  document.getElementById('ups-consumed-display').textContent = `${status.whConsumed.toFixed(1)} Wh`;
  document.getElementById('ups-remaining-wh-display').textContent = `${status.remainingWh.toFixed(1)} Wh`;

  document.getElementById('ups-gone-btn').disabled = isUps;
  document.getElementById('ups-restored-btn').disabled = !isUps;

  const warnBox = document.getElementById('ups-warning-box');
  const msgs = [];
  if (status.isDepleted) msgs.push('Battery estimate depleted (0%).');
  else if (status.isLowBattery) msgs.push('Battery estimate below 20% threshold.');
  if (status.isOverloaded) msgs.push(`Load (${status.currentLoadWatts} W) exceeds inverter limit (${status.maxInverterWatts} W).`);
  if (msgs.length) {
    warnBox.textContent = msgs.join(' ');
    warnBox.classList.remove('hidden');
  } else {
    warnBox.classList.add('hidden');
  }

  // Active outage intervals
  const segList = document.getElementById('outage-segments-list');
  if (!status.activeOutage) {
    segList.innerHTML = `<p class="muted">Currently on Grid Mode. Click "Electricity Gone" when an outage begins.</p>`;
  } else {
    const intervals = status.activeOutage.load_intervals || [];
    segList.innerHTML = intervals.map((seg, i) => {
      const sMs = Date.parse(seg.start_utc);
      const eMs = seg.end_utc ? Date.parse(seg.end_utc) : nowDate.getTime();
      const wh = seg.watts * ((Math.max(sMs, eMs) - sMs) / 3600000);
      return `
        <div class="list-row">
          <div>
            <div class="list-row-title">Interval #${i + 1}: ${seg.watts} W</div>
            <div class="list-row-meta">${new Date(seg.start_utc).toLocaleTimeString()} – ${seg.end_utc ? new Date(seg.end_utc).toLocaleTimeString() : 'Active'}</div>
          </div>
          <strong>${wh.toFixed(1)} Wh</strong>
        </div>
      `;
    }).join('');
  }

  // Outage History
  const outages = getAllOutagesUnified();
  document.getElementById('outage-history-count').textContent = `${outages.length} outage${outages.length === 1 ? '' : 's'} logged`;
  const histEl = document.getElementById('outage-history-list');
  if (outages.length === 0) {
    histEl.innerHTML = `<p class="muted">No power outages logged yet.</p>`;
  } else {
    histEl.innerHTML = outages.slice(0, 25).map((o) => {
      const startStr = new Date(o.start_utc).toLocaleString();
      const endStr = o.end_utc ? new Date(o.end_utc).toLocaleString() : 'Ongoing';
      const durSec = o.end_utc
        ? o.duration_seconds
        : Math.max(0, Math.floor((nowDate.getTime() - Date.parse(o.start_utc)) / 1000));
      const wh = o.end_utc ? Number(o.total_wh_consumed || 0) : status.whConsumed;
      return `
        <div class="list-row">
          <div>
            <div class="list-row-title">${startStr} &rarr; ${endStr}</div>
            <div class="list-row-meta">Duration: ${formatDurationHMS(durSec)} • Battery end: ${Number(o.battery_pct_end ?? status.batteryPct).toFixed(0)}%</div>
          </div>
          <strong>${wh.toFixed(1)} Wh</strong>
        </div>
      `;
    }).join('');
  }
}

function populateBatteryForm() {
  const cfg = getActiveBatteryConfig();
  document.getElementById('bat-voltage').value = cfg.voltage_v;
  document.getElementById('bat-capacity').value = cfg.capacity_ah;
  document.getElementById('bat-discharge').value = cfg.usable_discharge_fraction;
  document.getElementById('bat-efficiency').value = cfg.inverter_efficiency;
  document.getElementById('bat-max-watts').value = cfg.max_inverter_watts;
}

function renderAnalyticsView(nowDate = new Date()) {
  // Refresh appliance dropdown options
  const appSel = document.getElementById('report-appliance-filter');
  if (appSel) {
    const prev = state.reportApplianceId;
    appSel.innerHTML = '<option value="all">All Appliances</option>';
    for (const app of getAppliances({ includeInactive: true })) {
      appSel.add(new Option(app.name, app.id));
    }
    appSel.value = [...appSel.options].some((o) => o.value === prev) ? prev : 'all';
  }

  const todayKey = toLocalDateKey(nowDate);
  const startInput = document.getElementById('report-start-date');
  const endInput = document.getElementById('report-end-date');
  if (startInput && !startInput.value) {
    const weekAgo = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate() - 6);
    startInput.value = toLocalDateKey(weekAgo);
  }
  if (endInput && !endInput.value) {
    endInput.value = todayKey;
  }

  const report = generateReport({
    period: state.reportPeriod,
    startDate: state.customStartDate || startInput?.value || todayKey,
    endDate: state.customEndDate || endInput?.value || todayKey,
    applianceId: state.reportApplianceId,
    nowDate
  });

  document.getElementById('rep-total-kwh').textContent = `${report.totalKwh.toFixed(3)} kWh`;
  document.getElementById('rep-period-label').textContent = report.periodLabel;
  document.getElementById('rep-total-cost').textContent = formatCurrency(report.estimatedCost, report.currency);
  document.getElementById('rep-grid-ups').textContent = `${report.gridKwh.toFixed(2)} / ${report.upsKwh.toFixed(2)} kWh`;
  document.getElementById('rep-outage-count').textContent = String(report.outageCount);
  document.getElementById('rep-outage-duration').textContent = `${formatHoursMinutes(report.totalOutageSeconds / 3600)} total`;

  renderReportCharts(report, {
    dailyCanvas: document.getElementById('daily-trend-chart'),
    dailyFallback: document.getElementById('daily-trend-fallback'),
    applianceCanvas: document.getElementById('appliance-compare-chart'),
    applianceFallback: document.getElementById('appliance-compare-fallback')
  });

  const tbody = document.getElementById('report-appliance-tbody');
  if (report.byAppliance.length === 0) {
    tbody.innerHTML = `<tr><td colspan="5" class="muted">No consumption records found in this date range.</td></tr>`;
  } else {
    tbody.innerHTML = report.byAppliance.map((row) => {
      const share = report.totalKwh > 0 ? (row.totalKwh / report.totalKwh) * 100 : 0;
      return `
        <tr>
          <td><strong>${escapeHtml(row.applianceName)}</strong><br><span class="muted">${escapeHtml(row.category)}</span></td>
          <td>${formatHoursMinutes(row.hours)}</td>
          <td>${row.totalKwh.toFixed(3)} kWh</td>
          <td>${share.toFixed(1)}%</td>
          <td>${formatCurrency(row.estimatedCost, report.currency)}</td>
        </tr>
      `;
    }).join('');
  }
}

function populateSettingsForm() {
  const profile = readStore('household_profile');
  const tariff = getActiveTariff();

  document.getElementById('set-household-name').value = profile.household_name;
  document.getElementById('set-currency').value = profile.currency_symbol;
  document.getElementById('set-tariff').value = tariff.rate_per_kwh;
  document.getElementById('set-daily-limit').value = profile.daily_kwh_alert;
  document.getElementById('set-monthly-limit').value = profile.monthly_kwh_alert;
  document.getElementById('set-bill-limit').value = profile.monthly_bill_alert;
  document.getElementById('set-long-run-hours').value = profile.long_run_hours_alert;
}

function renderSettingsView() {
  // Notifications list
  const notifs = getNotifications();
  const listEl = document.getElementById('notifications-list');
  if (notifs.length === 0) {
    listEl.innerHTML = `<p class="muted">No alerts yet. Threshold warnings appear here automatically.</p>`;
  } else {
    listEl.innerHTML = notifs.slice(0, 30).map((n) => `
      <div class="list-row">
        <div>
          <div class="list-row-title">${n.read ? '' : '● '}${escapeHtml(n.title)}</div>
          <div class="list-row-meta">${escapeHtml(n.message)} • ${new Date(n.created_utc).toLocaleString()}</div>
        </div>
      </div>
    `).join('');
  }

  // Storage lifecycle stats
  const stats = getStorageLifecycleStats();
  document.getElementById('storage-stats-grid').innerHTML = `
    <div class="mini-stat"><span class="muted">Recent Sessions (1–30d)</span><strong>${stats.recentSessions}</strong></div>
    <div class="mini-stat"><span class="muted">Archived Sessions (31–365d)</span><strong>${stats.archivedSessions}</strong></div>
    <div class="mini-stat"><span class="muted">Recent Outages (1–30d)</span><strong>${stats.recentOutages}</strong></div>
    <div class="mini-stat"><span class="muted">Archived Outages (31–365d)</span><strong>${stats.archivedOutages}</strong></div>
    <div class="mini-stat"><span class="muted">Daily Summaries</span><strong>${stats.dailySummaries}</strong></div>
    <div class="mini-stat"><span class="muted">Monthly Summaries</span><strong>${stats.monthlySummaries}</strong></div>
  `;
}

function refreshActiveUI({ isTick = false } = {}) {
  const now = new Date();
  const upsStatus = getUpsLiveStatus(now);
  const todayCalc = calculateTodayConsumption(now);
  const monthCalc = calculateMonthlyConsumption(now);
  const running = getRunningAppliances();

  evaluateAlertThresholds({
    nowDate: now,
    upsStatus,
    todayCalc,
    monthCalc,
    runningAppliances: running
  });

  renderGlobalHeaderAndBanners(upsStatus, todayCalc, monthCalc, running, now);

  if (state.activeView === 'overview') renderOverviewView(now);
  else if (state.activeView === 'appliances') {
    if (isTick) updateAppliancesLiveTimers(now);
    else renderAppliancesView(now);
  }
  else if (state.activeView === 'ups') renderUpsView(now);
  else if (state.activeView === 'settings') renderSettingsView();
}

function handleToggleOutage() {
  const now = new Date();
  if (getUpsLiveStatus(now).mode === 'ups') {
    const closed = endOutage(now);
    if (closed) {
      emitToast(`Electricity restored! Outage lasted ${formatDurationHMS(closed.duration_seconds)} (${closed.total_wh_consumed.toFixed(1)} Wh).`, 'success');
    }
  } else {
    const res = startOutage(now);
    if (!res.duplicatePrevented) {
      emitToast('Switched to UPS Mode. Tracking live battery runtime.', 'warn');
    }
  }
  refreshActiveUI();
}

function openApplianceModal(editId = null) {
  const modal = document.getElementById('appliance-modal');
  const title = document.getElementById('appliance-modal-title');
  const idInput = document.getElementById('app-edit-id');
  const nameInput = document.getElementById('app-name');
  const catInput = document.getElementById('app-category');
  const wattsInput = document.getElementById('app-watts');
  const iconInput = document.getElementById('app-icon');

  if (editId) {
    const app = getApplianceById(editId);
    if (!app) return;
    title.textContent = 'Edit Appliance';
    idInput.value = app.id;
    nameInput.value = app.name;
    catInput.value = app.category;
    wattsInput.value = app.wattage;
    iconInput.value = app.icon || '🔌';
  } else {
    title.textContent = 'Add Custom Appliance';
    idInput.value = '';
    nameInput.value = '';
    catInput.value = APPLIANCE_CATEGORIES[0];
    wattsInput.value = '';
    iconInput.value = '🔌';
  }

  modal.classList.remove('hidden');
  nameInput.focus();
}

function openCatalogModal() {
  const modal = document.getElementById('catalog-modal');
  const grid = document.getElementById('catalog-grid');
  grid.innerHTML = PREDEFINED_APPLIANCES.map((item) => `
    <div class="catalog-item">
      <div><strong>${escapeHtml(item.icon)} ${escapeHtml(item.name)}</strong></div>
      <div class="muted">${escapeHtml(item.category)} • ${item.wattage} W</div>
      <button class="btn btn-primary btn-xs" data-add-preset="${escapeHtml(item.key)}" type="button">+ Add to Dashboard</button>
    </div>
  `).join('');
  modal.classList.remove('hidden');
}

function closeModal(id) {
  document.getElementById(id)?.classList.add('hidden');
}

function bindEvents() {
  // Navigation
  document.querySelectorAll('[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });
  document.querySelectorAll('[data-goto]').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.goto));
  });

  // Theme toggle
  document.getElementById('theme-toggle-btn')?.addEventListener('click', () => {
    const current = document.documentElement.getAttribute('data-theme');
    const next = current === 'light' ? 'dark' : 'light';
    updateHouseholdProfile({ theme: next });
    applyTheme(next);
  });

  // Notifications bell
  document.getElementById('notif-bell-btn')?.addEventListener('click', () => {
    switchView('settings');
  });

  // Outage buttons
  document.getElementById('header-outage-btn')?.addEventListener('click', handleToggleOutage);
  document.getElementById('overview-gone-btn')?.addEventListener('click', () => {
    if (getUpsLiveStatus().mode !== 'ups') handleToggleOutage();
  });
  document.getElementById('overview-restored-btn')?.addEventListener('click', () => {
    if (getUpsLiveStatus().mode === 'ups') handleToggleOutage();
  });
  document.getElementById('ups-gone-btn')?.addEventListener('click', () => {
    if (getUpsLiveStatus().mode !== 'ups') handleToggleOutage();
  });
  document.getElementById('ups-restored-btn')?.addEventListener('click', () => {
    if (getUpsLiveStatus().mode === 'ups') handleToggleOutage();
  });

  // Modals
  document.getElementById('overview-add-appliance-btn')?.addEventListener('click', openCatalogModal);
  document.getElementById('open-catalog-btn')?.addEventListener('click', openCatalogModal);
  document.getElementById('open-custom-modal-btn')?.addEventListener('click', () => openApplianceModal(null));

  document.querySelectorAll('[data-close-modal]').forEach((el) => {
    el.addEventListener('click', () => closeModal(el.dataset.closeModal));
  });

  // Filters
  ['appliance-search', 'appliance-category-filter', 'appliance-status-filter'].forEach((id) => {
    document.getElementById(id)?.addEventListener('input', () => renderAppliancesView());
    document.getElementById(id)?.addEventListener('change', () => renderAppliancesView());
  });

  // Delegated appliance & catalog actions
  document.addEventListener('click', (e) => {
    const toggleBtn = e.target.closest('[data-toggle-appliance]');
    if (toggleBtn) {
      const appId = toggleBtn.dataset.toggleAppliance;
      const now = new Date();
      try {
        const res = toggleAppliance(appId, getCurrentPowerSource(), now);
        if (getUpsLiveStatus(now).mode === 'ups') {
          recordOutageLoadChange(now);
        }
        emitToast(
          res.action === 'on' ? 'Appliance turned ON.' : `Appliance turned OFF (${res.kwh.toFixed(3)} kWh logged).`,
          'success'
        );
        refreshActiveUI();
      } catch (err) {
        emitToast(err.message, 'danger');
      }
      return;
    }

    const editBtn = e.target.closest('[data-edit-appliance]');
    if (editBtn) {
      openApplianceModal(editBtn.dataset.editAppliance);
      return;
    }

    const deactBtn = e.target.closest('[data-deactivate-appliance]');
    if (deactBtn) {
      const app = getApplianceById(deactBtn.dataset.deactivateAppliance);
      if (app) {
        const now = new Date();
        setApplianceActive(app.id, !app.is_active, now);
        if (getUpsLiveStatus(now).mode === 'ups') recordOutageLoadChange(now);
        emitToast(`${app.name} ${app.is_active ? 'deactivated' : 'reactivated'}.`, 'info');
        refreshActiveUI();
      }
      return;
    }

    const remBtn = e.target.closest('[data-remove-appliance]');
    if (remBtn) {
      const app = getApplianceById(remBtn.dataset.removeAppliance);
      if (app && confirm(`Remove "${app.name}"? Past consumption history will be preserved.`)) {
        const now = new Date();
        removeAppliance(app.id, now);
        if (getUpsLiveStatus(now).mode === 'ups') recordOutageLoadChange(now);
        emitToast(`${app.name} removed (history kept).`, 'info');
        refreshActiveUI();
      }
      return;
    }

    const presetBtn = e.target.closest('[data-add-preset]');
    if (presetBtn) {
      try {
        const added = addPredefinedAppliance(presetBtn.dataset.addPreset);
        emitToast(`Added ${added.name} (${added.wattage} W).`, 'success');
        closeModal('catalog-modal');
        refreshActiveUI();
      } catch (err) {
        emitToast(err.message, 'danger');
      }
    }
  });

  // Add/Edit Appliance Form
  document.getElementById('appliance-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const editId = document.getElementById('app-edit-id').value;
    const payload = {
      name: document.getElementById('app-name').value,
      category: document.getElementById('app-category').value,
      wattage: document.getElementById('app-watts').value,
      icon: document.getElementById('app-icon').value
    };
    try {
      const now = new Date();
      if (editId) {
        updateAppliance(editId, payload, now);
        if (getUpsLiveStatus(now).mode === 'ups') recordOutageLoadChange(now);
        emitToast('Appliance updated (past wattage snapshots preserved).', 'success');
      } else {
        const created = createAppliance(payload);
        emitToast(`Added ${created.name} (${created.wattage} W).`, 'success');
      }
      closeModal('appliance-modal');
      refreshActiveUI();
    } catch (err) {
      emitToast(err.message, 'danger');
    }
  });

  // Battery Config Form
  document.getElementById('battery-config-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    try {
      saveBatteryConfig({
        voltage_v: document.getElementById('bat-voltage').value,
        capacity_ah: document.getElementById('bat-capacity').value,
        usable_discharge_fraction: document.getElementById('bat-discharge').value,
        inverter_efficiency: document.getElementById('bat-efficiency').value,
        max_inverter_watts: document.getElementById('bat-max-watts').value
      });
      emitToast('UPS battery specifications saved.', 'success');
      refreshActiveUI();
    } catch (err) {
      emitToast(err.message, 'danger');
    }
  });

  // Analytics Period Tabs
  document.querySelectorAll('.period-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.period-tab').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      state.reportPeriod = tab.dataset.period;
      document.getElementById('custom-range-inputs')?.classList.toggle('hidden', state.reportPeriod !== 'custom');
      renderAnalyticsView();
    });
  });

  document.getElementById('apply-custom-range-btn')?.addEventListener('click', () => {
    state.customStartDate = document.getElementById('report-start-date').value;
    state.customEndDate = document.getElementById('report-end-date').value;
    state.reportApplianceId = document.getElementById('report-appliance-filter').value;
    renderAnalyticsView();
  });

  // Settings Form
  document.getElementById('settings-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    try {
      const currency = document.getElementById('set-currency').value;
      const tariffRate = document.getElementById('set-tariff').value;
      updateHouseholdProfile({
        household_name: document.getElementById('set-household-name').value,
        currency_symbol: currency,
        daily_kwh_alert: document.getElementById('set-daily-limit').value,
        monthly_kwh_alert: document.getElementById('set-monthly-limit').value,
        monthly_bill_alert: document.getElementById('set-bill-limit').value,
        long_run_hours_alert: document.getElementById('set-long-run-hours').value
      });
      saveTariff(tariffRate, currency);
      populateSettingsForm();
      emitToast('Household settings and electricity tariff saved.', 'success');
      refreshActiveUI();
    } catch (err) {
      emitToast(err.message, 'danger');
    }
  });

  // Notification Controls
  document.getElementById('mark-all-read-btn')?.addEventListener('click', () => {
    markAllNotificationsRead();
    refreshActiveUI();
  });
  document.getElementById('clear-notifs-btn')?.addEventListener('click', () => {
    clearAllNotifications();
    refreshActiveUI();
  });

  // Backup Export / Import
  document.getElementById('export-json-btn')?.addEventListener('click', () => {
    const data = exportDatabase();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `battimeter-backup-${toLocalDateKey(new Date())}.json`;
    a.click();
    URL.revokeObjectURL(url);
    emitToast('JSON backup exported.', 'success');
  });

  document.getElementById('import-json-input')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      importDatabase(JSON.parse(text));
      populateBatteryForm();
      populateSettingsForm();
      runStorageMaintenance();
      emitToast('JSON backup restored successfully.', 'success');
      refreshActiveUI();
    } catch (err) {
      emitToast(`Import failed: ${err.message}`, 'danger');
    } finally {
      e.target.value = '';
    }
  });

  // Storage Maintenance & Archiver Test
  document.getElementById('run-maintenance-btn')?.addEventListener('click', () => {
    const res = runStorageMaintenance();
    const msgEl = document.getElementById('archiver-status-msg');
    if (msgEl) {
      msgEl.textContent = `Maintenance complete: archived ${res.archivedSessionsCount} sessions & ${res.archivedOutagesCount} outages; expired ${res.expiredSessionsCount} sessions & ${res.expiredOutagesCount} outages.`;
    }
    renderSettingsView();
    emitToast('Storage maintenance completed.', 'success');
  });

  document.getElementById('test-archiver-btn')?.addEventListener('click', () => {
    const res = runArchiverSelfTest();
    const msgEl = document.getElementById('archiver-status-msg');
    if (msgEl) msgEl.textContent = res.details;
    emitToast(res.passed ? 'Archiver self-test PASSED!' : 'Archiver self-test FAILED.', res.passed ? 'success' : 'danger');
  });

  // Lifecycle & Network listeners
  window.addEventListener('online', updateNetworkStatus);
  window.addEventListener('offline', updateNetworkStatus);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      runStorageMaintenance();
      refreshActiveUI();
    }
  });
}

function registerServiceWorker() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {
      // Service worker registration may fail on insecure file:// origins
    });
  }
}

function bootstrap() {
  setToastListener(showToast);
  initializeStorage();
  runStorageMaintenance();

  const profile = readStore('household_profile');
  applyTheme(profile.theme);
  updateNetworkStatus();
  populateStaticSelects();
  populateBatteryForm();
  populateSettingsForm();
  bindEvents();
  registerServiceWorker();

  refreshActiveUI();

  // Live UI refresh loop (purely recalculates display from UTC timestamps)
  state.liveTimerId = setInterval(() => {
    if (document.visibilityState === 'visible') {
      refreshActiveUI({ isTick: true });
    }
  }, 1000);

  // Periodic background archiver maintenance every 15 minutes
  state.maintenanceTimerId = setInterval(() => {
    runStorageMaintenance();
  }, 15 * 60 * 1000);
}

bootstrap();
