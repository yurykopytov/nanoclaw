from __future__ import annotations

import json
import subprocess
from datetime import date, timedelta
from typing import Optional, List


def _run_jxa(script: str, timeout: int = 30) -> str:
    result = subprocess.run(
        ["osascript", "-l", "JavaScript", "-e", script],
        capture_output=True, text=True, timeout=timeout,
    )
    if result.returncode != 0:
        raise RuntimeError(f"JXA error: {result.stderr.strip()}")
    return result.stdout.strip()


def get_list_names() -> list:
    raw = _run_jxa("""
const app = Application("Reminders");
JSON.stringify(app.lists.name());
""")
    return json.loads(raw)


def create_reminder(
    list_name: str,
    title: str,
    body: Optional[str] = None,
    due_date: Optional[str] = None,
    tags: Optional[List[str]] = None,
) -> str:
    available = get_list_names()
    if list_name not in available:
        raise ValueError(
            f'List "{list_name}" not found. Available: {", ".join(available)}'
        )

    notes = body or ""
    if tags:
        tag_line = " ".join(tags)
        notes = (notes + "\n" + tag_line).strip() if notes else tag_line

    props = {"name": title}
    if notes:
        props["body"] = notes

    props_json = json.dumps(props)

    if due_date:
        d = date.fromisoformat(due_date)
        date_js = f"new Date({d.year}, {d.month - 1}, {d.day}, 9, 0, 0)"
    else:
        date_js = "null"

    script = f"""
const app = Application("Reminders");
const list = app.lists.byName({json.dumps(list_name)});
const props = {props_json};
const rem = app.Reminder(props);
list.reminders.push(rem);
const dueDate = {date_js};
if (dueDate) {{
    rem.dueDate = dueDate;
}}
"ok";
"""
    _run_jxa(script)

    parts = [f"*{title}*"]
    if due_date:
        parts.append(f"Due: {due_date}")
    if tags:
        parts.append(" ".join(tags))
    return f"Created in *{list_name}*: {' | '.join(parts)}"


def read_reminders(list_name: str) -> list:
    available = get_list_names()
    if list_name not in available:
        raise ValueError(
            f'List "{list_name}" not found. Available: {", ".join(available)}'
        )

    script = f"""
const app = Application("Reminders");
const list = app.lists.byName({json.dumps(list_name)});
const rems = list.reminders.whose({{completed: false}});
const names = rems.name();
const bodies = rems.body();
const dues = rems.dueDate();
JSON.stringify(names.map(function(n, i) {{
    return {{
        name: n,
        body: bodies[i] || null,
        due_date: dues[i] ? dues[i].toISOString().slice(0,10) : null,
        list: {json.dumps(list_name)}
    }};
}}));
"""
    raw = _run_jxa(script)
    return json.loads(raw) if raw else []


def read_reminders_by_date(filter_type: str) -> list:
    today = date.today()

    if filter_type == "today":
        start = today
        end = today + timedelta(days=1)
    elif filter_type == "this_week":
        days_since_monday = today.weekday()
        start = today - timedelta(days=days_since_monday)
        end = start + timedelta(days=7)
    else:
        raise ValueError(f"Unknown filter: {filter_type}")

    list_names = get_list_names()
    all_results = []
    for ln in list_names:
        items = read_reminders(ln)
        for r in items:
            if r["due_date"]:
                d = date.fromisoformat(r["due_date"])
                if start <= d < end:
                    all_results.append(r)
    return all_results
