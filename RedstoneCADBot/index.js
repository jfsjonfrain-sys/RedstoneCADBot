// index.js
// Discord bot + HTTP bridge for the Roblox /runname system.
//
// Node.js 22+ recommended.
// Install with: npm install
// Start with: npm start

require("dotenv").config();

const crypto = require("node:crypto");
const express = require("express");
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  Client,
  EmbedBuilder,
  Events,
  GatewayIntentBits,
  ModalBuilder,
  PermissionFlagsBits,
  REST,
  Routes,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require("discord.js");

const requiredEnvironment = [
  "DISCORD_TOKEN",
  "DISCORD_CLIENT_ID",
  "DISCORD_GUILD_ID",
  "ROBLOX_API_SECRET",
];

for (const name of requiredEnvironment) {
  if (!process.env[name]) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
}

const PORT = Number(process.env.PORT || 3000);
const COMMAND_TIMEOUT_MS = 20_000;
const SERVER_STALE_MS = 60_000;
const RECORD_CACHE_MS = 15 * 60_000;

const app = express();
app.use(express.json({ limit: "100kb" }));

const client = new Client({
  intents: [GatewayIntentBits.Guilds],
});

// Prototype in-memory queues.
// A production deployment with multiple bot instances should replace these
// Maps with Redis or a database.
const servers = new Map();
const pendingResults = new Map();
const recordCache = new Map();

function now() {
  return Date.now();
}

function makeId() {
  return crypto.randomUUID();
}

function cleanText(value, maxLength = 1000) {
  return String(value ?? "").trim().slice(0, maxLength);
}

function authorizedApiRequest(req, res, next) {
  const supplied = req.get("authorization");
  const expected = `Bearer ${process.env.ROBLOX_API_SECRET}`;

  if (
    !supplied ||
    supplied.length !== expected.length ||
    !crypto.timingSafeEqual(
      Buffer.from(supplied),
      Buffer.from(expected),
    )
  ) {
    return res.status(401).json({ error: "Unauthorized." });
  }

  next();
}

function getActiveServer(serverId) {
  const server = servers.get(serverId);

  if (!server) {
    return null;
  }

  if (now() - server.lastSeen > SERVER_STALE_MS) {
    servers.delete(serverId);
    return null;
  }

  return server;
}

function memberCanUse(interaction) {
  const roleId = process.env.STAFF_ROLE_ID;

  if (roleId && interaction.member?.roles?.cache) {
    return interaction.member.roles.cache.has(roleId);
  }

  return interaction.memberPermissions?.has(
    PermissionFlagsBits.ManageGuild,
  ) ?? false;
}

function compactEntries(entries, activeOnly = false) {
  if (!Array.isArray(entries) || entries.length === 0) {
    return "None";
  }

  const filtered = activeOnly
    ? entries.filter((entry) => entry.Active !== false)
    : entries;

  if (filtered.length === 0) {
    return "None";
  }

  return filtered
    .slice(-5)
    .reverse()
    .map((entry, index) => {
      const reason = cleanText(entry.Reason, 180);
      const officer = cleanText(
        entry.OfficerDiscordName || "Unknown",
        50,
      );
      const timestamp = Number(entry.Timestamp || 0);
      const dateText = timestamp
        ? `<t:${timestamp}:f>`
        : "Unknown date";

      return `${index + 1}. ${reason}\nBy ${officer} • ${dateText}`;
    })
    .join("\n\n")
    .slice(0, 1024);
}

function playerEmbed(serverId, player) {
  return new EmbedBuilder()
    .setTitle(player.characterName)
    .setDescription(`Live result from server \`${serverId}\``)
    .addFields(
      {
        name: "Roblox Username",
        value: `\`${player.username}\``,
        inline: true,
      },
      {
        name: "Roblox User ID",
        value: `\`${player.userId}\``,
        inline: true,
      },
      {
        name: "Wanted Status",
        value: cleanText(player.wantedStatus || "None", 100),
        inline: true,
      },
      {
        name: "Active BOLOs",
        value: String(player.boloCount || 0),
        inline: true,
      },
      {
        name: "Notes",
        value: String(player.noteCount || 0),
        inline: true,
      },
      {
        name: "Warrant",
        value: player.warrant ? "Yes" : "No",
        inline: true,
      },
      {
        name: "Recent BOLOs",
        value: compactEntries(player.bolos, true),
        inline: false,
      },
      {
        name: "Recent Notes",
        value: compactEntries(player.notes, false),
        inline: false,
      },
    )
    .setFooter({
      text: "Buttons only work while the target remains in this server.",
    });
}

function playerButtons(cacheId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`runname_note:${cacheId}`)
      .setLabel("Set Note")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`runname_bolo:${cacheId}`)
      .setLabel("Set BOLO")
      .setStyle(ButtonStyle.Danger),
  );
}

function storeRecordTarget(serverId, player) {
  const cacheId = makeId();

  recordCache.set(cacheId, {
    serverId,
    userId: String(player.userId),
    characterName: player.characterName,
    expiresAt: now() + RECORD_CACHE_MS,
  });

  return cacheId;
}

function getRecordTarget(cacheId) {
  const target = recordCache.get(cacheId);

  if (!target) {
    return null;
  }

  if (target.expiresAt < now()) {
    recordCache.delete(cacheId);
    return null;
  }

  return target;
}

async function sendServerCommand(serverId, command) {
  const server = getActiveServer(serverId);

  if (!server) {
    throw new Error(
      "That server ID is not registered or has gone offline.",
    );
  }

  const commandId = makeId();
  const queuedCommand = {
    id: commandId,
    ...command,
    createdAt: now(),
  };

  server.commands.push(queuedCommand);

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      pendingResults.delete(commandId);
      reject(
        new Error(
          "The Roblox server did not respond before the request timed out.",
        ),
      );
    }, COMMAND_TIMEOUT_MS);

    pendingResults.set(commandId, {
      resolve,
      reject,
      timeout,
      serverId,
    });
  });
}

setInterval(() => {
  const current = now();

  for (const [serverId, server] of servers) {
    if (current - server.lastSeen > SERVER_STALE_MS) {
      servers.delete(serverId);
    }
  }

  for (const [cacheId, target] of recordCache) {
    if (target.expiresAt < current) {
      recordCache.delete(cacheId);
    }
  }
}, 30_000).unref();

app.get("/", (_req, res) => {
  res.json({
    ok: true,
    service: "Roblox Discord RunName Bridge",
  });
});

app.use("/api", authorizedApiRequest);

app.post("/api/servers/register", (req, res) => {
  const serverId = cleanText(req.body.serverId, 6);
  const jobId = cleanText(req.body.jobId, 100);

  if (!/^\d{6}$/.test(serverId) || !jobId) {
    return res.status(400).json({
      error: "A six-digit serverId and jobId are required.",
    });
  }

  const existing = getActiveServer(serverId);

  if (existing && existing.jobId !== jobId) {
    return res.status(409).json({
      error: "That server ID is already active.",
    });
  }

  servers.set(serverId, {
    serverId,
    jobId,
    placeId: cleanText(req.body.placeId, 30),
    playerCount: Number(req.body.playerCount || 0),
    lastSeen: now(),
    commands: existing?.commands || [],
  });

  return res.json({ ok: true, serverId });
});

app.post("/api/servers/:serverId/heartbeat", (req, res) => {
  const server = servers.get(req.params.serverId);

  if (!server || server.jobId !== cleanText(req.body.jobId, 100)) {
    return res.status(404).json({
      error: "Server registration not found.",
    });
  }

  server.lastSeen = now();
  server.playerCount = Number(req.body.playerCount || 0);
  server.placeId = cleanText(req.body.placeId, 30);

  return res.json({ ok: true });
});

app.get("/api/servers/:serverId/commands", (req, res) => {
  const server = getActiveServer(req.params.serverId);

  if (!server) {
    return res.status(404).json({
      error: "Server registration not found.",
    });
  }

  server.lastSeen = now();

  const commands = server.commands.splice(0, 10);
  return res.json({ ok: true, commands });
});

app.post(
  "/api/servers/:serverId/commands/:commandId/result",
  (req, res) => {
    const pending = pendingResults.get(req.params.commandId);

    if (!pending || pending.serverId !== req.params.serverId) {
      return res.status(404).json({
        error: "Pending command not found.",
      });
    }

    clearTimeout(pending.timeout);
    pendingResults.delete(req.params.commandId);
    pending.resolve(req.body);

    return res.json({ ok: true });
  },
);

app.post("/api/servers/:serverId/shutdown", (req, res) => {
  const server = servers.get(req.params.serverId);

  if (server && server.jobId === cleanText(req.body.jobId, 100)) {
    servers.delete(req.params.serverId);
  }

  return res.json({ ok: true });
});

const slashCommands = [
  new SlashCommandBuilder()
    .setName("runname")
    .setDescription("Run an in-game character name in a Roblox server.")
    .addStringOption((option) =>
      option
        .setName("serverid")
        .setDescription("The six-digit in-game server ID.")
        .setRequired(true)
        .setMinLength(6)
        .setMaxLength(6),
    )
    .addStringOption((option) =>
      option
        .setName("name")
        .setDescription("The complete in-game first and last name.")
        .setRequired(true)
        .setMinLength(3)
        .setMaxLength(50),
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
].map((command) => command.toJSON());

async function registerSlashCommands() {
  const rest = new REST({ version: "10" }).setToken(
    process.env.DISCORD_TOKEN,
  );

  await rest.put(
    Routes.applicationGuildCommands(
      process.env.DISCORD_CLIENT_ID,
      process.env.DISCORD_GUILD_ID,
    ),
    { body: slashCommands },
  );

  console.log("Registered /runname.");
}

client.once(Events.ClientReady, (readyClient) => {
  console.log(`Discord bot logged in as ${readyClient.user.tag}.`);
});

client.on(Events.InteractionCreate, async (interaction) => {
  try {
    if (!interaction.isCommand() &&
        !interaction.isButton() &&
        !interaction.isModalSubmit()) {
      return;
    }

    if (!memberCanUse(interaction)) {
      await interaction.reply({
        content: "You do not have permission to use this system.",
        ephemeral: true,
      });
      return;
    }

    if (
      interaction.isChatInputCommand() &&
      interaction.commandName === "runname"
    ) {
      const serverId = interaction.options
        .getString("serverid", true)
        .trim();

      const name = interaction.options
        .getString("name", true)
        .trim();

      if (!/^\d{6}$/.test(serverId)) {
        await interaction.reply({
          content: "The server ID must contain exactly six digits.",
          ephemeral: true,
        });
        return;
      }

      await interaction.deferReply();

      const result = await sendServerCommand(serverId, {
        type: "lookup",
        name,
        actorId: interaction.user.id,
        actorName: interaction.user.tag,
      });

      if (!result?.ok || !result.player) {
        await interaction.editReply({
          content: result?.error || "The player was not found.",
        });
        return;
      }

      const cacheId = storeRecordTarget(serverId, result.player);

      await interaction.editReply({
        embeds: [playerEmbed(serverId, result.player)],
        components: [playerButtons(cacheId)],
      });

      return;
    }

    if (interaction.isButton()) {
      const [action, cacheId] = interaction.customId.split(":");
      const target = getRecordTarget(cacheId);

      if (!target) {
        await interaction.reply({
          content:
            "This result expired. Run `/runname` again.",
          ephemeral: true,
        });
        return;
      }

      const isBolo = action === "runname_bolo";
      const isNote = action === "runname_note";

      if (!isBolo && !isNote) {
        return;
      }

      const modal = new ModalBuilder()
        .setCustomId(
          `${isBolo ? "runname_bolo_modal" : "runname_note_modal"}:${cacheId}`,
        )
        .setTitle(
          `${isBolo ? "Set BOLO" : "Set Note"} — ${
            target.characterName
          }`.slice(0, 45),
        );

      const input = new TextInputBuilder()
        .setCustomId("reason")
        .setLabel(isBolo ? "BOLO reason" : "Note")
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(true)
        .setMinLength(isBolo ? 20 : 1)
        .setMaxLength(1000)
        .setPlaceholder(
          isBolo
            ? "Enter at least 20 characters..."
            : "Enter the note...",
        );

      modal.addComponents(
        new ActionRowBuilder().addComponents(input),
      );

      await interaction.showModal(modal);
      return;
    }

    if (interaction.isModalSubmit()) {
      const [action, cacheId] = interaction.customId.split(":");
      const target = getRecordTarget(cacheId);

      if (!target) {
        await interaction.reply({
          content:
            "This result expired. Run `/runname` again.",
          ephemeral: true,
        });
        return;
      }

      const reason = interaction.fields
        .getTextInputValue("reason")
        .trim();

      const isBolo = action === "runname_bolo_modal";

      if (isBolo && reason.length < 20) {
        await interaction.reply({
          content:
            "A BOLO reason must contain at least 20 characters.",
          ephemeral: true,
        });
        return;
      }

      await interaction.deferReply({ ephemeral: true });

      const result = await sendServerCommand(target.serverId, {
        type: isBolo ? "add_bolo" : "add_note",
        userId: target.userId,
        reason,
        actorId: interaction.user.id,
        actorName: interaction.user.tag,
      });

      if (!result?.ok) {
        await interaction.editReply({
          content:
            result?.error || "The record could not be saved.",
        });
        return;
      }

      await interaction.editReply({
        content: isBolo
          ? `BOLO saved for **${target.characterName}**.`
          : `Note saved for **${target.characterName}**.`,
      });
    }
  } catch (error) {
    console.error(error);

    const message =
      error instanceof Error
        ? error.message
        : "An unexpected error occurred.";

    if (interaction.deferred || interaction.replied) {
      await interaction
        .editReply({ content: message, components: [], embeds: [] })
        .catch(() => {});
    } else {
      await interaction
        .reply({ content: message, ephemeral: true })
        .catch(() => {});
    }
  }
});

async function main() {
  await registerSlashCommands();
  await client.login(process.env.DISCORD_TOKEN);

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`HTTP bridge listening on port ${PORT}.`);
  });
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
