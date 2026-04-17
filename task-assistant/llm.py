import json
from datetime import date, timedelta

import anthropic

from prompts import SYSTEM_PROMPT


def parse_message(user_text: str, available_lists: list[str]) -> dict:
    today = date.today()
    days_since_monday = today.weekday()
    monday = today - timedelta(days=days_since_monday)
    next_monday = monday + timedelta(days=7)
    end_of_week = monday + timedelta(days=6)
    end_of_next_week = next_monday + timedelta(days=6)

    prompt = SYSTEM_PROMPT.format(
        available_lists=", ".join(available_lists),
        today=today.isoformat(),
        weekday=today.strftime("%A"),
        tomorrow=(today + timedelta(days=1)).isoformat(),
        next_monday=next_monday.isoformat(),
        end_of_week=end_of_week.isoformat(),
        end_of_next_week=end_of_next_week.isoformat(),
    )

    client = anthropic.Anthropic()
    response = client.messages.create(
        model="claude-sonnet-4-20250514",
        max_tokens=500,
        temperature=0,
        system=prompt,
        messages=[{"role": "user", "content": user_text}],
    )

    text = response.content[0].text.strip()
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        return {"intent": "unknown"}
