import { createHmac } from 'node:crypto';
import { expect, test, vi } from 'vitest';
import { forwardPrivateDraft } from '../../src/utils/privateDraft';

const secret = 'x'.repeat(32);
const jid = '12025550121@s.whatsapp.net';
const mac = (s: string) => createHmac('sha256', secret).update(s).digest('hex');
const env = {
  WA_INBOX_SIGNING_KEY: secret,
  WA_INBOX_HTTPS_URL: 'https://example.invalid/events',
  WA_INBOX_INSTANCE: 'isolated',
  WA_INBOX_CONTACTS: mac('contact:' + jid + ':'),
};
const input = {
  instance: 'isolated',
  type: 'notify',
  blocks: async (): Promise<string[]> => [],
  audio: async () => undefined,
  message: {
    key: { id: 'message-123', remoteJid: jid, fromMe: false },
    messageTimestamp: Math.floor(Date.now() / 1000),
    message: { conversation: 'Example' },
  },
};
test('no private, blocked, history, self, unknown or ambiguous event leaves the source', async () => {
  const send = vi.fn();
  vi.stubGlobal('fetch', send);
  try {
    await forwardPrivateDraft(input, {});
    await forwardPrivateDraft({ ...input, type: 'append' }, env);
    await forwardPrivateDraft({ ...input, blocks: async () => [jid] }, env);
    await forwardPrivateDraft({ ...input, blocks: async () => undefined }, env);
    for (const key of [{ remoteJid: '12025550123@s.whatsapp.net' }, { remoteJid: '1@lid' }, { fromMe: true }]) {
      await forwardPrivateDraft(
        { ...input, message: { ...input.message, key: { ...input.message.key, ...key } } },
        env,
      );
    }
    for (const flag of ['saved', 'personal', 'blocked']) {
      await forwardPrivateDraft({ ...input, message: { ...input.message, [flag]: true } }, env);
    }
    expect(send).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});
test('metadata probe precedes content; denial sends no body text', async () => {
  const send = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(new Response(null, { status: 200 }))
    .mockResolvedValueOnce(new Response(null, { status: 202 }));
  vi.stubGlobal('fetch', send);
  try {
    await forwardPrivateDraft(input, env);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][1].body).not.toContain('Example');
    expect(await forwardPrivateDraft(input, env)).toBe(202);
    const { headers, body } = send.mock.calls[2][1];
    expect(headers['x-wa-mac']).toBe(mac(headers['x-wa-time'] + '.' + body));
    expect(JSON.parse(body).text).toBe('Example');
  } finally {
    vi.unstubAllGlobals();
  }
});
