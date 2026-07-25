# Roblox Discord `/runname` System

## What this version does

Command format:

```text
/runname serverid:342434 name:Blake Brown
```

The six-digit ID identifies one currently running Roblox server. The bot sends
the lookup to that exact server. The Roblox server searches its connected
players using the existing `FirstName` and `LastName` values.

The result contains:

- Character name
- Roblox username and UserId
- Wanted status and warrant value
- Active BOLO count
- Note count
- Recent BOLOs and notes
- `Set Note` and `Set BOLO` buttons

BOLO reasons require at least 20 characters. Notes require at least one
character.

## Files

- `DiscordRunNameBridge.server.lua`: put in `ServerScriptService`.
- `index.js`: Discord bot and HTTP API.
- `.env.example`: configuration template.
- `package.json`: Node dependencies.

## 1. Create the Discord application

1. Open the Discord Developer Portal.
2. Create a new application.
3. Open **Bot**, create the bot, and copy its token.
4. Open **OAuth2 > URL Generator**.
5. Select the `bot` and `applications.commands` scopes.
6. Give the bot at least **Send Messages**, **Embed Links**, and
   **Use Application Commands**.
7. Open the generated URL and invite it to your Discord server.
8. Copy:
   - Application ID into `DISCORD_CLIENT_ID`
   - Discord server/guild ID into `DISCORD_GUILD_ID`
   - Bot token into `DISCORD_TOKEN`

Never paste the bot token into Roblox or publish it.

## 2. Configure the bot

1. Install Node.js 22 or newer.
2. Place `index.js`, `package.json`, and `.env.example` in one folder.
3. Rename `.env.example` to `.env`.
4. Fill in the Discord values.
5. Generate one long random secret and place the same value in:
   - `.env` as `ROBLOX_API_SECRET`
   - Roblox script as `API_SECRET`
6. Run:

```bash
npm install
npm start
```

Guild commands normally register quickly. This code registers `/runname` only
in the guild identified by `DISCORD_GUILD_ID`, which is useful while testing.

## 3. Host the bot

The bot must be hosted on a public HTTPS service that keeps Node.js running.
Examples include Railway, Render, Fly.io, a VPS, or another Node host.

After deployment, copy the public HTTPS URL, for example:

```text
https://your-project.example.com
```

Set that as `API_BASE_URL` in `DiscordRunNameBridge.server.lua`. Do not include
a trailing slash.

This prototype keeps server registrations and pending commands in memory.
Use one running bot instance. Restarting the bot temporarily invalidates all
current six-digit server registrations; Roblox servers will need to register
again after they retry or restart. For a larger production system, replace the
in-memory Maps with Redis.

## 4. Install the Roblox script

1. Put `DiscordRunNameBridge.server.lua` in `ServerScriptService`.
2. Edit:
   - `API_BASE_URL`
   - `API_SECRET`
3. In Roblox Studio, open **Game Settings > Security**.
4. Enable **Allow HTTP Requests**.
5. Publish the experience.

The public six-digit ID is stored at:

```text
ServerStorage.DiscordServerId
```

It is also printed in the server output.

## 5. Display the server ID in your game

Your UI should receive it from a server Script through a RemoteFunction or
RemoteEvent. Do not move the API secret to ReplicatedStorage or a LocalScript.

A basic server RemoteFunction example:

```lua
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local ServerStorage = game:GetService("ServerStorage")

local getServerId = Instance.new("RemoteFunction")
getServerId.Name = "GetDiscordServerId"
getServerId.Parent = ReplicatedStorage

getServerId.OnServerInvoke = function()
	return ServerStorage:WaitForChild("DiscordServerId").Value
end
```

A LocalScript can then call the RemoteFunction and put the returned six-digit
value into a TextLabel.

## Security notes

- Never put the Discord token in Roblox.
- Never put the shared API secret in a LocalScript or ReplicatedStorage.
- Restrict `/runname` to a staff Discord role using `STAFF_ROLE_ID`.
- Use HTTPS only.
- Rotate both secrets immediately if they are exposed.
- Notes and BOLOs are persisted in `DiscordCharacterRecords_v1`.
- A target must still be connected to that exact server when a note or BOLO is
  submitted.
