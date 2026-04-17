/**
 * One-time Google Calendar OAuth setup for NanoClaw.
 * Saves credentials to groups/slack_main/.google-calendar/token.json
 *
 * Usage: npx tsx scripts/setup-google-calendar.ts
 *
 * Prerequisites:
 *   1. Go to https://console.cloud.google.com/apis/credentials
 *   2. Enable the Google Calendar API for your project
 *   3. Create an OAuth 2.0 Client ID (type: Desktop app)
 *   4. Copy the Client ID and Client Secret
 *
 * No redirect URI configuration needed — Google allows localhost
 * redirects for Desktop app OAuth clients automatically.
 */

import * as readline from 'readline/promises';
import { createServer } from 'http';
import { URL } from 'url';
import * as https from 'https';
import * as fs from 'fs';
import * as path from 'path';
import { exec } from 'child_process';

const SCOPES = 'https://www.googleapis.com/auth/calendar';
const TOKEN_DIR = path.join(process.cwd(), 'groups/slack_main/.google-calendar');
const TOKEN_PATH = path.join(TOKEN_DIR, 'token.json');

function openBrowser(url: string) {
  const cmd =
    process.platform === 'darwin'
      ? `open "${url}"`
      : `xdg-open "${url}" 2>/dev/null || true`;
  exec(cmd);
}

/**
 * Starts a local HTTP server on a random available port,
 * builds the OAuth URL with that port as redirect_uri,
 * opens the browser, and waits for Google to redirect back.
 */
function captureAuthCode(
  clientId: string,
): Promise<{ code: string; redirectUri: string }> {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      if (!req.url) return;
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      const parsed = new URL(req.url, `http://localhost:${port}`);
      const code = parsed.searchParams.get('code');
      const error = parsed.searchParams.get('error');

      if (code) {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(
          '<html><body style="font-family:sans-serif;padding:2rem"><h2>Authorization successful</h2><p>You can close this tab and return to the terminal.</p></body></html>',
        );
        server.close();
        resolve({ code, redirectUri: `http://localhost:${port}` });
      } else {
        res.writeHead(400, { 'Content-Type': 'text/html' });
        res.end(
          `<html><body style="font-family:sans-serif;padding:2rem"><h2>Authorization failed</h2><p>${error || 'Unknown error'}</p></body></html>`,
        );
        server.close();
        reject(new Error(`OAuth error: ${error}`));
      }
    });

    // Listen on port 0 = OS picks an available port
    server.listen(0, () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      const redirectUri = `http://localhost:${port}`;

      const authUrl =
        `https://accounts.google.com/o/oauth2/v2/auth` +
        `?client_id=${encodeURIComponent(clientId)}` +
        `&redirect_uri=${encodeURIComponent(redirectUri)}` +
        `&response_type=code` +
        `&scope=${encodeURIComponent(SCOPES)}` +
        `&access_type=offline` +
        `&prompt=consent`;

      console.log(`\nOpening browser for Google authorization...`);
      console.log(`\nIf the browser does not open, visit this URL manually:\n`);
      console.log(authUrl);
      console.log('');
      openBrowser(authUrl);
    });

    server.on('error', reject);

    setTimeout(
      () => {
        server.close();
        reject(new Error('Authorization timed out after 5 minutes.'));
      },
      5 * 60 * 1000,
    );
  });
}

function exchangeCodeForToken(
  code: string,
  clientId: string,
  clientSecret: string,
  redirectUri: string,
): Promise<{ refresh_token: string }> {
  return new Promise((resolve, reject) => {
    const body = new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    }).toString();

    const options: https.RequestOptions = {
      hostname: 'oauth2.googleapis.com',
      path: '/token',
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': Buffer.byteLength(body),
      },
    };

    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', (chunk: Buffer) => (data += chunk.toString()));
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          if (parsed.error) {
            reject(
              new Error(
                `Token exchange failed: ${parsed.error_description || parsed.error}`,
              ),
            );
          } else if (!parsed.refresh_token) {
            reject(
              new Error(
                'No refresh_token in response. Make sure you set access_type=offline and prompt=consent.',
              ),
            );
          } else {
            resolve(parsed as { refresh_token: string });
          }
        } catch {
          reject(new Error(`Could not parse token response: ${data}`));
        }
      });
    });

    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

async function main() {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  console.log('');
  console.log('Google Calendar Setup for NanoClaw');
  console.log('====================================');
  console.log('');
  console.log('Before continuing, make sure you have:');
  console.log(
    '  1. Enabled the Google Calendar API in your Google Cloud project',
  );
  console.log(
    '     https://console.cloud.google.com/apis/library/calendar-json.googleapis.com',
  );
  console.log(
    '  2. Created an OAuth 2.0 Client ID (Application type: Desktop app)',
  );
  console.log('     https://console.cloud.google.com/apis/credentials');
  console.log('');

  const clientId = (await rl.question('Paste your Client ID: ')).trim();
  const clientSecret = (await rl.question('Paste your Client Secret: ')).trim();
  rl.close();

  if (!clientId || !clientSecret) {
    console.error('Client ID and Client Secret are required.');
    process.exit(1);
  }

  const { code, redirectUri } = await captureAuthCode(clientId);

  console.log('Authorization code received. Exchanging for tokens...');

  const tokens = await exchangeCodeForToken(
    code,
    clientId,
    clientSecret,
    redirectUri,
  );

  const tokenData = {
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: tokens.refresh_token,
  };

  fs.mkdirSync(TOKEN_DIR, { recursive: true });
  fs.writeFileSync(TOKEN_PATH, JSON.stringify(tokenData, null, 2));

  console.log('');
  console.log(`Token saved to ${TOKEN_PATH}`);
  console.log('');
  console.log('Next steps:');
  console.log('  1. Rebuild the container:   ./container/build.sh');
  console.log(
    '  2. Restart NanoClaw:        launchctl kickstart -k gui/$(id -u)/com.nanoclaw',
  );
  console.log('');
  console.log(
    'Andy will then have access to Google Calendar tools in Slack.',
  );
}

main().catch((err) => {
  console.error('\nError:', err.message);
  process.exit(1);
});
