/**
 * js/appliances.js
 * Appliance management (predefined & custom CRUD) and UTC-timestamped ON/OFF session engine.
 * Preserves wattage snapshots, prevents duplicate active sessions, and retains historical integrity.
 */

import {
  APPLIANCE_CATEGORIES,
  PREDEFINED_APPLIANCES,
  generateId,
  readStore,
  writeStore
} from './storage.js';

export function validateApplianceInput({ name, category, wattage, icon }) {
  const cleanName = String(name || '').trim();
  if (!cleanName || cleanName.length > 60) {
    throw new Error('Appliance name must be between 1 and 60 characters.');
  }
  const cleanCategory = APPLIANCE_CATEGORIES.includes(category) ? category : 'Other';
  const numWatts = Number(wattage);
  if (!Number.isFinite(numWatts) || numWatts <= 0 || numWatts > 50000) {
    throw new Error('Rated wattage must be a valid number between 1 and 50,000 W.');
  }
  const cleanIcon = String(icon || '🔌').trim() || '🔌';
  return {
    name: cleanName,
    category: cleanCategory,
    wattage: Math.round(numWatts * 100) / 100,
    icon: cleanIcon
  };
}

export function getAppliances({ includeInactive = true } = {}) {
  const list = readStore('appliances');
  return includeInactive ? list : list.filter((a) => a.is_active);
}

export function getApplianceById(id) {
  return readStore('appliances').find((a) => a.id === id) || null;
}

export function createAppliance({ name, category, wattage, icon, is_predefined = false, catalog_key = null }) {
  const valid = validateApplianceInput({ name, category, wattage, icon });
  const now = new Date().toISOString();
  const list = readStore('appliances');
  const item = {
    id: generateId('app'),
    catalog_key,
    name: valid.name,
    category: valid.category,
    wattage: valid.wattage,
    icon: valid.icon,
    is_predefined: Boolean(is_predefined),
    is_active: true,
    created_utc: now,
    updated_utc: now
  };
  list.push(item);
  writeStore('appliances', list);
  return item;
}

export function addPredefinedAppliance(catalogKey, overrides = {}) {
  const preset = PREDEFINED_APPLIANCES.find((p) => p.key === catalogKey);
  if (!preset) {
    throw new Error(`Unknown predefined appliance key: ${catalogKey}`);
  }
  return createAppliance({
    name: overrides.name || preset.name,
    category: preset.category,
    wattage: overrides.wattage ?? preset.wattage,
    icon: preset.icon,
    is_predefined: true,
    catalog_key: preset.key
  });
}

export function updateAppliance(id, patch, nowDate = new Date()) {
  const list = readStore('appliances');
  const idx = list.findIndex((a) => a.id === id);
  if (idx === -1) {
    throw new Error('Appliance not found.');
  }
  const existing = list[idx];
  const valid = validateApplianceInput({
    name: patch.name ?? existing.name,
    category: patch.category ?? existing.category,
    wattage: patch.wattage ?? existing.wattage,
    icon: patch.icon ?? existing.icon
  });

  const wattageChanged = valid.wattage !== existing.wattage;
  const updated = {
    ...existing,
    name: valid.name,
    category: valid.category,
    wattage: valid.wattage,
    icon: valid.icon,
    updated_utc: nowDate.toISOString()
  };
  list[idx] = updated;
  writeStore('appliances', list);

  // If currently ON and wattage changed, split active session so earlier time keeps old wattage snapshot
  if (wattageChanged) {
    const sessions = readStore('appliance_sessions');
    const activeIdx = sessions.findIndex((s) => s.appliance_id === id && s.end_utc === null);
    if (activeIdx !== -1) {
      const active = sessions[activeIdx];
      const nowIso = nowDate.toISOString();
      sessions[activeIdx] = { ...active, end_utc: nowIso };
      sessions.push({
        id: generateId('sess'),
        appliance_id: updated.id,
        appliance_name_snapshot: updated.name,
        category_snapshot: updated.category,
        wattage_snapshot: updated.wattage,
        start_utc: nowIso,
        origin_start_utc: active.origin_start_utc || active.start_utc,
        end_utc: null,
        power_source: active.power_source
      });
      writeStore('appliance_sessions', sessions);
    }
  }

  return updated;
}

export function setApplianceActive(id, isActive, nowDate = new Date()) {
  const list = readStore('appliances');
  const idx = list.findIndex((a) => a.id === id);
  if (idx === -1) {
    throw new Error('Appliance not found.');
  }
  if (!isActive) {
    // Turn off any active session cleanly before deactivating
    const active = getActiveSessionForAppliance(id);
    if (active) {
      turnApplianceOff(id, nowDate);
    }
  }
  list[idx] = {
    ...list[idx],
    is_active: Boolean(isActive),
    updated_utc: nowDate.toISOString()
  };
  writeStore('appliances', list);
  return list[idx];
}

export function removeAppliance(id, nowDate = new Date()) {
  const list = readStore('appliances');
  const exists = list.some((a) => a.id === id);
  if (!exists) {
    throw new Error('Appliance not found.');
  }
  const active = getActiveSessionForAppliance(id);
  if (active) {
    turnApplianceOff(id, nowDate);
  }
  // Remove appliance record while keeping all historical sessions intact (they hold snapshots)
  const filtered = list.filter((a) => a.id !== id);
  writeStore('appliances', filtered);
  return true;
}

export function getActiveSessions() {
  return readStore('appliance_sessions').filter((s) => s.end_utc === null);
}

export function getActiveSessionForAppliance(applianceId) {
  return readStore('appliance_sessions').find(
    (s) => s.appliance_id === applianceId && s.end_utc === null
  ) || null;
}

export function turnApplianceOn(applianceId, powerSource = 'grid', nowDate = new Date()) {
  const appliance = getApplianceById(applianceId);
  if (!appliance) {
    throw new Error('Appliance not found.');
  }
  if (!appliance.is_active) {
    throw new Error('Cannot turn on a deactivated appliance. Reactivate it first.');
  }

  // Prevent duplicate active sessions for the same appliance
  const existingActive = getActiveSessionForAppliance(applianceId);
  if (existingActive) {
    return { session: existingActive, duplicatePrevented: true };
  }

  const nowIso = nowDate.toISOString();
  const source = powerSource === 'ups' ? 'ups' : 'grid';
  const session = {
    id: generateId('sess'),
    appliance_id: appliance.id,
    appliance_name_snapshot: appliance.name,
    category_snapshot: appliance.category,
    wattage_snapshot: appliance.wattage,
    start_utc: nowIso,
    origin_start_utc: nowIso,
    end_utc: null,
    power_source: source
  };

  const sessions = readStore('appliance_sessions');
  sessions.push(session);
  writeStore('appliance_sessions', sessions);

  return { session, duplicatePrevented: false };
}

export function turnApplianceOff(applianceId, nowDate = new Date()) {
  const sessions = readStore('appliance_sessions');
  const idx = sessions.findIndex(
    (s) => s.appliance_id === applianceId && s.end_utc === null
  );
  if (idx === -1) {
    return null;
  }
  const active = sessions[idx];
  const startMs = Date.parse(active.start_utc);
  const endMs = Math.max(startMs, nowDate.getTime());
  const endIso = new Date(endMs).toISOString();
  const durationHours = (endMs - startMs) / 3600000;
  const kwh = (active.wattage_snapshot * durationHours) / 1000;

  const closed = {
    ...active,
    end_utc: endIso
  };
  sessions[idx] = closed;
  writeStore('appliance_sessions', sessions);

  return {
    session: closed,
    durationHours,
    kwh
  };
}

export function toggleAppliance(applianceId, powerSource = 'grid', nowDate = new Date()) {
  const active = getActiveSessionForAppliance(applianceId);
  if (active) {
    const result = turnApplianceOff(applianceId, nowDate);
    return { action: 'off', ...result };
  }
  const result = turnApplianceOn(applianceId, powerSource, nowDate);
  return { action: 'on', ...result };
}

/**
 * Splits all currently active sessions at `nowDate` when household power switches
 * between 'grid' and 'ups', keeping continuous origin_start_utc intact.
 */
export function splitActiveSessionsOnPowerSourceChange(newPowerSource, nowDate = new Date()) {
  const targetSource = newPowerSource === 'ups' ? 'ups' : 'grid';
  const sessions = readStore('appliance_sessions');
  const nowMs = nowDate.getTime();
  let changed = false;
  const nextSessions = [];

  for (const s of sessions) {
    if (s.end_utc === null && s.power_source !== targetSource) {
      const startMs = Date.parse(s.start_utc);
      const splitIso = new Date(Math.max(startMs, nowMs)).toISOString();
      nextSessions.push({
        ...s,
        end_utc: splitIso
      });
      nextSessions.push({
        id: generateId('sess'),
        appliance_id: s.appliance_id,
        appliance_name_snapshot: s.appliance_name_snapshot,
        category_snapshot: s.category_snapshot,
        wattage_snapshot: s.wattage_snapshot,
        start_utc: splitIso,
        origin_start_utc: s.origin_start_utc || s.start_utc,
        end_utc: null,
        power_source: targetSource
      });
      changed = true;
    } else {
      nextSessions.push(s);
    }
  }

  if (changed) {
    writeStore('appliance_sessions', nextSessions);
  }
  return changed;
}

export function getRunningAppliances() {
  const appliances = getAppliances({ includeInactive: true });
  const appMap = new Map(appliances.map((a) => [a.id, a]));
  return getActiveSessions().map((session) => ({
    session,
    appliance: appMap.get(session.appliance_id) || {
      id: session.appliance_id,
      name: session.appliance_name_snapshot,
      category: session.category_snapshot,
      wattage: session.wattage_snapshot,
      icon: '🔌',
      is_active: true
    }
  }));
}

export function getCurrentTotalLoadWatts() {
  return getActiveSessions().reduce((sum, s) => sum + Number(s.wattage_snapshot || 0), 0);
}

export function getSessionElapsedSeconds(session, nowDate = new Date()) {
  if (!session) return 0;
  const originIso = session.origin_start_utc || session.start_utc;
  const startMs = Date.parse(originIso);
  const endMs = session.end_utc ? Date.parse(session.end_utc) : nowDate.getTime();
  return Math.max(0, Math.floor((endMs - startMs) / 1000));
}

export function formatDurationHMS(totalSeconds) {
  const sec = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
