const $ = (selector) => document.querySelector(selector);
const DAYS = ['Esmaspäev', 'Teisipäev', 'Kolmapäev', 'Neljapäev', 'Reede', 'Laupäev', 'Pühapäev'];
const priorityOptions = $('#task-form').elements.priority.options;
const priorityLabels = Object.fromEntries(Array.from(priorityOptions, ({ value, text }) => [value, text]));
const STORAGE_KEY = 'plaanik-v1';
const pad2 = (value) => String(value).padStart(2, '0');
const dateKey = (date) => `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
const parseDate = (value) => new Date(`${value}T12:00:00`);
const formatDate = (value) => parseDate(value).toLocaleDateString('et-EE', { day: 'numeric', month: 'short', year: 'numeric' });
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const hourText = (minutes) => `${Number((minutes / 60).toFixed(2)).toLocaleString('et-EE')} h`;
const emptySchedule = $('#schedule').innerHTML;
const generateButton = $('#generate');
const generateLabel = generateButton.textContent;
const SERVER_UNREACHABLE_MESSAGE = 'Pythoni serveriga ei saa ühendust. Käivita python3 app.py ja proovi uuesti.';
let state = {
  subjects: ['Matemaatika', 'Programmeerimine', 'Inglise keel'], tasks: [],
  availability: DAYS.map((_, i) => ({ enabled: i < 5, start: '16:00', end: '19:00' })),
  plan: null,
};
let messageTimer;
try {
  const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
  if (Array.isArray(saved?.subjects) && Array.isArray(saved.tasks) &&
      Array.isArray(saved.availability) && saved.availability.length === DAYS.length) state = saved;
} catch { /* Kui salvestus on vigane või keelatud, käivita uus plaan. */ }
const taskById = (id) => state.tasks.find((task) => task.id === id);

function message(text) {
  const banner = $('#message');
  banner.textContent = text;
  clearTimeout(messageTimer);
  messageTimer = setTimeout(() => { banner.textContent = ''; }, 5000);
}
function save(success) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    if (success) message(success);
  } catch { message('Brauser ei saanud andmeid salvestada. Kontrolli brauseri salvestusruumi seadeid.'); }
}
function invalidatePlan() {
  state.plan = null;
  renderSchedule();
}
function renderSubjects() {
  $('#task-subject').innerHTML = state.subjects.map((subject) => `<option>${escapeHtml(subject)}</option>`).join('');
}
function taskRow(task) {
  const id = escapeHtml(task.id);
  const title = escapeHtml(task.title);
  return `<tr class="${task.done ? 'done' : ''}">
    <td><input type="checkbox" data-complete="${id}" aria-label="Märgi tehtuks: ${title}" ${task.done ? 'checked' : ''}></td>
    <td>${title}</td><td>${escapeHtml(task.subject)}</td><td>${formatDate(task.deadline)}</td>
    <td>${hourText(task.hours * 60)}</td><td>${priorityLabels[task.priority]}</td>
    <td><button type="button" class="delete" data-delete="${id}" aria-label="Kustuta ülesanne: ${title}">Kustuta</button></td></tr>`;
}
function renderTasks() {
  const sorted = [...state.tasks].sort((a, b) => Number(a.done) - Number(b.done) || a.deadline.localeCompare(b.deadline));
  $('#task-list').innerHTML = sorted.map(taskRow).join('') ||
    '<tr><td colspan="7">Ülesandeid veel pole. Lisa esimene ülesanne ülal oleva vormiga.</td></tr>';
  const pending = state.tasks.filter((task) => !task.done);
  const totalMinutes = pending.reduce((sum, task) => sum + task.hours * 60, 0);
  $('#task-summary').textContent = `${pending.length} tegemata · ${hourText(totalMinutes)} õppimist · ${sorted.length - pending.length} tehtud`;
}
function saveTaskChanges(success) {
  invalidatePlan();
  renderTasks();
  save(success);
}
function availabilityDay(day, i) {
  const entry = state.availability[i];
  const times = [['start', 'Algus'], ['end', 'Lõpp']].map(([key, label]) =>
    `<label>${label}<input type="time" name="${key}-${i}" aria-label="${day}: ${label.toLowerCase()}"
      value="${escapeHtml(entry[key])}" step="900" required ${entry.enabled ? '' : 'disabled'}></label>`
  ).join('');
  return `<div class="day-availability"><label class="day-toggle"><input type="checkbox" name="day-${i}"
    aria-label="${day}" ${entry.enabled ? 'checked' : ''}>${day[0]}</label>${times}</div>`;
}
function readAvailability() {
  const { elements } = $('#availability-form');
  return DAYS.map((day, i) => {
    const enabled = elements[`day-${i}`].checked;
    const start = elements[`start-${i}`].value;
    const end = elements[`end-${i}`].value;
    if (enabled && (!start || !end || start >= end)) throw new Error(`${day}: lõppaeg peab olema algusajast hilisem.`);
    return { enabled, start, end };
  });
}
function scheduleNotice(unscheduled) {
  const warnings = unscheduled.map((item) => {
    const task = taskById(item.taskId);
    const reason = item.reason === 'overdue' ? 'Tähtaeg on möödunud.' : 'Valitud nädalal ei jätku enne tähtaega vaba aega.';
    return `<li>${escapeHtml(task?.title || 'Ülesanne')}: ${hourText(item.minutes)} planeerimata. ${reason}</li>`;
  }).join('');
  const summary = warnings
    ? 'Kõik ülesanded ei mahu graafikusse. Muuda vaba aega, ajakulu või tähtaegu ja koosta graafik uuesti.'
    : 'Õpigraafik on valmis. Kõik tegemata ülesanded mahuvad valitud nädalasse.';
  return `<div class="notice${warnings ? ' warning' : ''}"><p>${summary}</p>${warnings ? `<ul>${warnings}</ul>` : ''}</div>`;
}
function scheduleDay(day, offset, plan) {
  const date = parseDate(plan.week);
  date.setDate(date.getDate() + offset);
  const key = dateKey(date);
  const content = plan.sessions.filter((session) => session.date === key).map((session) => {
    const task = taskById(session.taskId);
    return `<div class="session"><time>${session.start}–${session.end}</time><span>${escapeHtml(task?.title || '')} <small>· ${escapeHtml(task?.subject || '')}</small></span></div>`;
  }).join('');
  return `<div class="schedule-day"><h3>${day}, ${formatDate(key)}</h3>${content || '<p class="rest">Õppimist ei ole planeeritud.</p>'}</div>`;
}
function renderSchedule() {
  const plan = state.plan;
  const isSelectedWeek = plan?.week === $('#week-start').value;
  $('#schedule-notice').innerHTML = isSelectedWeek ? scheduleNotice(plan.unscheduled) : '';
  $('#schedule').innerHTML = isSelectedWeek ? DAYS.map((day, i) => scheduleDay(day, i, plan)).join('') : emptySchedule;
}
function setGenerating(generating) {
  generateButton.disabled = generating;
  generateButton.textContent = generating ? 'Koostan…' : generateLabel;
}
async function requestSchedule(week, tasks, availability) {
  const now = new Date();
  const time = `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
  const response = await fetch('/api/schedule', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tasks, availability, week, today: dateKey(now), time }),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Graafiku koostamine ebaõnnestus.');
  return { ...result, week };
}

function onSubmit(selector, submit) {
  $(selector).addEventListener('submit', (event) => {
    event.preventDefault();
    submit(event.currentTarget);
  });
}
onSubmit('#subject-form', (form) => {
  const name = form.elements.name.value.trim();
  if (!name) return message('Sisesta õppeaine nimi.');
  if (state.subjects.some((subject) => subject.toLocaleLowerCase() === name.toLocaleLowerCase())) return message('See õppeaine on juba olemas.');
  state.subjects.push(name);
  renderSubjects();
  $('#task-subject').value = name;
  save('Õppeaine lisatud.');
  form.reset();
});
onSubmit('#task-form', (form) => {
  const { title: input, subject, deadline, hours, priority } = Object.fromEntries(new FormData(form));
  const title = input.trim();
  if (!title) return message('Sisesta ülesande nimi.');
  if (state.tasks.length >= 500) return message('Ülesandeid võib olla kuni 500.');
  state.tasks.push({ id: crypto.randomUUID(), title, subject, deadline, hours: Number(hours), priority, done: false });
  saveTaskChanges('Ülesanne lisatud. Koosta uuendatud graafik.');
  const field = form.elements.title;
  field.value = '';
  field.focus();
});
const taskList = $('#task-list');
taskList.addEventListener('change', ({ target }) => {
  if (!target.dataset.complete) return;
  taskById(target.dataset.complete).done = target.checked;
  saveTaskChanges();
});
taskList.addEventListener('click', ({ target }) => {
  if (!target.dataset.delete) return;
  state.tasks = state.tasks.filter((task) => task.id !== target.dataset.delete);
  saveTaskChanges('Ülesanne kustutatud.');
});
$('#availability').addEventListener('change', ({ target }) => {
  if (target.type === 'checkbox') {
    const times = target.closest('.day-availability').querySelectorAll('input[type="time"]');
    times.forEach((input) => { input.disabled = !target.checked; });
  }
  invalidatePlan();
});
onSubmit('#availability-form', () => {
  try {
    state.availability = readAvailability();
    invalidatePlan();
    save('Vaba aeg salvestatud.');
  } catch (error) { message(error.message); }
});
$('#week-start').addEventListener('change', renderSchedule);
onSubmit('#schedule-form', async () => {
  if (!state.tasks.some((task) => !task.done)) return message('Lisa kõigepealt vähemalt üks tegemata ülesanne.');
  const week = $('#week-start').value;
  if (parseDate(week).getDay() !== 1) return message('Vali nädala alguseks esmaspäev.');
  try {
    state.availability = readAvailability();
    setGenerating(true);
    state.plan = await requestSchedule(week, state.tasks, state.availability);
    save();
    renderSchedule();
  } catch (error) {
    message(error instanceof TypeError ? SERVER_UNREACHABLE_MESSAGE : error.message);
  } finally {
    setGenerating(false);
  }
});

const date = new Date();
$('#task-deadline').value = dateKey(date);
date.setDate(date.getDate() - (date.getDay() + 6) % 7);
$('#week-start').value = state.plan?.week || dateKey(date);
renderSubjects();
renderTasks();
$('#availability').innerHTML = DAYS.map(availabilityDay).join('');
renderSchedule();
