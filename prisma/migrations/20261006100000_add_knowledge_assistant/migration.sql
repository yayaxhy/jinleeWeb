CREATE TYPE "KnowledgeEntryKind" AS ENUM ('DISCORD', 'MANUAL', 'CODE');
CREATE TYPE "KnowledgeEntryStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'ARCHIVED', 'REMOVED');
CREATE TYPE "KnowledgeSyncStatus" AS ENUM ('IDLE', 'RUNNING', 'SUCCEEDED', 'FAILED');
CREATE TYPE "KnowledgeQuestionStatus" AS ENUM ('OPEN', 'RESOLVED', 'DISMISSED');
CREATE TYPE "KnowledgeQuestionSurface" AS ENUM ('DM', 'GUILD');

CREATE TABLE "KnowledgeSource" (
  "id" TEXT NOT NULL,
  "guildId" TEXT NOT NULL,
  "channelId" TEXT NOT NULL,
  "channelName" TEXT,
  "trustedRoleIds" TEXT[] NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "syncStatus" "KnowledgeSyncStatus" NOT NULL DEFAULT 'IDLE',
  "lastSyncedAt" TIMESTAMP(3),
  "lastSyncError" TEXT,
  "createdByDiscordId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "KnowledgeSource_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "KnowledgeEntry" (
  "id" TEXT NOT NULL,
  "kind" "KnowledgeEntryKind" NOT NULL,
  "status" "KnowledgeEntryStatus" NOT NULL DEFAULT 'DRAFT',
  "topic" TEXT,
  "priority" INTEGER NOT NULL DEFAULT 0,
  "title" VARCHAR(240) NOT NULL,
  "content" TEXT NOT NULL,
  "normalizedText" TEXT NOT NULL,
  "sourceId" TEXT,
  "discordMessageId" TEXT,
  "discordChannelId" TEXT,
  "discordAuthorId" TEXT,
  "sourceUrl" TEXT,
  "sourceHash" TEXT,
  "sourceFiles" JSONB,
  "createdByDiscordId" TEXT,
  "updatedByDiscordId" TEXT,
  "publishedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "KnowledgeEntry_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "KnowledgeEntryRevision" (
  "id" TEXT NOT NULL,
  "entryId" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "status" "KnowledgeEntryStatus" NOT NULL DEFAULT 'DRAFT',
  "title" VARCHAR(240) NOT NULL,
  "content" TEXT NOT NULL,
  "normalizedText" TEXT NOT NULL,
  "sourceHash" TEXT,
  "sourceFiles" JSONB,
  "createdByDiscordId" TEXT,
  "approvedByDiscordId" TEXT,
  "approvedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "KnowledgeEntryRevision_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "KnowledgeSyncRun" (
  "id" TEXT NOT NULL,
  "sourceId" TEXT,
  "kind" VARCHAR(32) NOT NULL,
  "status" "KnowledgeSyncStatus" NOT NULL DEFAULT 'RUNNING',
  "processedCount" INTEGER NOT NULL DEFAULT 0,
  "error" TEXT,
  "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finishedAt" TIMESTAMP(3),
  CONSTRAINT "KnowledgeSyncRun_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "KnowledgeQuestion" (
  "id" TEXT NOT NULL,
  "surface" "KnowledgeQuestionSurface" NOT NULL,
  "guildId" TEXT,
  "channelId" TEXT,
  "question" VARCHAR(1000) NOT NULL,
  "normalizedText" VARCHAR(1000) NOT NULL,
  "reason" VARCHAR(120) NOT NULL,
  "status" "KnowledgeQuestionStatus" NOT NULL DEFAULT 'OPEN',
  "resolvedNote" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "KnowledgeQuestion_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "KnowledgeSource_guildId_channelId_key" ON "KnowledgeSource"("guildId", "channelId");
CREATE UNIQUE INDEX "KnowledgeEntry_discordMessageId_key" ON "KnowledgeEntry"("discordMessageId");
CREATE UNIQUE INDEX "KnowledgeEntryRevision_entryId_version_key" ON "KnowledgeEntryRevision"("entryId", "version");
CREATE INDEX "KnowledgeSource_guildId_enabled_idx" ON "KnowledgeSource"("guildId", "enabled");
CREATE INDEX "KnowledgeSource_syncStatus_updatedAt_idx" ON "KnowledgeSource"("syncStatus", "updatedAt");
CREATE INDEX "KnowledgeEntry_kind_status_priority_updatedAt_idx" ON "KnowledgeEntry"("kind", "status", "priority", "updatedAt");
CREATE INDEX "KnowledgeEntry_sourceId_status_idx" ON "KnowledgeEntry"("sourceId", "status");
CREATE INDEX "KnowledgeEntry_topic_status_idx" ON "KnowledgeEntry"("topic", "status");
CREATE INDEX "KnowledgeEntry_discordChannelId_idx" ON "KnowledgeEntry"("discordChannelId");
CREATE INDEX "KnowledgeEntryRevision_status_createdAt_idx" ON "KnowledgeEntryRevision"("status", "createdAt");
CREATE INDEX "KnowledgeSyncRun_sourceId_startedAt_idx" ON "KnowledgeSyncRun"("sourceId", "startedAt");
CREATE INDEX "KnowledgeSyncRun_kind_startedAt_idx" ON "KnowledgeSyncRun"("kind", "startedAt");
CREATE INDEX "KnowledgeQuestion_status_createdAt_idx" ON "KnowledgeQuestion"("status", "createdAt");
CREATE INDEX "KnowledgeQuestion_normalizedText_idx" ON "KnowledgeQuestion"("normalizedText");

ALTER TABLE "KnowledgeEntry" ADD CONSTRAINT "KnowledgeEntry_sourceId_fkey"
  FOREIGN KEY ("sourceId") REFERENCES "KnowledgeSource"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "KnowledgeEntryRevision" ADD CONSTRAINT "KnowledgeEntryRevision_entryId_fkey"
  FOREIGN KEY ("entryId") REFERENCES "KnowledgeEntry"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "KnowledgeSyncRun" ADD CONSTRAINT "KnowledgeSyncRun_sourceId_fkey"
  FOREIGN KEY ("sourceId") REFERENCES "KnowledgeSource"("id") ON DELETE CASCADE ON UPDATE CASCADE;
