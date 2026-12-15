"""Plaanik – kohalik õppeplaneerija.

Autorid: Georg Henry Piller ja Laura Korberg.
Vajab ainult Python 3.10+ standardteeki.
"""
import argparse
import json
from collections import deque
from contextlib import suppress
from datetime import date, datetime, timedelta
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

PRIORITIES = ('high', 'medium', 'low')


def minutes(value):
    """Teisendab kellaaja minutiteks alates südaööst.

    Args:
        value: Kellaeg kujul HH:MM.

    Returns:
        Kellaajale vastav minutite arv.
    """
    parsed = datetime.strptime(value, '%H:%M')
    return parsed.hour * 60 + parsed.minute


def clock(value):
    """Teisendab minutite arvu kellaaja kujule HH:MM.

    Args:
        value: Minutite arv alates südaööst.

    Returns:
        Kellaeg kujul HH:MM.
    """
    return f'{value // 60:02d}:{value % 60:02d}'


def _available_slots(availability, week_start, today, now_minute):
    """Leiab valitud nädalaks sobivad õppimiseks vabad ajavahemikud.

    Args:
        availability: Nädala päevade kaupa määratud vaba aja andmed.
        week_start: Valitud nädala esmaspäev.
        today: Tänane kuupäev.
        now_minute: Praegune kellaaeg minutites alates südaööst.

    Yields:
         Sobivad ajavahemikud kujul (kuupäev, algusaeg, lõppaeg).
    Raises:
        ValueError: Kui vaba aja andmed ei ole korrektsed.
    """
    if not isinstance(availability, list) or len(availability) != 7:
        raise ValueError('Määra vaba aeg kõigile seitsmele nädalapäevale.')
    next_quarter = (now_minute + 14) // 15 * 15
    for offset, entry in enumerate(availability):
        if not entry.get('enabled'):
            continue
        start, end = minutes(entry['start']), minutes(entry['end'])
        if start >= end:
            raise ValueError('Vaba aja lõpp peab olema algusest hilisem.')
        day = week_start + timedelta(days=offset)
        if day == today:
            start = max(start, next_quarter)
        if day >= today and end - start >= 15:
            yield day, start, end - (end - start) % 15


def _pending_tasks(tasks):
    """Kontrollib ülesannete andmeid ja jätab alles tegemata ülesanded.

    Args:
        tasks: Ülesannete nimekiri koos nende andmetega.

    Yields:
        Ülesande tähtaja, prioriteedi järjekorranumbri,
        ID ja kestus minutites.

    Raises:
        ValueError: Kui ülesannete andmed ei vasta nõuetele.
    """
    if not isinstance(tasks, list) or len(tasks) > 500:
        raise ValueError('Ülesandeid võib olla kuni 500.')
    for task in tasks:
        if task.get('done'):
            continue
        duration = float(task['hours']) * 60
        if not 15 <= duration <= 6000 or duration % 15:
            raise ValueError('Ajakulu peab olema 0,25–100 tundi, 15 minuti täpsusega.')
        deadline = date.fromisoformat(task['deadline'])
        priority = task['priority']
        if priority not in PRIORITIES:
            raise ValueError('Tundmatu prioriteet.')
        task_id = task['id']
        if not isinstance(task_id, str) or not task_id:
            raise ValueError('Ülesande ID puudub.')
        yield deadline, PRIORITIES.index(priority), task_id, int(duration)


def _schedule_task(slots, deadline, task_id, remaining, sessions):
    """Paigutab ülesande õppimiseks sobivatesse ajavahemikesse.

    Args:
        slots: Vabade ajavahemike järjekord.
        deadline: Ülesande tähtaeg.
        task_id: Ülesande kordumatu tunnus.
        remaining: Ülesande tegemiseks allesjäänud aeg minutites.
        sessions: Nimekiri koostatud õppimissessioonidest.

    Returns:
        Ülesande tegemiseks allesjäänud minutite arv.
    """
    while remaining and slots:
        day, start, end = slots[0]
        if day > deadline:
            break
        slots.popleft()
        duration = min(90, remaining, end - start)
        session_end = start + duration
        sessions.append({'taskId': task_id, 'date': day.isoformat(),
                         'start': clock(start), 'end': clock(session_end), 'minutes': duration})
        remaining -= duration
        next_start = session_end + 15
        if end - next_start >= 15:
            slots.appendleft((day, next_start, end))
    return remaining


def make_schedule(data):
    """Koostab ülesannete ja vaba aja põhjal nädala õppegraafiku.

    Args:
        data: Nädala, kuupäeva, kellaaja, ülesannete ja vaba aja andmed.

    Returns:
        Sõnastik planeeritud õppimissessioonide ja
        planeerimata jäänud ülesannetega.
    """
    week_start = date.fromisoformat(data['week'])
    today = date.fromisoformat(data['today'])
    now_minute = minutes(data['time'])
    slots = deque(_available_slots(data['availability'], week_start, today, now_minute))
    tasks = sorted(_pending_tasks(data['tasks']), key=lambda task: task[:3])
    sessions, unscheduled = [], []
    for deadline, _, task_id, duration in tasks:
        remaining = _schedule_task(slots, deadline, task_id, duration, sessions)
        if remaining:
            unscheduled.append({'taskId': task_id, 'minutes': remaining,
                                'reason': 'overdue' if deadline < today else 'capacity'})
    return {'sessions': sessions, 'unscheduled': unscheduled}


class Handler(SimpleHTTPRequestHandler):
    """Käsitleb failipäringut ja suunab vajadusel kasutaja avalehele.

    Kui päring on aadressile /simple, /simple/ või
    /simple/index.html, suunatakse kasutaja avalehele.
    Muudel juhtudel kasutatakse vanemklassi meetodit.
    """
    def send_head(self):
        if self.path.split('?', 1)[0] not in ('/simple', '/simple/', '/simple/index.html'):
            return super().send_head()
        self.send_response(302)
        self.send_header('Location', '/')
        self.send_header('Content-Length', '0')
        self.end_headers()

    def do_POST(self):
        """Töötleb veebilehelt saabunud POST-päringut.

        Kontrollib päringu aadressi ja sisestatud andmeid,
        koostab nende põhjal õppegraafiku ning saadab tulemuse
        veebilehele JSON-vormingus.
        """
        if self.path != '/api/schedule':
            self.send_error(404)
            return
        try:
            size = int(self.headers.get('Content-Length', '0'))
            if not 0 < size <= 1_000_000:
                raise ValueError('Päringu maht ei sobi.')
            result = make_schedule(json.loads(self.rfile.read(size)))
            self.respond(200, result)
        except (ValueError, KeyError, TypeError, AttributeError, OverflowError) as error:
            self.respond(400, {'error': str(error) or 'Kontrolli sisestatud andmeid.'})

    def respond(self, status, value):
        """Saadab veebilehele HTTP-vastuse JSON-vormingus.

        Args:
            status: HTTP-vastuse staatuskood.
            value: Andmed, mis teisendatakse JSON-vormingusse.
        """
        body = json.dumps(value, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)


if __name__ == '__main__':
    # Käivitab Plaaniku kohaliku veebiserveri.
    parser = argparse.ArgumentParser(description='Plaaniku kohalik veebiserver')
    parser.add_argument('--port', type=int, default=8000)
    args = parser.parse_args()
    handler = partial(Handler, directory=Path(__file__).resolve().with_name('static'))
    with ThreadingHTTPServer(('127.0.0.1', args.port), handler) as server:
        print(f'Plaanik töötab: http://127.0.0.1:{args.port} (sulgemiseks Ctrl+C)', flush=True)
        with suppress(KeyboardInterrupt):
            server.serve_forever()
