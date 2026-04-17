/**
 * Apple Reminders JXA Executor
 * Runs on the host (macOS) — executes JXA scripts via osascript
 * Called by the IPC watcher when container agents request Reminders operations
 */

import { execFile } from 'child_process';
import { logger } from './logger.js';

interface ReminderItem {
  name: string;
  body: string | null;
  due_date: string | null;
  list: string;
}

function runJxa(script: string, timeout = 30_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'osascript',
      ['-l', 'JavaScript', '-e', script],
      { timeout, maxBuffer: 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(`JXA error: ${stderr?.trim() || error.message}`));
        } else {
          resolve(stdout.trim());
        }
      },
    );
  });
}

async function listLists(): Promise<string[]> {
  const raw = await runJxa(`
const app = Application("Reminders");
JSON.stringify(app.lists.name());
`);
  return JSON.parse(raw);
}

async function createReminder(params: {
  list_name: string;
  title: string;
  body?: string;
  due_date?: string;
  tags?: string[];
}): Promise<string> {
  const lists = await listLists();
  if (!lists.includes(params.list_name)) {
    return JSON.stringify({
      error: `List "${params.list_name}" not found. Available: ${lists.join(', ')}`,
    });
  }

  let notes = params.body || '';
  if (params.tags?.length) {
    const tagLine = params.tags.join(' ');
    notes = notes ? `${notes}\n${tagLine}` : tagLine;
  }

  const props: Record<string, string> = { name: params.title };
  if (notes) props.body = notes;

  let dateJs = 'null';
  if (params.due_date) {
    const [y, m, d] = params.due_date.split('-').map(Number);
    dateJs = `new Date(${y}, ${m - 1}, ${d}, 9, 0, 0)`;
  }

  const script = `
const app = Application("Reminders");
const list = app.lists.byName(${JSON.stringify(params.list_name)});
const props = ${JSON.stringify(props)};
const rem = app.Reminder(props);
list.reminders.push(rem);
const dueDate = ${dateJs};
if (dueDate) {
  rem.dueDate = dueDate;
}
JSON.stringify({ success: true, title: ${JSON.stringify(params.title)}, list: ${JSON.stringify(params.list_name)} });
`;
  return runJxa(script);
}

async function readReminders(params: {
  list_name: string;
}): Promise<string> {
  const lists = await listLists();
  if (!lists.includes(params.list_name)) {
    return JSON.stringify({
      error: `List "${params.list_name}" not found. Available: ${lists.join(', ')}`,
    });
  }

  const script = `
const app = Application("Reminders");
const list = app.lists.byName(${JSON.stringify(params.list_name)});
const rems = list.reminders.whose({completed: false});
const names = rems.name();
const bodies = rems.body();
const dues = rems.dueDate();
JSON.stringify(names.map(function(n, i) {
  return {
    name: n,
    body: bodies[i] || null,
    due_date: dues[i] ? dues[i].toISOString().slice(0,10) : null,
    list: ${JSON.stringify(params.list_name)}
  };
}));
`;
  return runJxa(script);
}

async function readByDate(params: {
  filter: string;
}): Promise<string> {
  const today = new Date();
  let start: Date;
  let end: Date;

  if (params.filter === 'today') {
    start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    end = new Date(start.getTime() + 86400000);
  } else if (params.filter === 'this_week') {
    const dow = today.getDay();
    const daysSinceMonday = dow === 0 ? 6 : dow - 1;
    start = new Date(
      today.getFullYear(),
      today.getMonth(),
      today.getDate() - daysSinceMonday,
    );
    end = new Date(start.getTime() + 7 * 86400000);
  } else {
    return JSON.stringify({ error: `Unknown filter: ${params.filter}` });
  }

  // Read from all lists, filter by date in JS
  const lists = await listLists();
  const allItems: ReminderItem[] = [];

  for (const listName of lists) {
    const raw = await readReminders({ list_name: listName });
    try {
      const items: ReminderItem[] = JSON.parse(raw);
      if (Array.isArray(items)) {
        for (const item of items) {
          if (item.due_date) {
            const d = new Date(item.due_date + 'T00:00:00');
            if (d >= start && d < end) {
              allItems.push(item);
            }
          }
        }
      }
    } catch {
      // skip lists that error
    }
  }

  return JSON.stringify(allItems);
}

async function completeReminder(params: {
  list_name: string;
  reminder_name: string;
}): Promise<string> {
  const script = `
const app = Application("Reminders");
const list = app.lists.byName(${JSON.stringify(params.list_name)});
const rems = list.reminders.whose({name: ${JSON.stringify(params.reminder_name)}, completed: false})();
if (rems.length === 0) {
  JSON.stringify({ error: "Reminder not found" });
} else {
  rems[0].completed = true;
  JSON.stringify({ success: true, completed: ${JSON.stringify(params.reminder_name)} });
}
`;
  return runJxa(script);
}

export async function executeRemindersAction(
  action: string,
  params: Record<string, unknown>,
): Promise<string> {
  logger.debug({ action, params }, 'Executing Reminders action');

  try {
    switch (action) {
      case 'list_lists':
        return JSON.stringify(await listLists());

      case 'create_reminder':
        return await createReminder(
          params as Parameters<typeof createReminder>[0],
        );

      case 'read_reminders':
        return await readReminders(
          params as Parameters<typeof readReminders>[0],
        );

      case 'read_by_date':
        return await readByDate(params as Parameters<typeof readByDate>[0]);

      case 'complete_reminder':
        return await completeReminder(
          params as Parameters<typeof completeReminder>[0],
        );

      default:
        return JSON.stringify({ error: `Unknown action: ${action}` });
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error({ action, err: msg }, 'Reminders action failed');
    return JSON.stringify({ error: msg });
  }
}
