import { describe, expect, test } from 'vitest';
import { heardFrom, nearGain, parseEvent, shouldSend, tuneSpeech, VOICE_FULL, VOICE_RANGE, type SendCheck } from '../src/index.ts';

describe('nearby voices', () => {
  test('are full volume close by, fade steadily, and are silent out of range', () => {
    expect(nearGain(0)).toBe(1);
    expect(nearGain(VOICE_FULL)).toBe(1);
    expect(nearGain(VOICE_RANGE)).toBe(0);
    expect(nearGain(500)).toBe(0);
    expect(nearGain(Infinity)).toBe(0);
    for (let d = VOICE_FULL; d < VOICE_RANGE; d++) expect(nearGain(d + 1)).toBeLessThan(nearGain(d));
  });
  test('come from the right direction', () => {
    const ear = { x: 10, z: 10 };
    // Looking along -Z, so +X is to the right.
    expect(heardFrom(ear, { x: 30, z: 10 }, 0)).toMatchObject({ x: 1 });
    expect(heardFrom(ear, { x: 10, z: -10 }, 0).z).toBeCloseTo(-1);
    // Turned left by a quarter, now looking along -X. What was ahead is on the right.
    const turned = heardFrom(ear, { x: 10, z: -10 }, Math.PI / 2);
    expect(turned.x).toBeCloseTo(1);
    expect(turned.z).toBeCloseTo(0);
    expect(heardFrom(ear, ear, 1)).toEqual({ x: 0, z: 0 });
  });
});

describe('who is sent a voice', () => {
  const ok: SendCheck = { talking: true, hears: true, blocked: false, channel: 'near', distance: 10, sending: false };
  test('only listeners in range while talking', () => {
    expect(shouldSend(ok)).toBe(true);
    expect(shouldSend({ ...ok, talking: false })).toBe(false);
    expect(shouldSend({ ...ok, distance: 100 })).toBe(false);
    expect(shouldSend({ ...ok, distance: Infinity })).toBe(false);
    expect(shouldSend({ ...ok, distance: 100, channel: 'room' })).toBe(true);
  });
  test('never someone blocked, or who has voice off, on either channel', () => {
    for (const channel of ['near', 'room'] as const) {
      expect(shouldSend({ ...ok, channel, blocked: true })).toBe(false);
      expect(shouldSend({ ...ok, channel, hears: false })).toBe(false);
    }
  });
  test('does not flicker at the edge, and always covers the range that can be heard', () => {
    const edge = VOICE_RANGE + 6;
    expect(shouldSend({ ...ok, distance: edge })).toBe(false);
    expect(shouldSend({ ...ok, distance: edge, sending: true })).toBe(true);
    expect(shouldSend({ ...ok, distance: VOICE_RANGE })).toBe(true);
  });
});

describe('speech settings in a connection offer', () => {
  const base = 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111 63\r\na=rtpmap:111 opus/48000/2\r\n';
  test('are added to the opus line only, once', () => {
    const sdp = `${base}a=fmtp:111 minptime=10;useinbandfec=1\r\na=rtpmap:63 red/48000/2\r\na=fmtp:63 111/111\r\n`;
    const tuned = tuneSpeech(sdp);
    expect(tuned).toContain('a=fmtp:111 minptime=10;useinbandfec=1;maxaveragebitrate=32000;usedtx=1\r\n');
    expect(tuned).toContain('a=fmtp:63 111/111\r\n');
    expect(tuneSpeech(tuned)).toBe(tuned);
  });
  test('are added when opus has no line yet, and other offers are left alone', () => {
    expect(tuneSpeech(`${base}a=mid:0\r\n`)).toBe(`${base}a=fmtp:111 maxaveragebitrate=32000;usedtx=1\r\na=mid:0\r\n`);
    expect(tuneSpeech('v=0\r\nm=application 9\r\n')).toBe('v=0\r\nm=application 9\r\n');
  });
});

test('voice settings from another player are checked', () => {
  const good = { t: 'voice', hear: true, mic: false, channel: 'room' };
  expect(parseEvent(JSON.stringify({ ...good, extra: 1 }))).toEqual(good);
  for (const bad of [{ hear: 1 }, { mic: 'yes' }, { channel: 'all' }, { channel: undefined }]) expect(parseEvent(JSON.stringify({ ...good, ...bad }))).toBeNull();
});
