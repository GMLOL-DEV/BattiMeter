import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import * as storage from '../js/storage.js';
import * as appliances from '../js/appliances.js';
import * as calc from '../js/calculator.js';
import * as outage from '../js/outage.js';
import * as reports from '../js/reports.js';
import * as archiver from '../js/archiver.js';
import * as notifications from '../js/notifications.js';

function testStorageAndBackup() {
  storage.clearAllStoresForTest();
  storage.initializeStorage();

  const starterApps = storage.readStore('appliances');
  assert.ok(starterApps.length >= 4, 'Should seed starter predefined appliances');

  const exported = storage.exportDatabase();
  storage.clearAllStoresForTest();
  storage.importDatabase(exported);
  assert.equal(storage.readStore('appliances').length, starterApps.length);

  // Corrupt store resilience check
  assert.equal(storage.validateCollection('appliances', 'not-an-array'), false);
  assert.equal(storage.validateCollection('household_profile', []), false);
}

function testAppliancesAndSnapshots() {
  storage.clearAllStoresForTest();
  storage.initializeStorage();

  const fan = appliances.createAppliance({
    name: 'Master Fan',
    category: 'Cooling & Fans',
    wattage: 75,
    icon: '🌀'
  });

  const t0 = new Date('2026-12-01T10:00:00Z');
  const firstOn = appliances.turnApplianceOn(fan.id, 'grid', t0);
  const secondOn = appliances.turnApplianceOn(fan.id, 'grid', t0);
  assert.equal(firstOn.duplicatePrevented, false);
  assert.equal(secondOn.duplicatePrevented, true, 'Duplicate active session must be prevented');

  const t1 = new Date('2026-12-01T18:00:00Z');
  const offRes = appliances.turnApplianceOff(fan.id, t1);
  assert.ok(Math.abs(offRes.kwh - 0.6) < 1e-9, '75W * 8h must equal 0.6 kWh');

  // Edit wattage later -> historical session snapshot must stay 75W
  appliances.updateAppliance(fan.id, { wattage: 120 });
  const sessions = storage.readStore('appliance_sessions');
  assert.equal(sessions[0].wattage_snapshot, 75);

  // Remove appliance -> historical sessions remain intact
  appliances.removeAppliance(fan.id);
  assert.equal(storage.readStore('appliance_sessions').length, 1);
}

function testMidnightSplitAndCalculator() {
  storage.clearAllStoresForTest();
  storage.initializeStorage();

  const d1 = new Date(2026, 11, 2, 22, 0, 0, 0);
  const d2 = new Date(2026, 11, 3, 2, 0, 0, 0);
  const session = {
    id: 'sess_midnight',
    appliance_id: 'heater_1',
    appliance_name_snapshot: 'Electric Iron',
    category_snapshot: 'Laundry & Heating',
    wattage_snapshot: 1000,
    start_utc: d1.toISOString(),
    end_utc: d2.toISOString(),
    power_source: 'grid'
  };
  storage.writeStore('appliance_sessions', [session]);
  // Also place copy in archive to confirm deduplication
  storage.writeStore('archived_consumption_records', [session]);

  const res = calc.calculateConsumptionForRange({
    startDate: '2026-12-02',
    endDate: '2026-12-03',
    nowDate: d2
  });
  assert.equal(res.byDay.length, 2);
  assert.ok(Math.abs(res.byDay[0].totalKwh - 2.0) < 1e-9);
  assert.ok(Math.abs(res.byDay[1].totalKwh - 2.0) < 1e-9);
  assert.ok(Math.abs(res.totalKwh - 4.0) < 1e-9, 'Must not double-count across recent and archived');
  assert.ok(Math.abs(res.estimatedCost - 4.0 * 35) < 1e-9);
}

function testOutageAndUpsRuntime() {
  storage.clearAllStoresForTest();
  storage.initializeStorage();

  // Zero-load safety check
  const idle = outage.getUpsLiveStatus();
  assert.equal(idle.runtimeFormatted, 'Standby / No Load');
  assert.ok(Math.abs(idle.usableCapacityWh - 1224) < 1e-6);

  const fan = appliances.createAppliance({ name: 'Fan', category: 'Cooling & Fans', wattage: 100, icon: '🌀' });
  const tv = appliances.createAppliance({ name: 'TV', category: 'Entertainment & Computing', wattage: 200, icon: '📺' });

  const t0 = new Date('2026-12-04T09:00:00Z');
  appliances.turnApplianceOn(fan.id, 'grid', t0);

  const t1 = new Date('2026-12-04T10:00:00Z');
  const start1 = outage.startOutage(t1);
  const start2 = outage.startOutage(t1);
  assert.equal(start1.duplicatePrevented, false);
  assert.equal(start2.duplicatePrevented, true, 'Duplicate active outage must be prevented');
  assert.equal(appliances.getActiveSessionForAppliance(fan.id).power_source, 'ups');
  assert.equal(appliances.getActiveSessionForAppliance(fan.id).origin_start_utc, t0.toISOString());

  // Turn TV ON mid-outage at t2 -> 100W * 1h = 100 Wh so far
  const t2 = new Date('2026-12-04T11:00:00Z');
  appliances.turnApplianceOn(tv.id, 'ups', t2);
  outage.recordOutageLoadChange(t2);

  // Check status at t3 (2 hours later at 300W -> +600 Wh = 700 Wh total)
  const t3 = new Date('2026-12-04T13:00:00Z');
  const live = outage.getUpsLiveStatus(t3);
  assert.ok(Math.abs(live.whConsumed - 700) < 1e-6);
  assert.ok(Math.abs(live.remainingWh - 524) < 1e-6);
  assert.ok(Math.abs(live.runtimeHours - 524 / 300) < 1e-6);

  const closed = outage.endOutage(t3);
  assert.ok(Math.abs(closed.total_wh_consumed - 700) < 1e-6);
  assert.equal(outage.isUpsMode(), false);
  assert.equal(appliances.getActiveSessionForAppliance(fan.id).power_source, 'grid');
}

function testReportsAndArchiver() {
  storage.clearAllStoresForTest();
  storage.initializeStorage();

  const selfTest = archiver.runArchiverSelfTest();
  assert.equal(selfTest.passed, true, selfTest.details);

  const now = new Date(2026, 11, 5, 12, 0, 0, 0);
  const s1 = {
    id: 's_pump',
    appliance_id: 'water_pump_id',
    appliance_name_snapshot: 'Water Pump',
    category_snapshot: 'Water & Motors',
    wattage_snapshot: 750,
    start_utc: new Date(2026, 11, 2, 8, 0, 0, 0).toISOString(),
    end_utc: new Date(2026, 11, 2, 10, 0, 0, 0).toISOString(),
    power_source: 'grid'
  };
  storage.writeStore('appliance_sessions', [s1]);

  const weekly = reports.generateReport({ period: 'weekly', nowDate: now });
  assert.equal(weekly.dailySeries.length, 7);
  assert.ok(Math.abs(weekly.totalKwh - 1.5) < 1e-6);
}

function testNotifications() {
  storage.clearAllStoresForTest();
  storage.initializeStorage();
  storage.updateHouseholdProfile({
    daily_kwh_alert: 5,
    monthly_kwh_alert: 10,
    monthly_bill_alert: 100,
    long_run_hours_alert: 2
  });

  const now = new Date('2026-12-05T10:00:00Z');
  const created = notifications.evaluateAlertThresholds({
    nowDate: now,
    upsStatus: { mode: 'ups', activeOutage: { id: 'o1' }, batteryPct: 15, runtimeFormatted: '30m', isLowBattery: true, isDepleted: false, isOverloaded: true, currentLoadWatts: 1500, maxInverterWatts: 1000 },
    todayCalc: { totalKwh: 6 },
    monthCalc: { totalKwh: 12, estimatedCost: 420, currency: 'PKR' },
    runningAppliances: []
  });
  assert.ok(created.length >= 4);

  // Deduplication check
  const createdAgain = notifications.evaluateAlertThresholds({
    nowDate: now,
    upsStatus: { mode: 'ups', activeOutage: { id: 'o1' }, batteryPct: 15, runtimeFormatted: '30m', isLowBattery: true, isDepleted: false, isOverloaded: true, currentLoadWatts: 1500, maxInverterWatts: 1000 },
    todayCalc: { totalKwh: 6 },
    monthCalc: { totalKwh: 12, estimatedCost: 420, currency: 'PKR' },
    runningAppliances: []
  });
  assert.equal(createdAgain.length, 0, 'Duplicate alerts must be suppressed');
}

function testPwaAssetsOnDisk() {
  const root = path.resolve(import.meta.dirname, '..');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  for (const icon of manifest.icons) {
    assert.ok(fs.existsSync(path.join(root, icon.src)), `Missing manifest icon: ${icon.src}`);
  }
  const swText = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
  const matches = [...swText.matchAll(/'(\.\/[^']+)'/g)].map((m) => m[1]);
  for (const rel of matches) {
    if (rel === './') continue;
    assert.ok(fs.existsSync(path.join(root, rel)), `Missing sw.js asset: ${rel}`);
  }
}

testStorageAndBackup();
testAppliancesAndSnapshots();
testMidnightSplitAndCalculator();
testOutageAndUpsRuntime();
testReportsAndArchiver();
testNotifications();
testPwaAssetsOnDisk();

console.log('All BattiMeter verification tests PASSED!');
