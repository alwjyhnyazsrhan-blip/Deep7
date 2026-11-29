/**
 * Firestore Caching, Telemetry & Quota Management Utility
 * - Eliminates redundant Firestore Reads & Writes using memory + localStorage TTL cache
 * - Tracks session Reads/Writes so savings can be verified directly in Settings
 * - Automatically detects Quota Exceeded errors and switches smoothly to local fallback
 * - Supports instant Mock/Local Preview Mode (?mock=1 or ?local=1 or toggle in UI)
 */

export interface CacheEntry<T> {
  data: T;
  timestamp: number;
}

export interface FirestoreTelemetryStats {
  reads: number;
  writes: number;
  cacheHits: number;
  savedReads: number;
  activeListeners: number;
}

const memoryCache = new Map<string, CacheEntry<any>>();

const LOCAL_MOCK_MODE_KEY = 'pirate_local_mock_mode';
const QUOTA_EXCEEDED_KEY = 'pirate_quota_exceeded_timestamp';

const stats: FirestoreTelemetryStats = {
  reads: 0,
  writes: 0,
  cacheHits: 0,
  savedReads: 0,
  activeListeners: 0,
};

type QuotaListener = (exceeded: boolean, message: string) => void;
const quotaListeners = new Set<QuotaListener>();

type StatsListener = (stats: FirestoreTelemetryStats) => void;
const statsListeners = new Set<StatsListener>();

function notifyStatsListeners() {
  const snapshot = { ...stats };
  statsListeners.forEach((fn) => {
    try {
      fn(snapshot);
    } catch {}
  });
}

export function trackFirestoreRead(count: number = 1): void {
  if (count <= 0) return;
  stats.reads += count;
  notifyStatsListeners();
}

export function trackFirestoreWrite(count: number = 1): void {
  if (count <= 0) return;
  stats.writes += count;
  notifyStatsListeners();
}

export function trackCacheHit(savedCount: number = 1): void {
  stats.cacheHits += 1;
  stats.savedReads += Math.max(1, savedCount);
  notifyStatsListeners();
}

export function setActiveListenersDelta(delta: number): void {
  stats.activeListeners = Math.max(0, stats.activeListeners + delta);
  notifyStatsListeners();
}

export function getFirestoreStats(): FirestoreTelemetryStats {
  return { ...stats };
}

export function onFirestoreStatsChange(listener: StatsListener): () => void {
  statsListeners.add(listener);
  listener({ ...stats });
  return () => {
    statsListeners.delete(listener);
  };
}

/**
 * Checks URL params (?mock=1 or ?local=1) or localStorage for Local / Mock Mode.
 */
export function isLocalMockMode(): boolean {
  try {
    if (typeof window !== 'undefined' && window.location?.search) {
      const params = new URLSearchParams(window.location.search);
      if (params.get('mock') === '1' || params.get('local') === '1') {
        return true;
      }
      if (params.get('mock') === '0' || params.get('local') === '0') {
        return false;
      }
    }
    return localStorage.getItem(LOCAL_MOCK_MODE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function setLocalMockMode(enabled: boolean): void {
  try {
    if (enabled) {
      localStorage.setItem(LOCAL_MOCK_MODE_KEY, 'true');
    } else {
      localStorage.removeItem(LOCAL_MOCK_MODE_KEY);
    }
  } catch {}
}

export function isQuotaError(error: any): boolean {
  if (!error) return false;
  const msg = (error?.message || String(error)).toLowerCase();
  const code = (error?.code || '').toLowerCase();
  return (
    code === 'resource-exhausted' ||
    msg.includes('quota exceeded') ||
    msg.includes('resource-exhausted') ||
    msg.includes('free daily read units per project') ||
    msg.includes('تجاوزت حدود الاستخدام اليومي')
  );
}

export function isQuotaExceeded(): boolean {
  try {
    const raw = localStorage.getItem(QUOTA_EXCEEDED_KEY);
    if (!raw) return false;
    const ts = parseInt(raw, 10);
    if (isNaN(ts)) return false;
    return Date.now() - ts < 30 * 60 * 1000;
  } catch {
    return false;
  }
}

export const DEFAULT_QUOTA_EXCEEDED_MSG =
  '⚠️ تم استهلاك حصة القراءة اليومية في Firebase مؤقتاً (Quota exceeded). اللعبة تعمل الآن بسلاسة من الذاكرة المؤقتة المحلية دون تعليق، وستتجدد الحصة تلقائياً غداً.';

export function setQuotaExceeded(exceeded: boolean, customMessage?: string): void {
  try {
    if (exceeded) {
      localStorage.setItem(QUOTA_EXCEEDED_KEY, String(Date.now()));
    } else {
      localStorage.removeItem(QUOTA_EXCEEDED_KEY);
    }
  } catch {}

  const msg = customMessage || DEFAULT_QUOTA_EXCEEDED_MSG;
  quotaListeners.forEach((listener) => {
    try {
      listener(exceeded, msg);
    } catch {}
  });
}

export function onQuotaStatusChange(listener: QuotaListener): () => void {
  quotaListeners.add(listener);
  return () => {
    quotaListeners.delete(listener);
  };
}

/**
 * Retrieves cached value from memory or localStorage if within TTL.
 */
export function getCachedData<T>(key: string, ttlMs: number): T | null {
  const now = Date.now();

  const memEntry = memoryCache.get(key);
  if (memEntry && now - memEntry.timestamp < ttlMs) {
    return memEntry.data as T;
  }

  try {
    const raw = localStorage.getItem(`cache_${key}`);
    if (raw) {
      const entry: CacheEntry<T> = JSON.parse(raw);
      if (entry && typeof entry.timestamp === 'number' && now - entry.timestamp < ttlMs) {
        memoryCache.set(key, entry);
        return entry.data;
      }
    }
  } catch {}

  return null;
}

/**
 * Retrieves cached value regardless of TTL (used for emergency fallback when quota is exceeded).
 */
export function getStaleCachedData<T>(key: string): T | null {
  const memEntry = memoryCache.get(key);
  if (memEntry) return memEntry.data as T;

  try {
    const raw = localStorage.getItem(`cache_${key}`);
    if (raw) {
      const entry: CacheEntry<T> = JSON.parse(raw);
      if (entry && entry.data !== undefined) {
        memoryCache.set(key, entry);
        return entry.data;
      }
    }
  } catch {}

  return null;
}

export function setCachedData<T>(key: string, data: T): void {
  const entry: CacheEntry<T> = {
    data,
    timestamp: Date.now(),
  };
  memoryCache.set(key, entry);
  try {
    localStorage.setItem(`cache_${key}`, JSON.stringify(entry));
  } catch {}
}

export function invalidateCache(key: string): void {
  memoryCache.delete(key);
  try {
    localStorage.removeItem(`cache_${key}`);
  } catch {}
}

/**
 * Mock data used when Local/Mock Preview Mode is enabled (0 Firestore reads/writes).
 */
export const MOCK_LOCAL_TRIBES = [
  {
    id: 'mock_tribe_1',
    name: 'ملوك الأعماق',
    description: 'تحالف قراصنة المحيط التجريبي (الوضع المحلي)',
    emblem: '👑',
    leaderId: 'mock_captain_1',
    leaderName: 'القبطان سرحان',
    level: 10,
    power: 150000,
    donations: 50000,
    membersCount: 12,
    members: ['mock_captain_1', 'mock_captain_2', 'local_guest_captain'],
    createdAt: new Date(Date.now() - 86400000 * 7).toISOString(),
  },
  {
    id: 'mock_tribe_2',
    name: 'صقور البحار',
    description: 'أسطول الصيد والتحدي المحلي',
    emblem: '🦅',
    leaderId: 'mock_captain_3',
    leaderName: 'ربان العواصف',
    level: 6,
    power: 78000,
    donations: 22000,
    membersCount: 8,
    members: ['mock_captain_3'],
    createdAt: new Date(Date.now() - 86400000 * 4).toISOString(),
  },
];

export const MOCK_LOCAL_PLAYERS = [
  {
    id: 'mock_captain_1',
    userId: 'mock_captain_1',
    username: 'القبطان سرحان',
    email: 'mock1@local.dev',
    avatar: '🦁',
    gold: 850000,
    gems: 420,
    redGems: 25,
    exp: 185000,
    shipTowerLevel: 25,
    fishStorageLevel: 24,
    portDestroyed: false,
    tribeId: 'mock_tribe_1',
    tribeName: 'ملوك الأعماق',
    pirateClass: 'أمير البحار',
    server: 'معاينة محلية',
    ships: [
      { id: 's1', name: 'سفينة الشبح الملكية', level: 22, status: 'docked', left: '27%', top: '41%', scaleX: 1, moving: false, exists: true, heart: 45000, maxHeart: 45000, cargo: 45000, power: 180, energySyncedToCargo: true },
      { id: 's2', name: 'البارجة الذهبية', level: 20, status: 'docked', left: '26%', top: '55%', scaleX: 1, moving: false, exists: true, heart: 38000, maxHeart: 38000, cargo: 38000, power: 150, energySyncedToCargo: true },
    ],
    updatedAt: new Date().toISOString(),
  },
  {
    id: 'mock_captain_2',
    userId: 'mock_captain_2',
    username: 'صياد الهامور',
    email: 'mock2@local.dev',
    avatar: '🦈',
    gold: 420000,
    gems: 160,
    redGems: 10,
    exp: 94000,
    shipTowerLevel: 16,
    fishStorageLevel: 15,
    portDestroyed: false,
    tribeId: 'mock_tribe_1',
    tribeName: 'ملوك الأعماق',
    pirateClass: 'صياد محترف',
    server: 'معاينة محلية',
    ships: [
      { id: 's1', name: 'سفينة الصاعقة', level: 15, status: 'docked', left: '27%', top: '41%', scaleX: 1, moving: false, exists: true, heart: 24000, maxHeart: 24000, cargo: 24000, power: 95, energySyncedToCargo: true },
    ],
    updatedAt: new Date().toISOString(),
  },
  {
    id: 'mock_captain_3',
    userId: 'mock_captain_3',
    username: 'ربان العواصف',
    email: 'mock3@local.dev',
    avatar: '🏴‍☠️',
    gold: 215000,
    gems: 85,
    redGems: 4,
    exp: 46000,
    shipTowerLevel: 11,
    fishStorageLevel: 10,
    portDestroyed: false,
    tribeId: 'mock_tribe_2',
    tribeName: 'صقور البحار',
    pirateClass: 'قرصان متمرس',
    server: 'معاينة محلية',
    ships: [
      { id: 's1', name: 'سفينة النصر', level: 10, status: 'docked', left: '27%', top: '41%', scaleX: 1, moving: false, exists: true, heart: 14000, maxHeart: 14000, cargo: 14000, power: 55, energySyncedToCargo: true },
    ],
    updatedAt: new Date().toISOString(),
  },
];
