// ─────────────────────────────────────────────
//  WorkTrack · sw.js  (Service Worker)
// ─────────────────────────────────────────────

const CACHE_NAME    = 'worktrack-v1';
const ASSETS        = ['/', '/index.html', '/app.js', '/manifest.json'];
const RECORDS_KEY   = 'worktrack_records_v1';
const RADIUS_M      = 300;
const CHECK_HOUR_MS = 60 * 60 * 1000;
const FREE_DAY_HOUR = 14;
const WINDOW_START  = { h: 10, m: 30 };
const WINDOW_END    = { h: 2,  m: 0  };

let config = { workplace: null, monitoring: true };
let checkInterval = null;

// ─── Install & Cache ──────────────────────────
self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE_NAME).then(c => c.addAll(ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
    )
  );
  self.clients.claim();
});

// ─── Fetch (offline support) ──────────────────
self.addEventListener('fetch', e => {
  e.respondWith(
    caches.match(e.request).then(cached => cached || fetch(e.request))
  );
});

// ─── Mensajes desde la app ────────────────────
self.addEventListener('message', e => {
  if (e.data?.type === 'CONFIG') {
    config = { workplace: e.data.workplace, monitoring: e.data.monitoring };
    if (config.monitoring && config.workplace) {
      startChecking();
    } else {
      stopChecking();
    }
  }
});

// ─── Background Sync ──────────────────────────
self.addEventListener('sync', e => {
  if (e.tag === 'worktrack-check') {
    e.waitUntil(doBackgroundCheck());
  }
});

// ─── Periodic Background Sync ─────────────────
self.addEventListener('periodicsync', e => {
  if (e.tag === 'worktrack-hourly') {
    e.waitUntil(doBackgroundCheck());
  }
});

// ─── Notificaciones push ──────────────────────
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(clients.openWindow('/'));
});

// ─── Timer interno del SW ─────────────────────
function startChecking() {
  stopChecking();
  doBackgroundCheck();
  checkInterval = setInterval(doBackgroundCheck, CHECK_HOUR_MS);
}

function stopChecking() {
  if (checkInterval) { clearInterval(checkInterval); checkInterval = null; }
}

// ─── Utilidades ───────────────────────────────
function todayStr() {
  return new Date().toISOString().slice(0, 10);
}

function timeStr(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  return d.toTimeString().slice(0, 5);
}

function inCheckWindow() {
  const now = new Date();
  const totalMin = now.getHours() * 60 + now.getMinutes();
  const startMin = WINDOW_START.h * 60 + WINDOW_START.m;
  const endMin   = WINDOW_END.h  * 60 + WINDOW_END.m;
  return totalMin >= startMin || totalMin < endMin;
}

function haversine(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const φ1 = lat1 * Math.PI / 180;
  const φ2 = lat2 * Math.PI / 180;
  const Δφ = (lat2 - lat1) * Math.PI / 180;
  const Δλ = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(Δφ/2)**2 + Math.cos(φ1)*Math.cos(φ2)*Math.sin(Δλ/2)**2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
}

function getRecords() {
  // En el SW no hay localStorage, usamos IndexedDB o enviamos a los clientes
  // Usamos el canal de mensajes para sincronizar con el cliente principal
  return [];
}

// ─── Check principal ──────────────────────────
async function doBackgroundCheck() {
  if (!config.workplace || !config.monitoring) return;
  if (!inCheckWindow()) return;

  // Obtener ubicación
  let position;
  try {
    // En SW moderno se puede intentar, pero depende del navegador/dispositivo
    // La mayoría de las veces el SW despertará la app que hará el check
    // Notificamos a todos los clientes abiertos para que hagan el check
    const clientList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });

    if (clientList.length > 0) {
      // Hay clientes abiertos: pedirles que hagan el check
      clientList.forEach(client => {
        client.postMessage({ type: 'DO_CHECK' });
      });
    } else {
      // No hay clientes: mostrar notificación recordatorio
      await showCheckNotification();
    }
  } catch(e) {
    console.warn('[SW] Check error:', e);
  }
}

async function showCheckNotification() {
  const permission = await self.registration.pushManager?.getSubscription().catch(() => null);

  try {
    await self.registration.showNotification('WorkTrack · Verificación pendiente', {
      body: 'Abrí la app para registrar tu ubicación',
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      tag: 'worktrack-check',
      renotify: true,
      data: { url: '/' }
    });
  } catch(e) {
    console.warn('[SW] No se pudo mostrar notificación:', e);
  }
}

// ─── Registro de Periodic Sync (llamado desde app) ──
self.addEventListener('message', async e => {
  if (e.data?.type === 'REGISTER_PERIODIC_SYNC') {
    try {
      const reg = self.registration;
      if ('periodicSync' in reg) {
        await reg.periodicSync.register('worktrack-hourly', {
          minInterval: CHECK_HOUR_MS
        });
        console.log('[SW] Periodic Sync registrado');
      }
    } catch(err) {
      console.warn('[SW] Periodic Sync no disponible:', err);
    }
  }
});
