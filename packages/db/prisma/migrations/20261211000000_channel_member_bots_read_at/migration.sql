-- When each member last looked at a conversation's Bots tab (its unread badge). Existing members start from now, so
-- bot messages they already saw mixed into Messages don't all show up as unread.
ALTER TABLE "ChannelMember" ADD COLUMN "botsReadAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
