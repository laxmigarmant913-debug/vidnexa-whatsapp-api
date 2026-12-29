import { createHmac } from 'node:crypto';

// Optional outbound-to-private-inbox bridge. No WhatsApp send, call or history APIs.
type Input = {
  instance: string;
  type: string;
  requestId?: string;
  message: any;
  blocks: () => Promise<(string | undefined)[] | undefined>;
  audio: () => Promise<Buffer | undefined>;
};
const digest = (secret: string, body: string) => createHmac('sha256', secret).update(body).digest('hex');

export async function forwardPrivateDraft(input: Input, env = process.env) {
  const secret = env.WA_INBOX_SIGNING_KEY;
  const url = env.WA_INBOX_HTTPS_URL;
  if (!secret || secret.length < 32 || !url || env.WA_INBOX_INSTANCE !== input.instance || !input.instance) return;
  const dest = new URL(url);
  if (dest.protocol !== 'https:' || dest.username || dest.password || dest.search || dest.hash) return;
  if (input.type !== 'notify' || input.requestId != null) return;
  const msg = input.message;
  const key = msg?.key;
  const jid = key?.remoteJid;
  const alt = key?.remoteJidAlt;
  if (
    typeof jid !== 'string' ||
    !/^[1-9]\d{7,14}@s\.whatsapp\.net$/.test(jid) ||
    key.fromMe !== false ||
    key.participant ||
    key.participantAlt ||
    msg.participant ||
    msg.broadcast ||
    msg.saved ||
    msg.personal ||
    msg.blocked ||
    key.addressingMode === 'lid' ||
    (alt != null && !/^\d+@lid$/.test(alt)) ||
    typeof key.id !== 'string' ||
    !/^[A-Za-z0-9_-]{8,128}$/.test(key.id)
  )
    return;
  const timestamp = Number(msg.messageTimestamp);
  const age = Date.now() - timestamp * 1000;
  if (!Number.isSafeInteger(timestamp) || age < -5000 || age > 90000) return;
  const fingerprint = digest(secret, 'contact:' + jid + ':' + (alt ?? ''));
  // Independent source approval prevents forwarding arbitrary contacts to the receiver.
  if (!env.WA_INBOX_CONTACTS?.split(',').includes(fingerprint)) return;
  const blocked = await input.blocks();
  if (
    !Array.isArray(blocked) ||
    blocked.some(
      (entry) =>
        typeof entry !== 'string' ||
        entry === jid ||
        entry === alt ||
        (!/^\d+@s\.whatsapp\.net$/.test(entry) && !(alt && /^\d+@lid$/.test(entry))),
    )
  )
    return;
  const body = msg.message;
  const audio = body?.audioMessage;
  const context = body?.extendedTextMessage?.contextInfo || audio?.contextInfo;
  if (context?.isForwarded || context?.quotedMessage || context?.forwardingScore || context?.participant) return;
  const text = body?.conversation ?? body?.extendedTextMessage?.text;
  if (audio) {
    if (
      env.WA_INBOX_AUDIO !== 'true' ||
      !audio.ptt ||
      !/^audio\/ogg/.test(audio.mimetype) ||
      !(audio.seconds > 0 && audio.seconds <= 25 && audio.fileLength > 0 && audio.fileLength <= 400000)
    )
      return;
  } else if (typeof text !== 'string' || !text.trim() || text.length > 1500) return;
  const meta = {
    instance: input.instance,
    event: 'messages.upsert',
    type: 'notify',
    jid,
    fromMe: false,
    blocked: false,
    timestamp,
    messageId: key.id,
    kind: audio ? 'voice' : 'text',
  };
  async function post(payload: object) {
    const raw = JSON.stringify(payload);
    const time = String(Date.now());
    const result = await fetch(dest, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(audio ? 65000 : 12000),
      body: raw,
      headers: { 'content-type': 'application/json', 'x-wa-time': time, 'x-wa-mac': digest(secret, time + '.' + raw) },
    });
    if (!result.ok) throw new Error('inbox unavailable');
    return result.status;
  }
  // Withdrawal must still work when the intake quota or ordinary drafts are paused.
  if (
    !audio &&
    /\b(stop|unsubscribe|opt[ -]?out|do not contact|don't contact|no more messages|reply mat|message mat|band karo)\b|बंद करो|मत भेज|બંધ કરો|મોકલશો નહીં|બસ કરો/iu.test(
      text,
    )
  ) {
    return post({ ...meta, withdraw: true });
  }
  if ((await post({ ...meta, probe: true })) !== 200) return;
  if (!audio) return post({ ...meta, text });
  const bytes = await input.audio();
  if (bytes && bytes.length <= 400000) return post({ ...meta, audio: bytes.toString('base64') });
}
