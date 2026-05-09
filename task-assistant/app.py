import os
import traceback
from pathlib import Path

from dotenv import load_dotenv
from slack_bolt import App
from slack_bolt.adapter.socket_mode import SocketModeHandler

import llm
import reminders

load_dotenv(Path(__file__).parent / ".env", override=True)

app = App(token=os.environ["SLACK_BOT_TOKEN"])
CHANNEL_ID = os.environ["TASK_CHANNEL_ID"]

LIST_ALIASES = {
    "Workdays": ["Square 1", "s1", "sq1"],
    "Non-workdays": ["Square 2", "s2", "sq2"],
    "Close-the-week": ["Square 3", "Close the week", "s3", "sq3"],
    "Relax": ["Square 4", "s4", "sq4"],
    "INBOX": [],
}


def format_reminder_line(r: dict) -> str:
    line = f"- {r['name']}"
    if r.get("due_date"):
        line += f" (due {r['due_date']})"
    return line


def handle_create(parsed: dict, say):
    try:
        msg = reminders.create_reminder(
            list_name=parsed["list_name"],
            title=parsed["title"],
            body=parsed.get("description"),
            due_date=parsed.get("due_date"),
            tags=parsed.get("tags", []),
        )
        say(msg)
    except ValueError as e:
        say(str(e))


def handle_read(parsed: dict, say):
    read_filter = parsed.get("read_filter", "")

    try:
        if read_filter in ("today", "this_week"):
            items = reminders.read_reminders_by_date(read_filter)
            if not items:
                label = "today" if read_filter == "today" else "this week"
                say(f"Nothing due {label}.")
                return
            label = "Due today" if read_filter == "today" else "Due this week"
            lines = [f"*{label}* ({len(items)}):"]
            for r in items:
                entry = f"- [{r['list']}] {r['name']}"
                if r.get("due_date"):
                    entry += f" (due {r['due_date']})"
                lines.append(entry)
            say("\n".join(lines))
        else:
            items = reminders.read_reminders(read_filter)
            if not items:
                say(f"No incomplete reminders in *{read_filter}*.")
                return
            lines = [f"*{read_filter}* ({len(items)} incomplete):"]
            lines.extend(format_reminder_line(r) for r in items)
            say("\n".join(lines))
    except ValueError as e:
        say(str(e))


def handle_list_available(say):
    available = reminders.get_list_names()
    lines = ["*Available lists:*"]
    for name in available:
        aliases = LIST_ALIASES.get(name, [])
        if aliases:
            lines.append(f"- {name} (aliases: {', '.join(aliases)})")
        else:
            lines.append(f"- {name}")
    say("\n".join(lines))


@app.event("message")
def handle_message(event, say):
    if event.get("channel") != CHANNEL_ID:
        return
    if event.get("bot_id") or event.get("subtype"):
        return

    text = event.get("text", "").strip()
    if not text:
        return

    try:
        available_lists = reminders.get_list_names()
        parsed = llm.parse_message(text, available_lists)

        intent = parsed.get("intent", "unknown")
        if intent == "create":
            handle_create(parsed, say)
        elif intent == "read":
            handle_read(parsed, say)
        elif intent == "list_available":
            handle_list_available(say)
        else:
            say("I didn't understand that. Try adding a task or asking to see a list.")
    except Exception:
        say(f"Something went wrong:\n```{traceback.format_exc()}```")


if __name__ == "__main__":
    print("Task assistant bot starting...")
    handler = SocketModeHandler(app, os.environ["SLACK_APP_TOKEN"])
    handler.start()
