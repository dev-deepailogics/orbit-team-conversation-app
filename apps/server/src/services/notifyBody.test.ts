import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeFiles, notifyBody } from './notifyBody.js';

const img = { fileName: 'a.jpg', fileType: 'image/jpeg' };
const vid = { fileName: 'a.mp4', fileType: 'video/mp4' };
const pdf = { fileName: 'a.pdf', fileType: 'application/pdf' };

test('names what a text-less message carries', () => {
  assert.equal(describeFiles([img]), 'Sent an image');
  assert.equal(describeFiles([vid]), 'Sent a video');
  assert.equal(describeFiles([pdf]), 'Sent a file');
  assert.equal(describeFiles([img, img, img]), 'Sent 3 images');
  assert.equal(describeFiles([vid, vid]), 'Sent 2 videos');
  assert.equal(describeFiles([img, pdf]), 'Sent 2 files');
  assert.equal(describeFiles([{ ...vid, isVoiceMessage: true }]), 'Sent a voice message');
  assert.equal(describeFiles([]), null);
});

test('text wins over files; nothing at all falls back to a generic line', () => {
  assert.equal(notifyBody('**hi** there', [img]), 'hi there');
  assert.equal(notifyBody('', [vid]), 'Sent a video');
  assert.equal(notifyBody('   ', []), 'New message');
});
