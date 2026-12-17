-- Voice messages: a recorded clip is an ordinary audio Attachment that also carries its length and loudness bars.
-- All three columns are added with constant defaults (or NULL), so this is a metadata-only change: no table rewrite.
ALTER TABLE "Attachment"
  ADD COLUMN "isVoiceMessage" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "durationMs" INTEGER,
  ADD COLUMN "waveform" INTEGER[] DEFAULT ARRAY[]::INTEGER[];
