# Migrate NanoClaw to Hetzner Cloud

**Goal:** Move NanoClaw from this Mac to a Hetzner Cloud VM so it stays online 24/7 — no more lost messages when the laptop sleeps.

---

## Why Hetzner

| Option | Cost/mo | Reliability | Setup |
|--------|---------|-------------|-------|
| Mac (current) | $0 + battery wear | ❌ Sleeps | Done |
| Old laptop at home | ~$5–10 in electricity | ⚠️ Home internet | Annoying |
| Raspberry Pi | ~$80 one-time | ⚠️ Home internet | Hardware setup |
| DigitalOcean 4GB | ~$24 | ✅ | Easy |
| **Hetzner CX22** | **~$5** | **✅** | **Easy** |
| Oracle Free Tier | $0 | ✅ but flaky signup | ARM gotchas |

**Hetzner CX22**: 2 vCPU, 4 GB RAM, 40 GB SSD, EU-based, ~€4.51/mo (~$5). Same specs as DigitalOcean's $24 droplet. Zero maintenance.

---

## What we're moving

- NanoClaw service (Node.js)
- Agent container image (Docker)
- SQLite database (`store/messages.db`)
- Group folders (`groups/`)
- Credentials (`.env`)
- Google Calendar OAuth token (`groups/slack_main/.google-calendar/token.json`)

## What changes

- macOS `launchd` → Linux `systemd`
- Sleep/wake hook (`~/.wakeup`) → no longer needed
- Apple Reminders integration → won't work on Linux (Linux has no Apple Reminders DB)
- Everything else works identically

---

## Migration steps

### 1. Sign up & create a server

1. Sign up at https://www.hetzner.com/cloud
2. **New project** → name it "nanoclaw"
3. **Add Server**:
   - Location: Falkenstein or Helsinki (closest to you in Berlin)
   - Image: **Ubuntu 24.04**
   - Type: **CX22** (Shared vCPU, 2 vCPU, 4 GB RAM)
   - SSH keys: Add your public key (`cat ~/.ssh/id_ed25519.pub` on your Mac — copy and paste)
   - Name: `nanoclaw`
4. Click **Create & Buy now**. You'll get a public IP — save it.

### 2. Initial server setup

SSH in:
```bash
ssh root@<your-server-ip>
```

Install dependencies:
```bash
apt update && apt upgrade -y
apt install -y git curl build-essential ca-certificates gnupg

# Node.js 22
curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
apt install -y nodejs

# Docker
install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo $VERSION_CODENAME) stable" > /etc/apt/sources.list.d/docker.list
apt update
apt install -y docker-ce docker-ce-cli containerd.io

# Create unprivileged user
useradd -m -s /bin/bash nanoclaw
usermod -aG docker nanoclaw

# Enable lingering so systemd --user services run without login
loginctl enable-linger nanoclaw

# Copy your SSH key for the new user
mkdir -p /home/nanoclaw/.ssh
cp ~/.ssh/authorized_keys /home/nanoclaw/.ssh/
chown -R nanoclaw:nanoclaw /home/nanoclaw/.ssh
chmod 700 /home/nanoclaw/.ssh
chmod 600 /home/nanoclaw/.ssh/authorized_keys
```

### 3. Transfer NanoClaw from this Mac

**On the Mac**, stop the service first:
```bash
launchctl unload ~/Library/LaunchAgents/com.nanoclaw.plist
```

Copy the data:
```bash
cd /Users/yi
tar czf nanoclaw-data.tar.gz \
  nanoclaw/.env \
  nanoclaw/store \
  nanoclaw/groups
scp nanoclaw-data.tar.gz nanoclaw@<your-server-ip>:/home/nanoclaw/
```

### 4. Set up NanoClaw on the server

SSH as the `nanoclaw` user:
```bash
ssh nanoclaw@<your-server-ip>
```

Clone and restore:
```bash
cd ~
git clone https://github.com/yurykopytov/nanoclaw.git
cd nanoclaw
git checkout feat/google-calendar-slack-threads  # or whatever branch you're on

# Restore data
tar xzf ~/nanoclaw-data.tar.gz --strip-components=1
rm ~/nanoclaw-data.tar.gz

# Install host dependencies
npm install
npm run build

# Build the agent container
./container/build.sh
```

### 5. Create a systemd user service

Create `~/.config/systemd/user/nanoclaw.service`:
```ini
[Unit]
Description=NanoClaw personal assistant
After=network-online.target docker.service
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=/home/nanoclaw/nanoclaw
ExecStart=/usr/bin/node /home/nanoclaw/nanoclaw/dist/index.js
Restart=always
RestartSec=5
StandardOutput=append:/home/nanoclaw/nanoclaw/logs/nanoclaw.log
StandardError=append:/home/nanoclaw/nanoclaw/logs/nanoclaw.error.log

[Install]
WantedBy=default.target
```

Enable and start:
```bash
mkdir -p ~/nanoclaw/logs ~/.config/systemd/user
# (paste the unit file above)
systemctl --user daemon-reload
systemctl --user enable nanoclaw
systemctl --user start nanoclaw
systemctl --user status nanoclaw
```

### 6. Verify

```bash
# Should show "running"
systemctl --user status nanoclaw

# Should show "Connected to Slack"
tail -20 ~/nanoclaw/logs/nanoclaw.log
```

Send a test message to Andy in Slack from your phone. Confirm response.

### 7. Decommission the Mac

```bash
# On Mac
launchctl unload ~/Library/LaunchAgents/com.nanoclaw.plist
brew services stop sleepwatcher
rm ~/.wakeup
```

---

## Action point for Claude Code on the new server

Once you SSH into the server, open Claude Code and paste this prompt:

```
I just migrated NanoClaw to this Hetzner server from my Mac. The service is
running via systemd user unit at ~/.config/systemd/user/nanoclaw.service.

Please:
1. Verify the service is healthy: `systemctl --user status nanoclaw`
2. Confirm Slack is connected by checking ~/nanoclaw/logs/nanoclaw.log for
   "Connected to Slack"
3. Confirm Google Calendar is working by listing recent agent containers and
   checking ~/nanoclaw/groups/slack_main/.google-calendar/token.json exists
4. Test that messages flow end-to-end (I'll send one from Slack)
5. Set up a basic firewall: `sudo ufw allow OpenSSH && sudo ufw enable`
6. Set up automatic security updates:
   `sudo apt install unattended-upgrades && sudo dpkg-reconfigure --priority=low unattended-upgrades`

Then report status.
```

---

## Rollback

If anything goes wrong, the Mac is untouched. Just:
```bash
# On Mac
launchctl load ~/Library/LaunchAgents/com.nanoclaw.plist
```

Your data is still there — the migration only copied it, didn't move it.

---

## Costs summary

- **Hetzner CX22**: ~€4.51/month (~$5)
- **Total monthly**: $5
- **Annual**: ~$60

For a 24/7 personal calendar assistant, that's the cheapest reliable option.
