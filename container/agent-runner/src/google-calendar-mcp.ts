/**
 * Google Calendar MCP Server for NanoClaw
 * Runs as a stdio MCP server inside the agent container.
 * Reads OAuth credentials from /workspace/group/.google-calendar/token.json
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { google } from 'googleapis';
import fs from 'fs';

const TOKEN_PATH = '/workspace/group/.google-calendar/token.json';

interface TokenData {
  client_id: string;
  client_secret: string;
  refresh_token: string;
}

function getCalendar() {
  const token: TokenData = JSON.parse(fs.readFileSync(TOKEN_PATH, 'utf-8'));
  const auth = new google.auth.OAuth2(token.client_id, token.client_secret);
  auth.setCredentials({ refresh_token: token.refresh_token });
  return google.calendar({ version: 'v3', auth });
}

const server = new McpServer({
  name: 'google-calendar',
  version: '1.0.0',
});

server.tool(
  'list_calendars',
  'List all Google Calendars the user has access to, including calendar IDs needed for other tools.',
  {},
  async () => {
    try {
      const calendar = getCalendar();
      const res = await calendar.calendarList.list();
      const calendars = (res.data.items || []).map((cal) => ({
        id: cal.id,
        summary: cal.summary,
        primary: cal.primary || false,
        backgroundColor: cal.backgroundColor,
        timeZone: cal.timeZone,
      }));
      return {
        content: [
          { type: 'text' as const, text: JSON.stringify(calendars, null, 2) },
        ],
      };
    } catch (err) {
      return {
        content: [
          {
            type: 'text' as const,
            text: `Error: ${err instanceof Error ? err.message : String(err)}`,
          },
        ],
        isError: true,
      };
    }
  },
);

server.tool(
  'list_events',
  'List events from a Google Calendar within a date range, ordered by start time.',
  {
    calendar_id: z
      .string()
      .describe(
        'Calendar ID — use "primary" for the main calendar, or an ID from list_calendars',
      ),
    time_min: z
      .string()
      .describe(
        'Start of range, RFC 3339 (e.g. 2024-04-05T00:00:00+02:00). Must include timezone offset.',
      ),
    time_max: z
      .string()
      .describe('End of range, RFC 3339. Must include timezone offset.'),
    max_results: z
      .number()
      .optional()
      .describe('Max events to return (default: 25)'),
  },
  async (args) => {
    try {
      const calendar = getCalendar();
      const res = await calendar.events.list({
        calendarId: args.calendar_id,
        timeMin: args.time_min,
        timeMax: args.time_max,
        maxResults: args.max_results ?? 25,
        singleEvents: true,
        orderBy: 'startTime',
      });
      const events = (res.data.items || []).map((event) => ({
        id: event.id,
        summary: event.summary,
        start: event.start,
        end: event.end,
        description: event.description,
        location: event.location,
        status: event.status,
        htmlLink: event.htmlLink,
        attendees: event.attendees?.map((a) => ({
          email: a.email,
          displayName: a.displayName,
          responseStatus: a.responseStatus,
        })),
      }));
      return {
        content: [
          { type: 'text' as const, text: JSON.stringify(events, null, 2) },
        ],
      };
    } catch (err) {
      return {
        content: [
          {
            type: 'text' as const,
            text: `Error: ${err instanceof Error ? err.message : String(err)}`,
          },
        ],
        isError: true,
      };
    }
  },
);

server.tool(
  'create_event',
  'Create a new event on a Google Calendar.',
  {
    calendar_id: z.string().describe('Calendar ID to create the event in'),
    summary: z.string().describe('Event title'),
    start: z
      .string()
      .describe(
        'Start time: RFC 3339 datetime with timezone (e.g. 2024-04-05T09:00:00+02:00) OR date-only for all-day events (e.g. 2024-04-05)',
      ),
    end: z
      .string()
      .describe(
        'End time: RFC 3339 datetime with timezone OR date-only. For all-day events, end date is exclusive (use the day after).',
      ),
    description: z.string().optional().describe('Event description or notes'),
    location: z.string().optional().describe('Event location or meeting URL'),
    attendees: z
      .array(z.string())
      .optional()
      .describe('List of attendee email addresses'),
    visibility: z
      .enum(['default', 'public', 'private', 'confidential'])
      .optional()
      .describe('Event visibility. "private" hides details from others (they only see "busy"). Default: "private".'),
  },
  async (args) => {
    try {
      const calendar = getCalendar();
      const isAllDay = /^\d{4}-\d{2}-\d{2}$/.test(args.start);
      const eventBody: Record<string, unknown> = {
        summary: args.summary,
        start: isAllDay ? { date: args.start } : { dateTime: args.start },
        end: isAllDay ? { date: args.end } : { dateTime: args.end },
        visibility: args.visibility ?? 'private',
      };
      if (args.description) eventBody.description = args.description;
      if (args.location) eventBody.location = args.location;
      if (args.attendees?.length) {
        eventBody.attendees = args.attendees.map((email) => ({ email }));
      }
      const res = await calendar.events.insert({
        calendarId: args.calendar_id,
        requestBody: eventBody,
      });
      return {
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify(
              {
                id: res.data.id,
                summary: res.data.summary,
                start: res.data.start,
                end: res.data.end,
                htmlLink: res.data.htmlLink,
              },
              null,
              2,
            ),
          },
        ],
      };
    } catch (err) {
      return {
        content: [
          {
            type: 'text' as const,
            text: `Error: ${err instanceof Error ? err.message : String(err)}`,
          },
        ],
        isError: true,
      };
    }
  },
);

server.tool(
  'update_event',
  'Update an existing calendar event. Only provided fields are changed; omitted fields are left as-is.',
  {
    calendar_id: z.string().describe('Calendar ID the event belongs to'),
    event_id: z
      .string()
      .describe('Event ID to update — get this from list_events'),
    summary: z.string().optional().describe('New event title'),
    start: z.string().optional().describe('New start time (RFC 3339 or date)'),
    end: z.string().optional().describe('New end time (RFC 3339 or date)'),
    description: z.string().optional().describe('New description'),
    location: z.string().optional().describe('New location'),
  },
  async (args) => {
    try {
      const calendar = getCalendar();
      const patch: Record<string, unknown> = {};
      if (args.summary !== undefined) patch.summary = args.summary;
      if (args.description !== undefined) patch.description = args.description;
      if (args.location !== undefined) patch.location = args.location;
      if (args.start !== undefined) {
        const isAllDay = /^\d{4}-\d{2}-\d{2}$/.test(args.start);
        patch.start = isAllDay
          ? { date: args.start }
          : { dateTime: args.start };
      }
      if (args.end !== undefined) {
        const isAllDay = /^\d{4}-\d{2}-\d{2}$/.test(args.end);
        patch.end = isAllDay ? { date: args.end } : { dateTime: args.end };
      }
      const res = await calendar.events.patch({
        calendarId: args.calendar_id,
        eventId: args.event_id,
        requestBody: patch,
      });
      return {
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify(
              {
                id: res.data.id,
                summary: res.data.summary,
                start: res.data.start,
                end: res.data.end,
                status: res.data.status,
                htmlLink: res.data.htmlLink,
              },
              null,
              2,
            ),
          },
        ],
      };
    } catch (err) {
      return {
        content: [
          {
            type: 'text' as const,
            text: `Error: ${err instanceof Error ? err.message : String(err)}`,
          },
        ],
        isError: true,
      };
    }
  },
);

server.tool(
  'delete_event',
  'Permanently delete (cancel) a calendar event.',
  {
    calendar_id: z
      .string()
      .describe('Calendar ID the event belongs to'),
    event_id: z
      .string()
      .describe('Event ID to delete — get this from list_events'),
  },
  async (args) => {
    try {
      const calendar = getCalendar();
      await calendar.events.delete({
        calendarId: args.calendar_id,
        eventId: args.event_id,
      });
      return {
        content: [
          {
            type: 'text' as const,
            text: `Event ${args.event_id} deleted successfully.`,
          },
        ],
      };
    } catch (err) {
      return {
        content: [
          {
            type: 'text' as const,
            text: `Error: ${err instanceof Error ? err.message : String(err)}`,
          },
        ],
        isError: true,
      };
    }
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
