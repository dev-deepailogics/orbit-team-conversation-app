import { randomUUID } from 'node:crypto';
import { getAlertRecipientIds, getThreadAlertRecipientIds } from './alertRecipients.js';
import webpush from 'web-push';
import { applicationDefault, cert, getApps, initializeApp } from 'firebase-admin/app';
import { getMessaging, type MulticastMessage } from 'firebase-admin/messaging';
import { prisma } from '@orbit/db';
import { SOCKET_EVENTS } from '@orbit/types';
import { toPlainText } from './plainText.js';
import { notifyBody, type NotifyFile } from './notifyBody.js';
import { isDirectChannel } from './channelName.js';

const VAPID_PUBLIC_KEY = process.env.VAPID_PUBLIC_KEY || '';
const VAPID_PRIVATE_KEY = process.env.VAPID_PRIVATE_KEY || '';
const VAPID_SUBJECT = process.env.VAPID_SUBJECT || 'mailto:admin@orbit.local';

export const pushEnabled = Boolean(VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY);
export const getVapidPublicKey = () => VAPID_PUBLIC_KEY;

if (pushEnabled) {
  webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
}

// Prod: service-account JSON (single line) from Firebase console → Project settings → Service accounts.
// Local dev: leave it unset and set FIREBASE_PROJECT_ID to use `gcloud auth application-default login` instead.
// Initialised lazily: index.ts calls dotenv.config() after its imports run, so env isn't loaded at module load.
let fcmReady = false;
function initFcm(): boolean {
  if (fcmReady) return true;
  const account = process.env.FIREBASE_SERVICE_ACCOUNT || '';
  const projectId = process.env.FIREBASE_PROJECT_ID || '';
  if (!account && !projectId) return false;
  try {
    if (getApps().length === 0) {
      initializeApp(
        account
          ? { credential: cert(JSON.parse(account)) }
          : { credential: applicationDefault(), projectId },
      );
    }
    fcmReady = true;
  } catch (err) {
    console.error('Firebase Admin init failed; mobile push disabled', err);
  }
  return fcmReady;
}

interface MobilePush {
  title: string;
  body: string;
  channelId: string;
  parentMessageId?: string;
}

// Batches to FCM's 500-token limit and prunes tokens FCM reports as dead.
async function multicast(
  userIds: string[],
  label: string,
  message: Omit<MulticastMessage, 'tokens'>,
  platform?: 'ios' | 'android'
) {
  if (!initFcm() || userIds.length === 0) return;
  const tokens = await prisma.deviceToken.findMany({
    where: { userId: { in: userIds }, ...(platform ? { platform } : {}) },
    select: { token: true },
  });
  if (tokens.length === 0) {
    console.log('FCM push: recipients have no registered devices');
    return;
  }
  for (let i = 0; i < tokens.length; i += 500) {
    const batch = tokens.slice(i, i + 500).map((t) => t.token);
    const res = await getMessaging().sendEachForMulticast({ ...message, tokens: batch });
    // One bad token never throws; surface the reason so silent failures aren't invisible.
    res.responses.forEach((r) => {
      if (r.error && r.error.code !== 'messaging/registration-token-not-registered') {
        console.warn('FCM send failed', r.error.code, r.error.message);
      }
    });
    console.log(`FCM push ${label}: ${res.successCount} sent, ${res.failureCount} failed`);
    const dead = res.responses
      .map((r, j) => (r.error?.code === 'messaging/registration-token-not-registered' ? batch[j] : null))
      .filter((t): t is string => Boolean(t));
    if (dead.length) await prisma.deviceToken.deleteMany({ where: { token: { in: dead } } });
  }
}

async function sendToDevices(userIds: string[], push: MobilePush) {
  // Per-thread collapse key so replies stack under one notification, like Slack.
  const group = push.parentMessageId ? `thread:${push.parentMessageId}` : `channel:${push.channelId}`;
  // FCM data values must be strings.
  const data: Record<string, string> = { channelId: push.channelId };
  if (push.parentMessageId) data.parentMessageId = push.parentMessageId;
  await multicast(userIds, group, {
    notification: { title: push.title, body: push.body },
    data,
    android: { priority: 'high', notification: { tag: group } },
    apns: { headers: { 'apns-collapse-id': group.slice(0, 64) }, payload: { aps: { threadId: group, sound: 'default' } } },
  });
}

// Call record message (routes/huddles.ts); it rings via notifyCallStarted instead of a message push.
export const CALL_STARTED = '📞 Started a call';
// Entries logged in the call record's thread while the call is running (routes/huddles.ts); chat sent during the call goes there too.
export const CALL_JOINED = '📞 Joined the call';
export const CALL_LEFT = '📞 Left the call';

export interface CallPush {
  channelId: string;
  channelName: string;
  channelType: string;
  callerName: string;
  hostUserId: string;
  workspaceId: string;
}

// Android gets data only so the app draws its own ringing notification with Answer/Decline (apps/mobile index.js).
// iOS has no such hook without CallKit/PushKit, so it gets a plain alert; tapping it rings in-app.
export async function notifyCallStarted(userIds: string[], call: CallPush) {
  const title = isDirectChannel(call.channelType) ? `Incoming call from ${call.callerName}` : `${call.callerName} started a call in #${call.channelName}`;
  await multicast(userIds, `call:${call.channelId}`, {
    data: { type: 'call', ...call },
    android: { priority: 'high', ttl: 30_000 },
    apns: {
      headers: { 'apns-collapse-id': `call:${call.channelId}`.slice(0, 64), 'apns-priority': '10' },
      payload: { aps: { alert: { title, body: 'Tap to answer' }, sound: 'default' } },
    },
  });
}

// Stops the Android ringing notification for people who never answered.
export async function notifyCallEnded(userIds: string[], channelId: string) {
  await multicast(userIds, `call-ended:${channelId}`, { data: { type: 'call_ended', channelId }, android: { priority: 'high' } }, 'android');
}

async function sendToUser(userId: string, payload: object) {
  const subs = await prisma.pushSubscription.findMany({ where: { userId } });
  const body = JSON.stringify(payload);
  await Promise.all(
    subs.map(async (sub) => {
      try {
        await webpush.sendNotification(
          { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
          body,
          { TTL: 60 * 60 * 24, urgency: 'high' }
        );
      } catch (err: any) {
        if (err?.statusCode === 404 || err?.statusCode === 410) {
          await prisma.pushSubscription.delete({ where: { id: sub.id } }).catch(() => {});
        } else {
          console.error('Web push failed', err?.statusCode, err?.body || err?.message);
        }
      }
    })
  );
}

/** Who a message's push goes to, and the conversation a tap should open, instead of the usual channel fan-out. */
export interface PushOverride {
  userIds: string[];
  open: { channelId: string; parentMessageId?: string };
}
/**
 * Overrides by the id of the message they are for. Keyed by id, not by request context: Prisma middleware doesn't keep
 * the caller's AsyncLocalStorage context, so an override stored there was never seen.
 */
const pushOverrides = new Map<string, PushOverride>();

/**
 * Reserves an id for a message about to be created: that message then alerts only `override.userIds` (nobody when
 * empty), and tapping its push opens `override.open`. Create it with this id (an unused reservation is dropped later).
 */
export function messageIdWithPushOverride(override: PushOverride): string {
  const messageId = randomUUID();
  pushOverrides.set(messageId, override);
  setTimeout(() => pushOverrides.delete(messageId), 60_000).unref?.();
  return messageId;
}

async function notifyMessage(io: any, messageId: string, override?: PushOverride) {
  const msg = await prisma.message.findUnique({
    where: { id: messageId },
    include: {
      user: { select: { id: true, displayName: true, username: true, avatarUrl: true } },
      bot: { select: { name: true, avatarUrl: true } },
      channel: { select: { id: true, name: true, type: true, isAnonymous: true, workspaceId: true } },
    },
  });
  if (!msg || msg.isDeleted) return;
  // Call records: recipients were already rung by notifyCallStarted.
  if (msg.userId && msg.content === CALL_STARTED) return;
  // Joins/leaves of a call, and chat typed during it, are logged in the call's thread for the record. Everyone in the
  // call already saw them live, so they don't push.
  if (msg.content === CALL_JOINED || msg.content === CALL_LEFT) return;
  if (msg.parentMessageId) {
    const parent = await prisma.message.findUnique({ where: { id: msg.parentMessageId }, select: { content: true } });
    if (parent?.content.startsWith('📞')) {
      const live = await prisma.huddle.findFirst({ where: { channelId: msg.channelId, isActive: true }, select: { id: true } });
      if (live) return;
    }
  }
  console.log(`Push fan-out for message ${msg.id} in ${msg.channel.type} ${msg.channelId}`);

  // Thread replies only notify people in the thread (parent author + earlier repliers), like Slack. Either way, anyone
  // @mentioned is always notified, even in a muted channel; MENTIONS and MUTED members only then.
  const content = msg.content || '';
  // Messages bots post follow each member's separate bot setting, in DMs too
  const botSetting = !!msg.botAppId;
  const memberIds = override
    ? override.userIds
    : msg.parentMessageId
      ? await getThreadAlertRecipientIds(msg.parentMessageId, msg.channelId, msg.userId, content)
      : await getAlertRecipientIds(msg.channelId, content, msg.userId, undefined, false, botSetting);
  if (memberIds.length === 0) {
    console.log('Push fan-out: no recipients want this notification');
    return;
  }

  // A message with no text says what it carries ("Sent a video"). Its files are created right after it, so wait for them.
  let files: NotifyFile[] = [];
  if (!toPlainText(content)) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    files = await prisma.attachment.findMany({
      where: { messageId: msg.id, isDeleted: false },
      select: { fileName: true, fileType: true, isVoiceMessage: true },
      take: 20,
    });
  }
  const bodyText = notifyBody(content, files);

  // In-app alert (chime + desktop notification) for a top-level message, to exactly these people, right away. Thread
  // replies are alerted by the reply route (thread:reply_notify), which also counts them as unread.
  if (!msg.parentMessageId && io) {
    const anonymous = msg.channel.isAnonymous;
    io.to(memberIds.map((id) => `user:${id}`)).emit(SOCKET_EVENTS.MESSAGE_NOTIFY, {
      id: msg.id,
      channelId: msg.channelId,
      parentMessageId: null,
      content: msg.content,
      notifyBody: bodyText,
      user: msg.user ? (anonymous ? { displayName: 'Someone' } : { displayName: msg.user.displayName || msg.user.username, avatarUrl: msg.user.avatarUrl }) : null,
      bot: msg.bot ? { name: msg.bot.name, avatarUrl: msg.bot.avatarUrl } : null,
    });
  }
  if (!pushEnabled && !initFcm()) return;

  const isDM = msg.channel.type === 'DIRECT' || msg.channel.type === 'GROUP_DIRECT';
  const sender = msg.channel.isAnonymous
    ? 'Someone'
    : msg.user?.displayName || msg.user?.username || msg.bot?.name || 'New message';
  const where = isDM ? '' : ` in #${msg.channel.name}`;
  const title = msg.parentMessageId ? `${sender} replied in a thread${where}` : `${sender}${where}`;

  // A tap opens the conversation (an override can point elsewhere, e.g. at the message someone was mentioned in).
  // Thread replies open the thread itself (the web app reads ?threadId= on load) and stack per thread, like mobile.
  const open = override?.open ?? { channelId: msg.channelId, parentMessageId: msg.parentMessageId ?? undefined };
  const url = open.parentMessageId
    ? `/?channelId=${open.channelId}&threadId=${open.parentMessageId}`
    : `/?channelId=${open.channelId}`;
  const tag = msg.parentMessageId ? `thread:${msg.parentMessageId}` : `channel:${msg.channelId}`;

  // Mobile: always send. FCM doesn't show notifications while the app is foregrounded; the app draws its own banner.
  await sendToDevices(memberIds, { title, body: bodyText, channelId: open.channelId, parentMessageId: open.parentMessageId });

  if (!pushEnabled) return;
  // Only users that have web push subscriptions
  const subscribed = await prisma.pushSubscription.findMany({
    where: { userId: { in: memberIds } },
    select: { userId: true },
    distinct: ['userId'],
  });

  // Each person's own setting for this conversation decides whether the notification offers Mute or Unmute.
  const mutedUserIds = new Set(
    (
      await prisma.channelMember.findMany({
        where: {
          channelId: msg.channelId,
          userId: { in: subscribed.map((s) => s.userId) },
          [botSetting ? 'botNotificationPreference' : 'notificationPreference']: 'MUTED',
        },
        select: { userId: true },
      })
    ).map((m) => m.userId),
  );

  for (const { userId } of subscribed) {
    // Skip users with a live socket: they already get an in-app notification
    try {
      const live = await io.in(`user:${userId}`).fetchSockets();
      if (live.length > 0) continue;
    } catch {
      /* fall through and push */
    }
    await sendToUser(userId, {
      title,
      body: bodyText,
      url,
      tag,
      channelId: msg.channelId,
      muted: mutedUserIds.has(userId),
    });
  }
}

/**
 * Hook every message creation (routes, bots, webhooks, system bot) to alert the people it is for: in the app always,
 * and by web/mobile push when those are set up.
 */
export function registerPushMiddleware(io: any) {
  if (!pushEnabled) console.warn('Web push disabled: set VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY');
  if (initFcm()) console.log('Mobile push (FCM) enabled');
  else console.warn('Mobile push disabled: set FIREBASE_SERVICE_ACCOUNT (or FIREBASE_PROJECT_ID for local ADC)');
  prisma.$use(async (params, next) => {
    const result = await next(params);
    if (params.model === 'Message' && params.action === 'create' && result?.id) {
      const override = pushOverrides.get(result.id);
      pushOverrides.delete(result.id);
      // Never blocks the request that created the message.
      setImmediate(() => {
        notifyMessage(io, result.id, override).catch((e) => console.error('Push fan-out error', e));
      });
    }
    return result;
  });
}
