/**
 * Apple Reminders MCP Server for NanoClaw
 * Runs as a stdio MCP server inside the agent container.
 * Communicates with the host via IPC files (container can't run osascript directly).
 *
 * Protocol:
 *   Container writes {uuid}.request.json to /workspace/ipc/reminders/
 *   Host processes it, writes {uuid}.result.json
 *   Container polls for result file
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';

const IPC_REMINDERS_DIR = '/workspace/ipc/reminders';
const POLL_MS = 200;
const TIMEOUT_MS = 15_000;

async function ipcCall(
  action: string,
  params: Record<string, unknown>,
): Promise<string> {
  const id = randomUUID();
  const requestPath = path.join(IPC_REMINDERS_DIR, `${id}.request.json`);
  const resultPath = path.join(IPC_REMINDERS_DIR, `${id}.result.json`);

  fs.mkdirSync(IPC_REMINDERS_DIR, { recursive: true });
  fs.writeFileSync(requestPath, JSON.stringify({ action, params }));

  // Poll for result
  const deadline = Date.now() + TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (fs.existsSync(resultPath)) {
      const result = fs.readFileSync(resultPath, 'utf-8');
      fs.unlinkSync(resultPath);
      return result;
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }

  // Cleanup request if still there
  try {
    fs.unlinkSync(requestPath);
  } catch {}

  return JSON.stringify({ error: 'Timeout waiting for host response' });
}

function mcpResult(text: string, isError = false) {
  return {
    content: [{ type: 'text' as const, text }],
    ...(isError ? { isError: true } : {}),
  };
}

const server = new McpServer({
  name: 'apple-reminders',
  version: '1.0.0',
});

server.tool(
  'list_lists',
  'List all available Apple Reminders lists.',
  {},
  async () => {
    const result = await ipcCall('list_lists', {});
    return mcpResult(result);
  },
);

server.tool(
  'create_reminder',
  'Create a new reminder in Apple Reminders.',
  {
    list_name: z
      .string()
      .describe(
        'Target list name (e.g. "Workdays", "Relax", "INBOX"). Default: "Workdays"',
      ),
    title: z
      .string()
      .describe('Reminder title — concise, verb-first, max 10 words'),
    body: z
      .string()
      .optional()
      .describe(
        'Additional details for the notes field. Omit if the message is short enough that the title captures everything.',
      ),
    due_date: z
      .string()
      .optional()
      .describe(
        'Due date in YYYY-MM-DD format. Only set if the user mentions a date.',
      ),
    tags: z
      .array(z.string())
      .optional()
      .describe(
        'Tags from explicit #hashtags in the user message. Never auto-generate tags.',
      ),
  },
  async (args) => {
    const result = await ipcCall('create_reminder', args);
    try {
      const parsed = JSON.parse(result);
      if (parsed.error) return mcpResult(parsed.error, true);
    } catch {}
    return mcpResult(result);
  },
);

server.tool(
  'read_reminders',
  'Read incomplete reminders from a specific list.',
  {
    list_name: z.string().describe('List name to read from'),
  },
  async (args) => {
    const result = await ipcCall('read_reminders', args);
    return mcpResult(result);
  },
);

server.tool(
  'read_by_date',
  'Read incomplete reminders due today or this week, across all lists.',
  {
    filter: z
      .enum(['today', 'this_week'])
      .describe('"today" for reminders due today, "this_week" for Mon-Sun'),
  },
  async (args) => {
    const result = await ipcCall('read_by_date', args);
    return mcpResult(result);
  },
);

server.tool(
  'complete_reminder',
  'Mark a reminder as completed.',
  {
    list_name: z.string().describe('List the reminder is in'),
    reminder_name: z
      .string()
      .describe('Exact name of the reminder to complete'),
  },
  async (args) => {
    const result = await ipcCall('complete_reminder', args);
    try {
      const parsed = JSON.parse(result);
      if (parsed.error) return mcpResult(parsed.error, true);
    } catch {}
    return mcpResult(result);
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
