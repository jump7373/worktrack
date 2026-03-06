// ─────────────────────────────────────────────
//  WorkTrack · app.js  v2
// ─────────────────────────────────────────────

const STORAGE_KEY   = 'worktrack_v1';
const RECORDS_KEY   = 'worktrack_records_v1';
const RADIUS_M      = 300;
const CHECK_HOUR_MS = 60 * 60 * 1000;
const FREE_DAY_HOUR = 14;
const WINDOW_START  = { h: 10, m: 30 };
const WINDOW_END    = { h: 2,  m: 0  };

let state = {
  setup: false, workplace: null, monitoring: true,
  lastCheck: null, takeoutImported: false, takeoutFromDate: null,
};
let records = [];
let currentRecord = null;
let checkTimer = null;

// ─── Persistencia ────────────────────────────
function saveState()   { localStorage.setItem(STORAGE_KEY,   JSON.stringify(state));   }
function saveRecords() { localStorage.setItem(RECORDS_KEY,   JSON.stringify(records)); }

function loadData() {
  try {
    const s = localStorage.getItem(STORAGE_KEY);
    if (s) state = { ...state, ...JSON.parse(s) };
    const r = localStorage.getItem(RECORDS_KEY);
    if (r) records = JSON.parse(r);
    currentRecord = records.find(r => r.date === todayStr() && r.entry && !r.exit) || null;
  } catch(e) { console.error('loadData', e); }
}

// ─── Utilidades fecha ─────────────────────────
function todayStr() { return new Date().toISOString().slice(0, 10); }
function timeStr(ts) { return ts ? new Date(ts).toTimeString().slice(0, 5) : '—'; }
function durationStr(a, b) {
  if (!a || !b) return null;
  const d = b - a;
  return `${Math.floor(d/3600000)}h ${Math.floor((d%3600000)/60000)}m`;
}
function parseTimeInput(dateStr, tStr) {
  if (!dateStr || !tStr) return null;
  return new Date(`${dateStr}T${tStr}:00`).getTime();
}

// ─── Ventana horaria ──────────────────────────
function inCheckWindow() {
  const total = new Date().getHours()*60 + new Date().getMinutes();
  const start = WINDOW_START.h*60 + WINDOW_START.m;
  const end   = WINDOW_END.h*60   + WINDOW_END.m;
  return total >= start || total < end;
}

// ─── Haversine ────────────────────────────────
function haversine(lat1,lng1,lat2,lng2) {
  const R=6371000, φ1=lat1*Math.PI/180, φ2=lat2*Math.PI/180;
  const Δφ=(lat2-lat1)*Math.PI/180, Δλ=(lng2-lng1)*Math.PI/180;
  const a=Math.sin(Δφ/2)**2+Math.cos(φ1)*Math.cos(φ2)*Math.sin(Δλ/2)**2;
  return R*2*Math.atan2(Math.sqrt(a),Math.sqrt(1-a));
}

// ─── Geolocation ──────────────────────────────
function getPosition() {
  return new Promise((res,rej) => {
    if (!navigator.geolocation) { rej(new Error('no geolocation')); return; }
    navigator.geolocation.getCurrentPosition(
      p => res({lat:p.coords.latitude, lng:p.coords.longitude}),
      e => rej(e), {enableHighAccuracy:true, timeout:15000, maximumAge:30000}
    );
  });
}

// ─── Buscar dirección ─────────────────────────
async function searchAddress(inputId='addressInput', resultsId='searchResults', btnId='searchBtn') {
  const q = document.getElementById(inputId).value.trim();
  if (!q) return;
  const btn = document.getElementById(btnId);
  btn.innerHTML = '<span class="scanning-ring"></span>'; btn.disabled = true;
  try {
    const res  = await fetch(`https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&format=json&limit=5`,
                             {headers:{'Accept-Language':'es','User-Agent':'WorkTrackApp/2.0'}});
    const data = await res.json();
    const cont = document.getElementById(resultsId);
    cont.style.display = 'block'; cont.innerHTML = '';
    if (!data.length) { cont.innerHTML = '<div style="color:var(--text-muted);font-size:13px;text-align:center;padding:16px;">Sin resultados</div>'; return; }
    data.forEach(p => {
      const el = document.createElement('div'); el.className = 'place-item';
      const name = p.name || p.display_name.split(',')[0];
      el.innerHTML = `<div class="place-name">${name}</div><div class="place-addr">${p.display_name}</div>`;
      el.onclick = () => selectPlace({name, address:p.display_name, lat:parseFloat(p.lat), lng:parseFloat(p.lon)},
                                      inputId === 'editAddressInput' ? 'edit' : 'setup');
      cont.appendChild(el);
    });
  } catch(e) { showToast('❌ Error de red'); }
  finally { btn.innerHTML = '<span>🔍</span>'; btn.disabled = false; }
}

let pendingPlace = null, pendingEditPlace = null;

function selectPlace(place, mode='setup') {
  if (mode === 'edit') {
    pendingEditPlace = place;
    document.getElementById('editSelectedName').textContent = place.name;
    document.getElementById('editSelectedAddr').textContent = place.address.slice(0,80);
    document.getElementById('editSelectedCard').style.display = 'block';
    document.getElementById('editSearchResults').style.display = 'none';
  } else {
    pendingPlace = place;
    document.getElementById('selectedPlaceName').textContent = place.name;
    document.getElementById('selectedPlaceAddr').textContent = place.address;
    document.getElementById('selectedPlaceCard').style.display = 'block';
    document.getElementById('searchResults').style.display = 'none';
  }
}

async function confirmSetup() {
  if (!pendingPlace) return;
  try { showToast('📍 Solicitando ubicación...'); await getPosition(); }
  catch(e) { showToast('❌ Se necesita permiso de ubicación'); return; }
  state.setup = true; state.workplace = pendingPlace; saveState();
  updateHomeUI();
  navigate('home', document.querySelector('[data-screen="home"]'));
  document.getElementById('bottomNav').style.display = 'flex';
  document.getElementById('screen-setup').classList.remove('active');
  startMonitoring();
  showToast('✅ Trabajo configurado');
}

// ─── EDITAR LUGAR DE TRABAJO ──────────────────
function openEditWorkplace() {
  document.getElementById('editAddressInput').value = state.workplace?.address || '';
  document.getElementById('editSearchResults').style.display = 'none';
  document.getElementById('editSelectedCard').style.display = 'none';
  pendingEditPlace = null;
  showModal('modalEditWorkplace');
}

function confirmEditWorkplace() {
  if (!pendingEditPlace) { showToast('⚠️ Seleccioná un lugar'); return; }
  state.workplace = pendingEditPlace; saveState();
  updateHomeUI(); updateSettingsUI(); sendConfigToSW();
  closeModal('modalEditWorkplace');
  showToast('✅ Lugar de trabajo actualizado');
}

// ─── REGISTRO MANUAL ──────────────────────────
function openManualRecord(date=null) {
  const d = date || todayStr();
  document.getElementById('manualDate').value  = d;
  document.getElementById('manualEntry').value = '';
  document.getElementById('manualExit').value  = '';
  document.getElementById('manualFreeDay').checked = false;
  document.getElementById('manualTimesRow').style.display = 'flex';
  const ex = records.find(r => r.date === d);
  if (ex) {
    if (ex.freeDay) { document.getElementById('manualFreeDay').checked = true; }
    else {
      if (ex.entry) document.getElementById('manualEntry').value = timeStr(ex.entry);
      if (ex.exit)  document.getElementById('manualExit').value  = timeStr(ex.exit);
    }
  }
  toggleManualFreeDay();
  showModal('modalManualRecord');
}

function toggleManualFreeDay() {
  document.getElementById('manualTimesRow').style.display =
    document.getElementById('manualFreeDay').checked ? 'none' : 'flex';
}

function saveManualRecord() {
  const date   = document.getElementById('manualDate').value;
  const isFree = document.getElementById('manualFreeDay').checked;
  const entryT = document.getElementById('manualEntry').value;
  const exitT  = document.getElementById('manualExit').value;
  if (!date) { showToast('⚠️ Ingresá una fecha'); return; }
  records = records.filter(r => r.date !== date);
  if (isFree) {
    records.push({date, entry:null, exit:null, freeDay:true, manual:true});
  } else {
    if (!entryT) { showToast('⚠️ Ingresá la hora de entrada'); return; }
    const entry = parseTimeInput(date, entryT);
    let exit = exitT ? parseTimeInput(date, exitT) : null;
    if (exit && exit < entry) exit += 86400000;
    if (exit && exit < entry) { showToast('⚠️ Horario inválido'); return; }
    records.push({date, entry, exit, freeDay:false, manual:true});
  }
  if (date === todayStr()) currentRecord = records.find(r => r.date === date && r.entry && !r.exit) || null;
  saveRecords(); updateHomeUI();
  if (document.getElementById('screen-records').classList.contains('active')) renderRecords();
  closeModal('modalManualRecord');
  showToast('✅ Registro guardado');
}

function deleteRecord(date) {
  if (!confirm(`¿Eliminar el registro del ${date}?`)) return;
  records = records.filter(r => r.date !== date);
  if (date === todayStr()) currentRecord = null;
  saveRecords(); updateHomeUI(); renderRecords();
  showToast('🗑 Registro eliminado');
}

// ─── GOOGLE TAKEOUT IMPORT ────────────────────
function openTakeoutImport() {
  const maxDate = todayStr();
  const minDate = new Date(Date.now() - 180 * 86400000).toISOString().slice(0, 10);
  const fi = document.getElementById('takeoutFromDate');
  fi.value = minDate; fi.min = minDate; fi.max = maxDate;
  // reset file input
  const fileEl = document.getElementById('takeoutFile');
  fileEl.value = '';
  document.getElementById('takeoutStatus').innerHTML = '';
  document.getElementById('dropIcon').textContent = '📂';
  document.getElementById('dropText').innerHTML = 'Tocá para seleccionar el archivo JSON<br><small style="color:var(--text-muted)">Records.json o archivos mensuales</small>';
  document.getElementById('takeoutStep1').style.display = 'block';
  document.getElementById('takeoutStep2').style.display = 'none';
  showModal('modalTakeout');
}

function goBackTakeout() {
  document.getElementById('takeoutStep2').style.display = 'none';
  document.getElementById('takeoutStep1').style.display = 'block';
  document.getElementById('takeoutStatus').innerHTML = '';
}

function takeoutNext() {
  const from = document.getElementById('takeoutFromDate').value;
  if (!from) { showToast('⚠️ Seleccioná fecha de inicio'); return; }
  state.takeoutFromDate = from; saveState();
  document.getElementById('takeoutStep1').style.display = 'none';
  document.getElementById('takeoutStep2').style.display = 'block';
  document.getElementById('takeoutStatus').innerHTML = '';
}

function handleTakeoutFile(e) {
  const file = e.target.files[0];
  if (!file) return;
  document.getElementById('dropIcon').textContent = '⏳';
  document.getElementById('dropText').innerHTML = `<strong>${file.name}</strong><br><small style="color:var(--text-muted)">Leyendo archivo…</small>`;
  document.getElementById('takeoutStatus').innerHTML =
    '<div class="takeout-info"><span class="scanning-ring"></span> Procesando archivo…</div>';

  const reader = new FileReader();
  reader.onload = ev => {
    try {
      const data = JSON.parse(ev.target.result);
      processTakeout(data, file.name);
    } catch(err) {
      document.getElementById('dropIcon').textContent = '❌';
      document.getElementById('takeoutStatus').innerHTML =
        `<div class="takeout-error">❌ <strong>Archivo JSON inválido</strong><br><br>
        El archivo no pudo ser leído. Asegurate de subir un archivo <strong>.json</strong> sin comprimir.<br>
        Si el archivo está dentro de un ZIP, descomprimilo primero.</div>`;
    }
  };
  reader.onerror = () => {
    document.getElementById('takeoutStatus').innerHTML =
      '<div class="takeout-error">❌ Error al leer el archivo. Intentá de nuevo.</div>';
  };
  reader.readAsText(file, 'UTF-8');
}

// Extrae visitas de CUALQUIER formato de Google Takeout
function extractVisits(data) {
  const visits = [];

  // ── Formato 2024+ (semanticSegments) ──
  if (Array.isArray(data.semanticSegments)) {
    data.semanticSegments.forEach(seg => {
      const visit = seg.visit;
      if (!visit) return;
      let lat, lng;
      const locStr = visit.topCandidate?.placeLocation?.latLng;
      if (locStr && typeof locStr === 'string') {
        // "37.4219983°, -122.084°"
        const parts = locStr.replace(/°/g, '').split(',').map(s => parseFloat(s.trim()));
        if (parts.length === 2 && !isNaN(parts[0])) { lat = parts[0]; lng = parts[1]; }
      }
      if (lat === undefined) return;
      const startTs = seg.startTime ? new Date(seg.startTime).getTime() : null;
      const endTs   = seg.endTime   ? new Date(seg.endTime).getTime()   : null;
      if (startTs) visits.push({ lat, lng, startTs, endTs: endTs || startTs + 3600000 });
    });
  }

  // ── Formato clásico (timelineObjects con placeVisit) ──
  if (Array.isArray(data.timelineObjects)) {
    data.timelineObjects.forEach(obj => {
      const pv = obj.placeVisit;
      if (!pv) return;
      const loc = pv.location;
      if (!loc) return;
      let lat, lng;
      if (loc.latitudeE7  !== undefined) { lat = loc.latitudeE7  / 1e7; lng = loc.longitudeE7  / 1e7; }
      else if (loc.latitude !== undefined) { lat = loc.latitude; lng = loc.longitude; }
      if (lat === undefined) return;
      const startTs = pv.duration?.startTimestamp ? new Date(pv.duration.startTimestamp).getTime() : null;
      const endTs   = pv.duration?.endTimestamp   ? new Date(pv.duration.endTimestamp).getTime()   : null;
      if (startTs) visits.push({ lat, lng, startTs, endTs: endTs || startTs + 3600000 });
    });
  }

  // ── Formato archivo mensual (array directo de objetos) ──
  if (Array.isArray(data)) {
    data.forEach(obj => {
      const pv = obj.placeVisit || obj.visit || obj;
      const loc = pv.location || pv.topCandidate?.placeLocation;
      if (!loc) return;
      let lat, lng;
      if (typeof loc === 'string') {
        const parts = loc.replace(/°/g,'').split(',').map(s => parseFloat(s.trim()));
        if (parts.length === 2 && !isNaN(parts[0])) { lat = parts[0]; lng = parts[1]; }
      } else if (loc.latitudeE7 !== undefined) {
        lat = loc.latitudeE7 / 1e7; lng = loc.longitudeE7 / 1e7;
      } else if (loc.latitude !== undefined) {
        lat = loc.latitude; lng = loc.longitude;
      }
      if (lat === undefined) return;
      const startTs = (pv.duration?.startTimestamp || obj.startTime)
        ? new Date(pv.duration?.startTimestamp || obj.startTime).getTime() : null;
      const endTs = (pv.duration?.endTimestamp || obj.endTime)
        ? new Date(pv.duration?.endTimestamp   || obj.endTime).getTime()   : null;
      if (startTs) visits.push({ lat, lng, startTs, endTs: endTs || startTs + 3600000 });
    });
  }

  return visits;
}

function processTakeout(data, filename) {
  if (!state.workplace) { showToast('⚠️ Configurá tu lugar de trabajo primero'); return; }
  const fromTs  = new Date(state.takeoutFromDate).getTime();
  const statusEl = document.getElementById('takeoutStatus');
  const wp = state.workplace;

  const allVisits = extractVisits(data);

  if (!allVisits.length) {
    document.getElementById('dropIcon').textContent = '⚠️';
    statusEl.innerHTML = `<div class="takeout-warning">
      ⚠️ <strong>No se encontraron datos de ubicación en el archivo</strong><br><br>
      El archivo <em>${filename}</em> no contiene visitas reconocibles.<br><br>
      Asegurate de exportar desde <strong>takeout.google.com</strong> seleccionando
      <strong>"Historial de ubicaciones"</strong> en formato JSON.
    </div>`;
    return;
  }

  // Filtrar por fecha y por proximidad al trabajo
  const workVisits = allVisits.filter(v =>
    v.startTs >= fromTs &&
    haversine(v.lat, v.lng, wp.lat, wp.lng) <= RADIUS_M
  );

  if (!workVisits.length) {
    document.getElementById('dropIcon').textContent = '🔍';
    statusEl.innerHTML = `<div class="takeout-warning">
      🔍 <strong>Sin visitas al trabajo en el período</strong><br><br>
      Se analizaron <strong>${allVisits.length}</strong> registros de ubicación pero ninguno
      corresponde a tu lugar de trabajo (radio de ${RADIUS_M}m).<br><br>
      Verificá que:<br>
      • El lugar de trabajo esté bien configurado<br>
      • El archivo cubra el período seleccionado (desde ${state.takeoutFromDate})<br>
      • Las coordenadas del trabajo sean correctas
    </div>`;
    return;
  }

  // Agrupar por día
  const byDay = {};
  workVisits.forEach(v => {
    const day = new Date(v.startTs).toISOString().slice(0, 10);
    if (!byDay[day]) byDay[day] = [];
    byDay[day].push(v);
  });

  let imported = 0, skipped = 0;
  Object.entries(byDay).forEach(([date, dayVisits]) => {
    if (records.find(r => r.date === date)) { skipped++; return; }
    const entry = Math.min(...dayVisits.map(v => v.startTs));
    const exit  = Math.max(...dayVisits.map(v => v.endTs));
    records.push({ date, entry, exit, freeDay: false, source: 'takeout' });
    imported++;
  });

  records.sort((a, b) => a.date.localeCompare(b.date));
  saveRecords();
  state.takeoutImported = true; saveState();
  updateHomeUI(); updateSettingsUI();

  document.getElementById('dropIcon').textContent = '✅';
  statusEl.innerHTML = `
    <div class="takeout-success">
      ✅ <strong>Importación completa</strong><br>
      ${allVisits.length} registros analizados<br>
      <strong>${imported}</strong> días importados al trabajo<br>
      ${skipped ? `<strong>${skipped}</strong> días ya existían y no se modificaron` : ''}
    </div>
    <button class="btn btn-accent btn-full" style="margin-top:14px"
      onclick="closeModal('modalTakeout');navigate('records',document.querySelector('[data-screen=records]'))">
      Ver registros →
    </button>`;
}

// ─── Modal ────────────────────────────────────
function showModal(id)  { document.getElementById(id).style.display='flex'; document.body.style.overflow='hidden'; }
function closeModal(id) { document.getElementById(id).style.display='none'; document.body.style.overflow=''; }

// ─── Monitoring ───────────────────────────────
function startMonitoring() {
  if (!state.monitoring) return;
  stopMonitoring(); doCheck();
  checkTimer = setInterval(doCheck, CHECK_HOUR_MS);
}
function stopMonitoring() { if (checkTimer) { clearInterval(checkTimer); checkTimer=null; } }

async function doCheck() {
  if (!state.setup || !state.monitoring || !inCheckWindow()) return;
  state.lastCheck = Date.now(); saveState(); updateLastCheckUI();
  try {
    const pos = await getPosition();
    const dist = haversine(pos.lat, pos.lng, state.workplace.lat, state.workplace.lng);
    const isAtWork = dist <= RADIUS_M;
    const now = Date.now(); const today = todayStr();
    if (isAtWork) {
      if (!currentRecord) {
        currentRecord = {date:today, entry:now, exit:null, freeDay:false};
        records.push(currentRecord); saveRecords();
        showToast(`🟢 Entrada a las ${timeStr(now)}`);
      }
    } else {
      if (currentRecord && !currentRecord.exit) {
        currentRecord.exit = now; saveRecords();
        showToast(`🔴 Salida a las ${timeStr(now)}`);
        currentRecord = null;
      }
      if (new Date().getHours() >= FREE_DAY_HOUR && !records.find(r => r.date === today)) {
        records.push({date:today, entry:null, exit:null, freeDay:true});
        saveRecords(); showToast('🌴 Día libre registrado');
      }
    }
    updateLiveStatus(isAtWork, dist, now); updateHomeUI();
  } catch(e) { updateLiveStatus(null, null, null); }
}

// ─── UI helpers ───────────────────────────────
function updateLiveStatus(isAtWork, dist, ts) {
  const el=document.getElementById('liveStatusText'), tel=document.getElementById('liveStatusTime'),
        dot=document.getElementById('statusDot'), stxt=document.getElementById('statusText');
  if (isAtWork===null) {
    el.textContent='Sin señal GPS'; el.className='live-status-text away';
    dot.className='status-dot'; stxt.textContent='Sin GPS';
  } else if (isAtWork) {
    el.textContent='En el trabajo ✓'; el.className='live-status-text at-work';
    tel.textContent=`${Math.round(dist)}m · ${timeStr(ts)}`;
    dot.className='status-dot at-work'; stxt.textContent='En trabajo';
  } else {
    el.textContent='Fuera del trabajo'; el.className='live-status-text away';
    tel.textContent=`${dist?Math.round(dist)+'m':'—'} · ${timeStr(ts)}`;
    dot.className='status-dot'; stxt.textContent='Fuera';
  }
  if (!inCheckWindow()) stxt.textContent='Fuera de ventana';
}

function updateHomeUI() {
  if (!state.workplace) return;
  document.getElementById('homeWorkName').textContent = state.workplace.name;
  document.getElementById('homeWorkAddr').textContent = state.workplace.address.slice(0,60)+'…';
  const today = todayStr();
  const tr = records.find(r => r.date === today);
  document.getElementById('statToday').textContent =
    tr?.entry && tr?.exit ? durationStr(tr.entry, tr.exit) :
    tr?.entry ? (durationStr(tr.entry, Date.now())||'—')+'*' : '—';
  const now = new Date();
  document.getElementById('statMonth').textContent =
    records.filter(r => { const d=new Date(r.date); return d.getMonth()===now.getMonth()&&d.getFullYear()===now.getFullYear()&&r.entry; }).length + 'd';
  const recent = [...records].sort((a,b)=>b.date.localeCompare(a.date)).slice(0,3);
  document.getElementById('homeRecentList').innerHTML = recent.length
    ? recent.map(r=>buildRecordCard(r,false)).join('')
    : '<div style="color:var(--text-muted);font-size:13px;text-align:center;padding:24px 0;">Sin registros aún</div>';
}

function updateLastCheckUI() {
  const el=document.getElementById('cfgLastCheck');
  if (el && state.lastCheck) el.textContent = timeStr(state.lastCheck)+' hoy';
}

function buildRecordCard(r, showActions=true) {
  const dayName = new Date(r.date+'T12:00:00').toLocaleDateString('es-AR',{weekday:'long',day:'numeric',month:'short'});
  const tag = r.source==='takeout' ? ' <span style="font-size:9px;color:var(--text-muted)">[Takeout]</span>'
            : r.manual ? ' <span style="font-size:9px;color:var(--text-muted)">[Manual]</span>' : '';
  const actions = showActions
    ? `<div style="display:flex;gap:2px;">
         <button onclick="openManualRecord('${r.date}')" style="background:none;border:none;cursor:pointer;font-size:15px;padding:4px" title="Editar">✏️</button>
         <button onclick="deleteRecord('${r.date}')" style="background:none;border:none;cursor:pointer;font-size:15px;padding:4px" title="Eliminar">🗑</button>
       </div>` : '';
  if (r.freeDay) return `
    <div class="record-item">
      <div class="record-date">${dayName}${tag}</div>
      <div style="display:flex;align-items:center;justify-content:space-between;">
        <span style="color:var(--warning);font-size:14px;">🌴 Día libre</span>
        <div style="display:flex;align-items:center;gap:6px;"><span class="record-badge badge-free">LIBRE</span>${actions}</div>
      </div>
    </div>`;
  const isActive = r.entry && !r.exit;
  const dur = r.entry&&r.exit ? durationStr(r.entry,r.exit) : isActive ? (durationStr(r.entry,Date.now())||'')+'*' : null;
  return `
    <div class="record-item">
      <div class="record-date">${dayName}${tag}</div>
      <div class="record-times">
        <div class="record-time-block"><div class="record-time-label">ENTRADA</div><div class="record-time-value entry">${timeStr(r.entry)}</div></div>
        <div class="record-arrow">→</div>
        <div class="record-time-block"><div class="record-time-label">SALIDA</div><div class="record-time-value ${isActive?'pending':'exit'}">${isActive?'…':timeStr(r.exit)}</div></div>
      </div>
      <div style="display:flex;align-items:center;justify-content:space-between;">
        <div class="record-duration">${dur?'⏱ '+dur:''}</div>
        <div style="display:flex;align-items:center;gap:6px;">
          <span class="record-badge ${isActive?'badge-active':'badge-worked'}">${isActive?'EN CURSO':'TRABAJADO'}</span>
          ${actions}
        </div>
      </div>
    </div>`;
}

// ─── Filtros ──────────────────────────────────
let currentFilter = 'month';

function setFilter(filter, el) {
  currentFilter = filter;
  document.querySelectorAll('.filter-chip').forEach(c=>c.classList.remove('active'));
  el.classList.add('active');
  renderFilterInputs(); renderRecords();
}

function renderFilterInputs() {
  const cont = document.getElementById('filterInputs'); const now = new Date();
  if (currentFilter==='month') {
    const months=['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'];
    const opts = months.map((m,i)=>`<option value="${i}" ${i===now.getMonth()?'selected':''}>${m}</option>`).join('');
    let years=''; for(let y=now.getFullYear();y>=2024;y--) years+=`<option value="${y}" ${y===now.getFullYear()?'selected':''}>${y}</option>`;
    cont.innerHTML=`<select id="fMonth" onchange="renderRecords()">${opts}</select><select id="fYear" onchange="renderRecords()">${years}</select>`;
  } else if (currentFilter==='year') {
    let years=''; for(let y=now.getFullYear();y>=2024;y--) years+=`<option value="${y}" ${y===now.getFullYear()?'selected':''}>${y}</option>`;
    cont.innerHTML=`<select id="fYearOnly" onchange="renderRecords()">${years}</select>`;
  } else if (currentFilter==='day') {
    cont.innerHTML=`<input type="date" id="fDay" value="${todayStr()}" onchange="renderRecords()" />`;
  } else { cont.innerHTML=''; }
}

function getFilteredRecords() {
  const now = new Date();
  if (currentFilter==='month') {
    const m=parseInt(document.getElementById('fMonth')?.value??now.getMonth());
    const y=parseInt(document.getElementById('fYear')?.value??now.getFullYear());
    return records.filter(r=>{const d=new Date(r.date);return d.getMonth()===m&&d.getFullYear()===y;});
  } else if (currentFilter==='year') {
    const y=parseInt(document.getElementById('fYearOnly')?.value??now.getFullYear());
    return records.filter(r=>new Date(r.date).getFullYear()===y);
  } else if (currentFilter==='day') {
    const day=document.getElementById('fDay')?.value??todayStr();
    return records.filter(r=>r.date===day);
  }
  return records;
}

function renderRecords() {
  const filtered = getFilteredRecords().sort((a,b)=>b.date.localeCompare(a.date));
  const list = document.getElementById('recordsList');
  const worked=filtered.filter(r=>r.entry), free=filtered.filter(r=>r.freeDay);
  let ms=0; worked.forEach(r=>{if(r.entry&&r.exit)ms+=r.exit-r.entry; else if(r.entry)ms+=Date.now()-r.entry;});
  const bar=document.getElementById('summaryBar');
  if (filtered.length) {
    bar.style.display='flex';
    document.getElementById('sumDays').textContent=worked.length;
    document.getElementById('sumHours').textContent=`${Math.floor(ms/3600000)}h${Math.floor((ms%3600000)/60000)}m`;
    document.getElementById('sumFree').textContent=free.length;
  } else bar.style.display='none';
  list.innerHTML = filtered.length
    ? filtered.map(r=>buildRecordCard(r,true)).join('')
    : '<div class="empty-state"><div class="empty-icon">📭</div><p>Sin registros para este período</p></div>';
}

// ─── Navegación ───────────────────────────────
function navigate(screen, el) {
  document.querySelectorAll('.screen').forEach(s=>s.classList.remove('active'));
  document.getElementById('screen-'+screen).classList.add('active');
  document.querySelectorAll('.nav-item').forEach(n=>n.classList.remove('active'));
  if (el) el.classList.add('active');
  if (screen==='records') { renderFilterInputs(); renderRecords(); }
  if (screen==='settings') updateSettingsUI();
}

function updateSettingsUI() {
  if (state.workplace) document.getElementById('cfgName').textContent = state.workplace.name;
  updateLastCheckUI();
  document.getElementById('monitorToggle').className = 'toggle '+(state.monitoring?'on':'');
  document.getElementById('cfgTakeoutStatus').textContent = state.takeoutImported ? '✅ Importado' : 'No importado';
}

function toggleMonitor() {
  state.monitoring = !state.monitoring; saveState();
  document.getElementById('monitorToggle').className = 'toggle '+(state.monitoring?'on':'');
  if (state.monitoring) { startMonitoring(); showToast('🟢 Monitoreo activado'); }
  else { stopMonitoring(); showToast('⏸ Monitoreo pausado'); }
}

// ─── Toast ────────────────────────────────────
let toastTimer;
function showToast(msg) {
  const t=document.getElementById('toast'); t.textContent=msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer=setTimeout(()=>t.classList.remove('show'),3500);
}

// ─── Export & Reset ───────────────────────────
function exportData() {
  const blob=new Blob([JSON.stringify({workplace:state.workplace,exported:new Date().toISOString(),records},null,2)],{type:'application/json'});
  const url=URL.createObjectURL(blob), a=document.createElement('a');
  a.href=url; a.download=`worktrack_${todayStr()}.json`; a.click(); URL.revokeObjectURL(url);
  showToast('📤 JSON exportado');
}
function resetApp() {
  if (!confirm('¿Seguro? Se borrará todo.')) return;
  localStorage.removeItem(STORAGE_KEY); localStorage.removeItem(RECORDS_KEY); location.reload();
}

// ─── Service Worker ───────────────────────────
function registerSW() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js')
      .then(()=>navigator.serviceWorker.ready.then(sendConfigToSW))
      .catch(e=>console.warn('SW:',e));
  }
}
function sendConfigToSW() {
  navigator.serviceWorker?.controller?.postMessage({type:'CONFIG',workplace:state.workplace,monitoring:state.monitoring});
}
navigator.serviceWorker?.addEventListener('message', e => {
  if (e.data?.type==='DO_CHECK') doCheck();
  if (e.data?.type==='TOAST') showToast(e.data.msg);
});

// ─── Init ─────────────────────────────────────
function init() {
  loadData();
  if (state.setup && state.workplace) {
    document.getElementById('screen-setup').classList.remove('active');
    document.getElementById('screen-home').classList.add('active');
    document.getElementById('bottomNav').style.display = 'flex';
    updateHomeUI(); updateSettingsUI(); startMonitoring();
    navigator.serviceWorker?.ready.then(sendConfigToSW);
  }
  registerSW();
}

document.getElementById('addressInput').addEventListener('keydown', e=>{ if(e.key==='Enter') searchAddress(); });
init();
