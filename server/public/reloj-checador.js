'use strict';

const labels = {
  CHECK_IN: 'Entrada',
  MEAL_OUT: 'Salida a comida',
  MEAL_IN: 'Regreso de comida',
  CHECK_OUT: 'Salida',
};
const actionIcons = {
  CHECK_IN: 'entry',
  MEAL_OUT: 'meal',
  MEAL_IN: 'return',
  CHECK_OUT: 'exit',
};
const publicKey = location.hash.slice(1);
const organizationName = document.getElementById('organization-name');
const form = document.getElementById('identify');
const keyField = form.elements.namedItem('punchKey');
const submitButton = form.querySelector('button');
const submitLabel = submitButton.querySelector('span');
const actionPanel = document.getElementById('actions-panel');
const actionList = document.getElementById('actions');
const cancelButton = document.getElementById('cancel');
const employeeName = document.getElementById('employee-name');
const success = document.getElementById('success');
const successAction = document.getElementById('success-action');
const successPhoto = document.getElementById('success-photo');
const successTime = document.getElementById('success-time');
const errorBox = document.getElementById('error');
const cameraPanel = document.getElementById('camera-panel');
const cameraFrame = document.getElementById('camera-frame');
const cameraVideo = document.getElementById('camera-video');
const cameraStatus = document.getElementById('camera-status');
const cameraRetry = document.getElementById('camera-retry');
const cameraFallback = document.getElementById('camera-fallback');
const locationPanel = document.getElementById('location-panel');
const locationStatus = document.getElementById('location-status');
const locationRetry = document.getElementById('location-retry');
const locationFallback = document.getElementById('location-fallback');

let identity = null;
let activePunch = null;
let pending = false;
let idleTimeout;
let photoActions = [];
let locationActions = [];
let cameraAttempt = 0;
let photoFallback = null;
let locationDraft = null;

function readPunchLocation() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error('Ubicación no disponible'));
      return;
    }
    const timeout = setTimeout(() => reject(new Error('Tiempo de espera agotado')), 10_000);
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      clearTimeout(timeout);
      resolve({ latitude: coords.latitude, longitude: coords.longitude, accuracyMeters: coords.accuracy });
    }, (error) => {
      clearTimeout(timeout);
      reject(error);
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: 8_000 });
  });
}

function stopCamera() {
  cameraAttempt += 1;
  cameraVideo.onplaying = null;
  cameraVideo.onerror = null;
  const stream = cameraVideo.srcObject;
  if (stream) {
    cameraVideo.srcObject = null;
    stream.getTracks().forEach((track) => track.stop());
  }
  cameraVideo.hidden = true;
  cameraFrame.hidden = true;
  delete cameraFrame.dataset.state;
}

function cameraUnavailable() {
  stopCamera();
  cameraStatus.textContent = 'No pudimos usar la cámara. Revisa el permiso y vuelve a intentar.';
  cameraRetry.hidden = false;
}

async function startCamera() {
  if (!identity || activePunch || !photoActions.length || document.hidden) return;
  stopCamera();
  const attempt = cameraAttempt;
  cameraPanel.hidden = false;
  cameraRetry.hidden = true;
  cameraStatus.textContent = 'Activando cámara…';
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false, video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
    });
    if (attempt !== cameraAttempt) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    cameraVideo.muted = true;
    cameraVideo.hidden = false;
    cameraFrame.hidden = false;
    cameraVideo.onplaying = () => {
      if (attempt !== cameraAttempt) return;
      cameraFrame.dataset.state = 'ready';
      cameraStatus.textContent = 'Colócate dentro del marco y elige la checada.';
      cameraFallback.hidden = true;
      photoFallback = null;
    };
    cameraVideo.onerror = () => {
      if (attempt === cameraAttempt) cameraUnavailable();
    };
    stream.getVideoTracks()[0]?.addEventListener('ended', () => {
      if (attempt === cameraAttempt) cameraUnavailable();
    });
    cameraVideo.srcObject = stream;
  } catch {
    if (attempt === cameraAttempt) cameraUnavailable();
  }
}

function capturePhoto() {
  const { videoWidth, videoHeight, readyState } = cameraVideo;
  if (readyState < 2 || !videoWidth || !videoHeight || !cameraVideo.srcObject?.active) return null;
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 480 / Math.max(videoWidth, videoHeight));
  canvas.width = Math.max(1, Math.round(videoWidth * scale));
  canvas.height = Math.max(1, Math.round(videoHeight * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(cameraVideo, 0, 0, canvas.width, canvas.height);
  const photo = canvas.toDataURL('image/jpeg', 0.72);
  const prefix = 'data:image/jpeg;base64,';
  return photo.startsWith(prefix) && photo.length - prefix.length <= 204_800 ? photo.slice(prefix.length) : null;
}

async function send(path, body = {}) {
  const response = await fetch('/api/reloj-checador/' + path, {
    method: 'POST',
    credentials: 'omit',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ publicKey, ...body }),
    signal: AbortSignal.timeout(15_000),
  });
  const result = await response.json();
  if (!response.ok) {
    throw Object.assign(new Error(result.message || 'No se pudo completar la solicitud.'), {
      status: response.status, code: result.error,
    });
  }
  return result;
}

async function showOrganizationName() {
  try {
    const context = await send('contexto');
    const name = context.organizationName?.trim();
    if (name) {
      organizationName.textContent = name;
      organizationName.hidden = false;
    }
  } catch {
    // Si solo falla la consulta del nombre, el formulario sigue disponible.
  }
}

function createActionButton(type, index) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = index === 0 ? 'button' : 'button secondary';
  const label = document.createElement('span');
  label.textContent = labels[type];
  const svgNamespace = 'http://www.w3.org/2000/svg';
  const icon = document.createElementNS(svgNamespace, 'svg');
  icon.classList.add('icon');
  icon.setAttribute('aria-hidden', 'true');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('fill', 'none');
  icon.setAttribute('stroke', 'currentColor');
  icon.setAttribute('stroke-width', '1.8');
  icon.setAttribute('stroke-linecap', 'round');
  icon.setAttribute('stroke-linejoin', 'round');
  const use = document.createElementNS(svgNamespace, 'use');
  use.setAttribute('href', '#icon-' + actionIcons[type]);
  icon.append(use);
  button.append(icon, label);
  button.addEventListener('click', () => record(type, button, label));
  return button;
}

function showIdentify(message = '', focus = true) {
  clearTimeout(idleTimeout);
  stopCamera();
  cameraPanel.hidden = true;
  cameraFallback.hidden = true;
  photoFallback = null;
  photoActions = [];
  locationActions = [];
  locationDraft = null;
  locationPanel.hidden = true;
  identity = null;
  activePunch = null;
  form.reset();
  actionList.replaceChildren();
  employeeName.textContent = '';
  actionPanel.hidden = true;
  form.hidden = false;
  errorBox.textContent = message;
  if (focus) keyField.focus({ preventScroll: true });
}

function armIdleTimeout() {
  clearTimeout(idleTimeout);
  idleTimeout = setTimeout(() => showIdentify('Vuelve a identificarte para checar.'), 30_000);
}

function offerLocationRetry(type, button, label, message) {
  locationDraft = { type, button, label };
  locationPanel.hidden = false;
  locationStatus.textContent = message;
  label.textContent = labels[type];
  locationRetry.hidden = false;
  locationFallback.hidden = false;
  locationRetry.focus({ preventScroll: true });
  armIdleTimeout();
}

async function record(type, button, label, { withoutPhoto = false, withoutLocation = false } = {}) {
  if (pending || !identity) return;
  if (!activePunch) {
    let evidence = {};
    if (photoActions.includes(type)) {
      if (withoutPhoto) evidence = { withoutPhoto: true };
      else {
        let photo;
        try { photo = capturePhoto(); } catch { /* Se ofrece reintentar o registrar para revisión. */ }
        if (!photo) {
          photoFallback = { type, button, label };
          cameraStatus.textContent = 'Espera a que se vea la cámara o registra sin foto para que administración revise la checada.';
          cameraFallback.hidden = false;
          cameraRetry.hidden = false;
          cameraRetry.focus({ preventScroll: true });
          armIdleTimeout();
          return;
        }
        evidence = { photo };
      }
    }
    activePunch = { type, requestId: crypto.randomUUID(), ...evidence };
    stopCamera();
    if (evidence.photo) {
      cameraFrame.dataset.state = 'captured';
      cameraFrame.hidden = false;
      cameraPanel.hidden = false;
      cameraRetry.hidden = true;
      cameraFallback.hidden = true;
      cameraStatus.textContent = 'Foto capturada.';
    } else cameraPanel.hidden = true;
  }
  if (activePunch.type !== type) return;
  pending = true;
  clearTimeout(idleTimeout);
  errorBox.textContent = '';
  label.textContent = 'Registrando…';
  for (const action of actionList.children) action.disabled = true;
  cancelButton.disabled = true;
  try {
    if (locationActions.includes(type) && !activePunch.location && !activePunch.withoutLocation) {
      if (withoutLocation) activePunch.withoutLocation = true;
      else {
        locationPanel.hidden = false;
        locationRetry.hidden = true;
        locationFallback.hidden = true;
        locationStatus.textContent = 'Obteniendo la ubicación de esta checada…';
        try {
          activePunch.location = await readPunchLocation();
        } catch (error) {
          const message = error?.code === 1
            ? 'El navegador bloqueó la ubicación. Permite el acceso para este sitio y reintenta.'
            : 'No pudimos obtener la ubicación. Reintenta o registra la checada para revisión.';
          offerLocationRetry(type, button, label, message);
          return;
        }
      }
    }
    locationPanel.hidden = true;
    locationDraft = null;
    const punch = await send('marcar', { ...identity, ...activePunch });
    const time = new Intl.DateTimeFormat('es-MX', {
      timeZone: punch.timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).format(new Date(punch.recordedAt));
    const missing = [
      punch.photoPendingReview && 'foto',
      punch.locationPendingReview && 'ubicación',
    ].filter(Boolean);
    successAction.textContent = labels[punch.type] + (missing.length ? ' · Sin '+missing.join(' ni ')+', requiere revisión' : '');
    successPhoto.hidden = !activePunch.photo || Boolean(punch.photoPendingReview);
    successTime.textContent = time;
    successTime.dateTime = punch.recordedAt;
    success.hidden = false;
    showIdentify('', false);
    success.focus({ preventScroll: true });
  } catch (error) {
    if (error.code === 'LOCATION_REQUIRED' && !activePunch.location && !activePunch.withoutLocation) {
      if (!locationActions.includes(type)) locationActions.push(type);
      offerLocationRetry(type, button, label, 'Esta checada requiere ubicación. Puedes reintentar o registrarla para revisión.');
    } else if ([400, 401, 409].includes(error.status)) showIdentify(error.message);
    else {
      errorBox.textContent = error.status ? error.message : 'No pudimos confirmar la checada. Reintenta la misma acción.';
      button.disabled = false;
      label.textContent = 'Reintentar ' + labels[type].toLowerCase();
      button.focus({ preventScroll: true });
      armIdleTimeout();
    }
  } finally {
    pending = false;
    cancelButton.disabled = false;
  }
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (pending) return;
  pending = true;
  submitButton.disabled = true;
  submitLabel.textContent = 'Validando…';
  success.hidden = true;
  errorBox.textContent = '';
  const credentials = { punchKey: keyField.value };
  keyField.value = '';
  try {
    const employee = await send('identificar', credentials);
    identity = { ...credentials, revision: employee.revision };
    photoActions = employee.photoActions ?? [];
    locationActions = employee.locationActions ?? [];
    employeeName.textContent = employee.fullName;
    actionList.replaceChildren(...employee.actions.map(createActionButton));
    form.hidden = true;
    actionPanel.hidden = false;
    employeeName.focus();
    armIdleTimeout();
    void startCamera();
  } catch (error) {
    errorBox.textContent = error.status ? error.message : 'No pudimos conectar. Intenta de nuevo.';
    keyField.focus();
  } finally {
    pending = false;
    submitButton.disabled = false;
    submitLabel.textContent = 'Continuar';
  }
});

cancelButton.addEventListener('click', () => {
  if (!pending) showIdentify();
});
cameraRetry.addEventListener('click', () => {
  armIdleTimeout();
  void startCamera();
});
cameraFallback.addEventListener('click', () => {
  if (photoFallback) {
    const { type, button, label } = photoFallback;
    void record(type, button, label, { withoutPhoto: true });
  }
});
function continueLocation(withoutLocation) {
  if (!locationDraft) return;
  const { type, button, label } = locationDraft;
  void record(type, button, label, { withoutLocation });
}
locationRetry.addEventListener('click', () => continueLocation(false));
locationFallback.addEventListener('click', () => continueLocation(true));
window.addEventListener('pagehide', stopCamera);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) stopCamera();
  else if (!pending) void startCamera();
});

keyField.addEventListener('input', () => { success.hidden = true; });
window.addEventListener('hashchange', () => location.reload());
if (window.isSecureContext && /^[A-Za-z0-9_-]{32}$/.test(publicKey)) {
  showIdentify('', false);
  void showOrganizationName();
} else {
  document.getElementById('invalid-link').hidden = false;
}
