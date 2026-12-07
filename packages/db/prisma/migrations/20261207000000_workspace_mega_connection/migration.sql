-- A workspace can attach its own MEGA account; while attached, chat files are saved there.
CREATE TABLE "MegaConnection" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "session" TEXT NOT NULL,
    "chatFolderId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MegaConnection_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "MegaConnection_workspaceId_key" ON "MegaConnection"("workspaceId");

-- Each channel's chat files go in their own MEGA folder.
ALTER TABLE "Channel" ADD COLUMN "megaFolderId" TEXT;

ALTER TABLE "MegaConnection" ADD CONSTRAINT "MegaConnection_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
