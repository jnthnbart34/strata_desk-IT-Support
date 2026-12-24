/**
 * Safe client-side persistence layer with graceful fallback if localStorage is unavailable.
 */

import { SEED_TICKETS } from './data.js';

const STORAGE_KEY = 'stratadesk_state_v1';

const memoryStore = new Map();

function readRaw() {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage.getItem(STORAGE_KEY);
    }
  } catch {
    // Storage access blocked (private browsing / sandbox)
  }
  return memoryStore.get(STORAGE_KEY) || null;
}

function writeRaw(value) {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(STORAGE_KEY, value);
      return true;
    }
  } catch {
    // Fall back to memory store
  }
  memoryStore.set(STORAGE_KEY, value);
  return false;
}

export function createDefaultState() {
  return {
    version: 1,
    tickets: SEED_TICKETS.map((t) => ({ ...t })),
    learningStats: {},
    nextTicketNum: 1047,
    preferences: {
      defaultOs: 'windows',
      technician: '',
    },
  };
}

export function loadState() {
  const raw = readRaw();
  if (!raw) return createDefaultState();
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.tickets)) {
      return createDefaultState();
    }
    return {
      ...createDefaultState(),
      ...parsed,
      preferences: {
        ...createDefaultState().preferences,
        ...(parsed.preferences || {}),
      },
      learningStats: parsed.learningStats || {},
    };
  } catch {
    return createDefaultState();
  }
}

export function saveState(state) {
  writeRaw(JSON.stringify(state));
}

export function resetState() {
  const fresh = createDefaultState();
  saveState(fresh);
  return fresh;
}

export function exportStateJson(state) {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      app: 'StrataDesk',
      ...state,
    },
    null,
    2,
  );
}

export function importStateJson(jsonString) {
  const parsed = JSON.parse(jsonString);
  if (!parsed || !Array.isArray(parsed.tickets)) {
    throw new Error('Invalid StrataDesk backup file: missing tickets array.');
  }
  const merged = {
    version: 1,
    tickets: parsed.tickets,
    learningStats: parsed.learningStats || {},
    nextTicketNum: Number(parsed.nextTicketNum) || 1050,
    preferences: {
      ...createDefaultState().preferences,
      ...(parsed.preferences || {}),
    },
  };
  saveState(merged);
  return merged;
}
