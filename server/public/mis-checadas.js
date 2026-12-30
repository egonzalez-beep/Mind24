const byId = id => document.getElementById(id);
const labels = { CHECK_IN: 'Entrada', MEAL_OUT: 'Salida a comer', MEAL_IN: 'Regreso de comer', CHECK_OUT: 'Salida' };
const dateFormat = new Intl.DateTimeFormat('es-MX', { dateStyle: 'full', timeZone: 'UTC' });
const shortDate = new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeZone: 'UTC' });
const asDate = value => new Date(value + 'T12:00:00Z');
let historyPage;
let activeEditor;
let busy = false;
let activation = false;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

async function portalRequest(path, body) {
  const response = await fetch('/api/mis-checadas' + path, {
    cache: 'no-store', credentials: 'same-origin',
    ...(body !== undefined && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.message || 'No se pudo completar la operación.'), { status: response.status });
  return data;
}

function closeEditor(restoreFocus = true) {
  if (!activeEditor) return;
  const { form, button } = activeEditor;
  form.remove();
  button.setAttribute('aria-expanded', 'false');
  activeEditor = null;
  if (restoreFocus) button.focus({ preventScroll: true });
}

function toggleEditor(day, punch, button, card) {
  if (activeEditor?.saving) return;
  if (activeEditor?.button === button) return closeEditor();
  closeEditor(false);
  const form = byId('editor-template').content.firstElementChild.cloneNode(true);
  const error = form.querySelector('[role="alert"]');
  const requestId = crypto.randomUUID();
  form.id = 'clarification-editor';
  button.setAttribute('aria-expanded', 'true');
  card.append(form);
  const editor = { form, button, saving: false };
  activeEditor = editor;
  form.querySelector('[data-cancel]').onclick = () => closeEditor();
  form.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !editor.saving) { event.preventDefault(); closeEditor(); }
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (editor.saving) return;
    const message = form.elements.message.value.trim();
    if (message.length < 2) { error.textContent = 'Escribe brevemente qué ocurrió.'; return; }
    editor.saving = true;
    error.textContent = '';
    for (const control of form.elements) control.disabled = true;
    try {
      const result = await portalRequest('/clarifications', { date: day.date, ...(punch && { punchId: punch.id }), requestId, message });
      day.clarifications.unshift(result);
      closeEditor(false);
      renderHistory();
      byId('status').textContent = 'Aclaración enviada. Puedes consultar su estado en este día.';
      document.getElementById('request-' + result.id)?.focus({ preventScroll: true });
    } catch (err) {
      if (err.status === 401) {
        showLogin();
        byId('login-error').textContent = err.message;
        byId('login-title').focus({ preventScroll: true });
      } else {
        error.textContent = err.message;
      }
    } finally {
      editor.saving = false;
      for (const control of form.elements) control.disabled = false;
    }
  });
}

function addClarifyButton(label, day, punch, container, card) {
  const button = element('button', label);
  button.type = 'button';
  button.setAttribute('aria-expanded', 'false');
  button.onclick = () => toggleEditor(day, punch, button, card);
  container.append(button);
}

function renderHistory() {
  const page = historyPage;
  if (!page) return;
  byId('identity').textContent = `${page.employee.name} · ${page.organizationName}`;
  byId('period').textContent = page.from === page.to ? shortDate.format(asDate(page.from)) : shortDate.formatRange(asDate(page.from), asDate(page.to));
  byId('older').disabled = !page.previousEnd;
  byId('newer').disabled = !page.nextEnd;
  const time = new Intl.DateTimeFormat('es-MX', { timeZone: page.timeZone, timeStyle: 'short' });
  const stamp = new Intl.DateTimeFormat('es-MX', { timeZone: page.timeZone, dateStyle: 'short', timeStyle: 'short' });
  const list = byId('days');
  list.replaceChildren();
  for (const day of page.days) {
    if (!day.punches.length && !day.clarifications.length && !byId('show-empty').checked) continue;
    const card = element('article', null, 'day');
    card.append(element('h2', dateFormat.format(asDate(day.date))));
    if (!day.punches.length) card.append(element('p', 'Sin checadas registradas.', 'muted'));
    for (const punch of day.punches) {
      const row = element('div', null, 'punch');
      const info = element('div');
      const instant = element('time', time.format(new Date(punch.recordedAt)));
      instant.dateTime = punch.recordedAt;
      info.append(instant, document.createTextNode(' · ' + labels[punch.type]));
      if (punch.originalRecordedAt) info.append(element('p', 'Hora original: ' + stamp.format(new Date(punch.originalRecordedAt)), 'hint'));
      if (punch.isManual) info.append(element('p', 'Agregada por tu empresa', 'hint'));
      row.append(info);
      if (punch.canRequest) addClarifyButton('Aclarar ' + labels[punch.type].toLowerCase(), day, punch, row, card);
      card.append(row);
    }
    for (const request of day.clarifications) {
      const item = element('div', null, 'request');
      item.id = 'request-' + request.id;
      item.tabIndex = -1;
      item.append(element('span', request.resolvedAt ? 'Resuelta' : 'Pendiente', request.resolvedAt ? 'badge resolved' : 'badge'));
      item.append(element('p', stamp.format(new Date(request.createdAt)) + (request.punchType ? ' · ' + labels[request.punchType] : ' · Jornada'), 'hint'));
      item.append(element('p', request.message));
      if (request.resolvedAt) item.append(element('p', 'Respuesta de la empresa: ' + request.resolution));
      card.append(item);
    }
    if (day.canRequest) {
      const actions = element('div', null, 'day-actions');
      addClarifyButton('Aclarar esta jornada', day, null, actions, card);
      card.append(actions);
    }
    list.append(card);
  }
  if (!list.childElementCount) list.append(element('p', 'No hay checadas en este periodo. Puedes mostrar los días sin registros.', 'muted'));
}

async function loadHistory(end, focusPeriod = false) {
  if (busy || activeEditor?.saving) return;
  busy = true;
  closeEditor(false);
  byId('older').disabled = byId('newer').disabled = byId('show-empty').disabled = true;
  byId('error').textContent = '';
  byId('retry').hidden = true;
  byId('status').textContent = 'Cargando tu historial…';
  try {
    historyPage = await portalRequest('/history' + (end ? '?' + new URLSearchParams({ end }) : ''));
    byId('workspace').hidden = byId('logout').hidden = false;
    byId('services').hidden = true;
    byId('status').textContent = '';
    renderHistory();
    if (focusPeriod) byId('period').focus();
    else byId('attendance-title').focus();
  } catch (error) {
    if (error.status === 401) {
      showLogin();
    } else {
      byId('retry').hidden = false;
      byId('retry').onclick = () => loadHistory(end, focusPeriod);
      if (historyPage) renderHistory();
    }
    byId('status').textContent = '';
    byId('error').textContent = error.message;
  } finally {
    busy = false;
    byId('show-empty').disabled = false;
  }
}

function hideHistory() {
  closeEditor(false);
  historyPage = null;
  byId('days').replaceChildren();
  byId('workspace').hidden = true;
  byId('show-empty').checked = false;
}

const loginForm = byId('employee-login');

function setActivationMode(on) {
  activation = on;
  byId('activation-field').hidden = !on;
  loginForm.elements.activationCode.disabled = !on;
  loginForm.elements.activationCode.required = on;
  loginForm.elements.activationCode.value = '';
  loginForm.elements.password.value = '';
  loginForm.elements.password.minLength = on ? 8 : 1;
  loginForm.elements.password.autocomplete = on ? 'new-password' : 'current-password';
  loginForm.elements.showPassword.checked = false;
  loginForm.elements.password.type = 'password';
  byId('login-title').textContent = on ? 'Activa tu cuenta' : 'Inicia sesión';
  byId('login-help').textContent = on
    ? 'Usa el código que te dio tu empresa y elige una contraseña de al menos 8 caracteres.'
    : 'Usa el número de usuario que te dio tu empresa.';
  byId('password-label').textContent = on ? 'Crea tu contraseña' : 'Contraseña';
  byId('login-submit').textContent = on ? 'Activar y entrar' : 'Entrar';
  byId('login-mode').textContent = on ? 'Volver a iniciar sesión' : 'Activar mi cuenta';
  byId('login-error').textContent = '';
}

function showLogin() {
  hideHistory();
  byId('portal-title').textContent = 'Soy empleado';
  byId('services').hidden = byId('identity').hidden = byId('logout').hidden = true;
  byId('identity').textContent = '';
  byId('login').hidden = false;
  byId('status').textContent = '';
  setActivationMode(false);
}

async function showDashboard(focus = false) {
  byId('status').textContent = 'Cargando tu portal…';
  byId('error').textContent = '';
  byId('retry').hidden = true;
  try {
    const dashboard = await portalRequest('/dashboard');
    hideHistory();
    byId('portal-title').textContent = 'Mi portal de empleado';
    byId('identity').textContent = `${dashboard.name} · ${dashboard.organizationName}`;
    byId('identity').hidden = byId('services').hidden = byId('logout').hidden = false;
    byId('login').hidden = true;
    byId('open-attendance').hidden = !dashboard.hasAttendance;
    byId('services-empty').hidden = dashboard.hasAttendance;
    if (focus) byId('portal-title').focus({ preventScroll: true });
  } catch (error) {
    if (error.status === 401) showLogin();
    else {
      byId('error').textContent = error.message;
      byId('retry').hidden = false;
      byId('retry').onclick = () => showDashboard(focus);
    }
  } finally {
    byId('status').textContent = '';
  }
}

byId('login-mode').onclick = () => {
  if (busy) return;
  setActivationMode(!activation);
  byId('login-title').focus({ preventScroll: true });
};
loginForm.elements.showPassword.onchange = event => {
  loginForm.elements.password.type = event.currentTarget.checked ? 'text' : 'password';
};
loginForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (busy) return;
  const { userNumber, password, activationCode } = loginForm.elements;
  const loginError = byId('login-error');
  loginError.textContent = '';
  if (new TextEncoder().encode(password.value).length > 72) {
    loginError.textContent = 'Usa una contraseña más corta.';
    password.focus();
    return;
  }
  const input = { userNumber: userNumber.value, password: password.value, ...(activation && { activationCode: activationCode.value }) };
  busy = true;
  const button = byId('login-submit');
  button.disabled = byId('login-mode').disabled = true;
  loginForm.setAttribute('aria-busy', 'true');
  try {
    await portalRequest(activation ? '/activate' : '/login', input);
    loginForm.reset();
    setActivationMode(false);
    await showDashboard(true);
  } catch (error) {
    loginError.textContent = error.message;
  } finally {
    busy = false;
    button.disabled = byId('login-mode').disabled = false;
    loginForm.removeAttribute('aria-busy');
  }
});

byId('open-attendance').onclick = () => loadHistory();
byId('back-dashboard').onclick = () => {
  if (activeEditor?.saving || busy) return;
  hideHistory();
  byId('services').hidden = false;
  byId('open-attendance').focus({ preventScroll: true });
};
byId('older').onclick = () => loadHistory(historyPage?.previousEnd, true);
byId('newer').onclick = () => loadHistory(historyPage?.nextEnd, true);
byId('show-empty').onchange = event => {
  if (activeEditor?.saving) { event.target.checked = !event.target.checked; return; }
  closeEditor(false);
  renderHistory();
};
byId('logout').onclick = async () => {
  if (activeEditor?.saving || busy) return;
  busy = true;
  try { await portalRequest('/logout', {}); showLogin(); byId('login-title').focus(); }
  catch (error) {
    if (error.status === 401) showLogin();
    else byId('error').textContent = error.message;
  } finally { busy = false; }
};

window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
void showDashboard();
