/**
 * js/reports.js
 * Daily, Weekly, Monthly, and Custom Date-Range reporting engine
 * spanning recent and archived records, with Chart.js + SVG offline fallback.
 */

import {
  calculateConsumptionForRange,
  parseLocalDateEnd,
  parseLocalDateStart,
  toLocalDateKey
} from './calculator.js';
import { getAllOutagesUnified } from './outage.js';

let dailyChartInstance = null;
let applianceChartInstance = null;

function enumerateDateKeys(startKey, endKey) {
  const keys = [];
  const cursor = parseLocalDateStart(startKey);
  const end = parseLocalDateStart(endKey);
  let guard = 0;
  while (cursor <= end && guard < 400) {
    keys.push(toLocalDateKey(cursor));
    cursor.setDate(cursor.getDate() + 1);
    guard += 1;
  }
  return keys;
}

export function resolveReportRange({ period = 'daily', startDate, endDate, nowDate = new Date() }) {
  const todayKey = toLocalDateKey(nowDate);
  if (period === 'daily') {
    return { startKey: todayKey, endKey: todayKey, label: `Today (${todayKey})` };
  }
  if (period === 'weekly') {
    const start = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate() - 6, 0, 0, 0, 0);
    const startKey = toLocalDateKey(start);
    return { startKey, endKey: todayKey, label: `Last 7 Days (${startKey} to ${todayKey})` };
  }
  if (period === 'monthly') {
    const start = new Date(nowDate.getFullYear(), nowDate.getMonth(), 1, 0, 0, 0, 0);
    const startKey = toLocalDateKey(start);
    return { startKey, endKey: todayKey, label: `This Month (${startKey} to ${todayKey})` };
  }

  // Custom date range
  const validStart = startDate || todayKey;
  const validEnd = endDate || validStart;
  const orderedStart = validStart <= validEnd ? validStart : validEnd;
  const orderedEnd = validStart <= validEnd ? validEnd : validStart;
  return {
    startKey: orderedStart,
    endKey: orderedEnd,
    label: `Custom (${orderedStart} to ${orderedEnd})`
  };
}

export function generateReport({
  period = 'daily',
  startDate,
  endDate,
  applianceId = 'all',
  nowDate = new Date()
} = {}) {
  const range = resolveReportRange({ period, startDate, endDate, nowDate });
  const calc = calculateConsumptionForRange({
    startDate: range.startKey,
    endDate: range.endKey,
    applianceId,
    nowDate
  });

  // Fill every calendar day in range so charts have continuous day labels
  const dayMap = new Map(calc.byDay.map((d) => [d.dateKey, d]));
  const dateKeys = enumerateDateKeys(range.startKey, range.endKey);
  const dailySeries = dateKeys.map((dk) => {
    const found = dayMap.get(dk);
    return found || { dateKey: dk, totalKwh: 0, gridKwh: 0, upsKwh: 0, hours: 0 };
  });

  // Outage history overlapping [rangeStartMs, rangeEndMs]
  const rangeStartMs = parseLocalDateStart(range.startKey).getTime();
  const rangeEndMs = Math.min(parseLocalDateEnd(range.endKey).getTime(), nowDate.getTime());
  const allOutages = getAllOutagesUnified();
  const periodOutages = [];
  let totalOutageSeconds = 0;

  for (const o of allOutages) {
    const oStart = Date.parse(o.start_utc);
    const oEnd = o.end_utc ? Date.parse(o.end_utc) : nowDate.getTime();
    const overlapStart = Math.max(oStart, rangeStartMs);
    const overlapEnd = Math.min(oEnd, rangeEndMs);
    if (overlapEnd > overlapStart) {
      periodOutages.push(o);
      totalOutageSeconds += Math.floor((overlapEnd - overlapStart) / 1000);
    }
  }

  return {
    ...calc,
    period,
    startKey: range.startKey,
    endKey: range.endKey,
    periodLabel: range.label,
    dailySeries,
    outages: periodOutages,
    outageCount: periodOutages.length,
    totalOutageSeconds
  };
}

function escapeXml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function renderSvgBarChart(container, labels, values, color = '#38bdf8', unit = 'kWh') {
  if (!container) return;
  if (!labels.length || values.every((v) => v <= 0)) {
    container.innerHTML = `<p class="muted" style="padding:2rem 0;text-align:center;">No consumption data in this period yet.</p>`;
    return;
  }
  const width = 560;
  const height = 220;
  const padLeft = 42;
  const padBottom = 34;
  const padTop = 16;
  const chartW = width - padLeft - 16;
  const chartH = height - padTop - padBottom;
  const maxVal = Math.max(...values, 0.01);
  const slotW = chartW / labels.length;
  const barW = Math.max(8, Math.min(36, slotW * 0.62));

  const bars = values.map((val, i) => {
    const h = (val / maxVal) * chartH;
    const x = padLeft + i * slotW + (slotW - barW) / 2;
    const y = padTop + (chartH - h);
    const shortLabel = labels[i].length > 10 ? `${labels[i].slice(0, 9)}…` : labels[i];
    return `
      <g>
        <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="4" fill="${color}">
          <title>${escapeXml(labels[i])}: ${val.toFixed(3)} ${unit}</title>
        </rect>
        <text x="${(x + barW / 2).toFixed(1)}" y="${height - 12}" text-anchor="middle" fill="#94a3b8" font-size="10">${escapeXml(shortLabel)}</text>
      </g>
    `;
  }).join('');

  container.innerHTML = `
    <svg viewBox="0 0 ${width} ${height}" width="100%" height="220" role="img" aria-label="Consumption Bar Chart">
      <line x1="${padLeft}" y1="${padTop}" x2="${padLeft}" y2="${padTop + chartH}" stroke="#334155" stroke-width="1"/>
      <line x1="${padLeft}" y1="${padTop + chartH}" x2="${width - 12}" y2="${padTop + chartH}" stroke="#334155" stroke-width="1"/>
      <text x="${padLeft - 6}" y="${padTop + 8}" text-anchor="end" fill="#94a3b8" font-size="10">${maxVal.toFixed(2)}</text>
      <text x="${padLeft - 6}" y="${padTop + chartH}" text-anchor="end" fill="#94a3b8" font-size="10">0</text>
      ${bars}
    </svg>
  `;
}

export function renderReportCharts(report, {
  dailyCanvas,
  dailyFallback,
  applianceCanvas,
  applianceFallback
}) {
  const ChartLib = typeof globalThis !== 'undefined' ? globalThis.Chart : null;
  const dayLabels = report.dailySeries.map((d) => d.dateKey.slice(5));
  const dayGridValues = report.dailySeries.map((d) => Number(d.gridKwh.toFixed(4)));
  const dayUpsValues = report.dailySeries.map((d) => Number(d.upsKwh.toFixed(4)));
  const dayTotalValues = report.dailySeries.map((d) => Number(d.totalKwh.toFixed(4)));

  const topApps = report.byAppliance.slice(0, 8);
  const appLabels = topApps.map((a) => a.applianceName);
  const appValues = topApps.map((a) => Number(a.totalKwh.toFixed(4)));

  if (ChartLib && dailyCanvas && applianceCanvas) {
    dailyCanvas.classList.remove('hidden');
    applianceCanvas.classList.remove('hidden');
    dailyFallback?.classList.add('hidden');
    applianceFallback?.classList.add('hidden');

    if (dailyChartInstance) dailyChartInstance.destroy();
    if (applianceChartInstance) applianceChartInstance.destroy();

    dailyChartInstance = new ChartLib(dailyCanvas.getContext('2d'), {
      type: 'bar',
      data: {
        labels: dayLabels,
        datasets: [
          {
            label: 'Grid (kWh)',
            data: dayGridValues,
            backgroundColor: 'rgba(56, 189, 248, 0.8)',
            borderRadius: 4
          },
          {
            label: 'UPS (kWh)',
            data: dayUpsValues,
            backgroundColor: 'rgba(245, 158, 11, 0.85)',
            borderRadius: 4
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        scales: {
          x: { stacked: true, ticks: { color: '#94a3b8' }, grid: { display: false } },
          y: { stacked: true, beginAtZero: true, ticks: { color: '#94a3b8' } }
        },
        plugins: {
          legend: { labels: { color: '#94a3b8' } }
        }
      }
    });

    applianceChartInstance = new ChartLib(applianceCanvas.getContext('2d'), {
      type: 'bar',
      data: {
        labels: appLabels,
        datasets: [
          {
            label: 'Energy (kWh)',
            data: appValues,
            backgroundColor: [
              '#38bdf8', '#22c55e', '#f59e0b', '#a855f7',
              '#ec4899', '#14b8a6', '#f97316', '#6366f1'
            ],
            borderRadius: 6
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        indexAxis: 'y',
        scales: {
          x: { beginAtZero: true, ticks: { color: '#94a3b8' } },
          y: { ticks: { color: '#94a3b8' }, grid: { display: false } }
        },
        plugins: {
          legend: { display: false }
        }
      }
    });
    return;
  }

  // Offline SVG Fallback if Chart.js is not loaded
  dailyCanvas?.classList.add('hidden');
  applianceCanvas?.classList.add('hidden');
  dailyFallback?.classList.remove('hidden');
  applianceFallback?.classList.remove('hidden');

  renderSvgBarChart(dailyFallback, dayLabels, dayTotalValues, '#38bdf8', 'kWh');
  renderSvgBarChart(applianceFallback, appLabels, appValues, '#22c55e', 'kWh');
}
