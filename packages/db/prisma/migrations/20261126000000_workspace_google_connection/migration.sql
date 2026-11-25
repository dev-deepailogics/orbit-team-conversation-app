-- Each workspace connects its own Google account for Drive storage (replaces the single server-wide GoogleOAuth row,
-- which the server moves into this table on boot).
CREATE TABLE "GoogleConnection" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "tokens" JSONB NOT NULL,
    "rootFolderId" TEXT,
    "chatFolderId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GoogleConnection_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "GoogleConnection_workspaceId_key" ON "GoogleConnection"("workspaceId");

-- Each channel's chat files go in their own Drive folder.
ALTER TABLE "Channel" ADD COLUMN "driveFolderId" TEXT;

ALTER TABLE "GoogleConnection" ADD CONSTRAINT "GoogleConnection_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
