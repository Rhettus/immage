// Copyright (C) 2026 the Immage authors
import test from 'node:test';
import assert from 'node:assert/strict';
import { adaptGeotagReply, adaptGeotagUndoReply, geotagPublicationValue } from '../app/src/geotagWire.ts';

const value = { latitude: 40, longitude: -70, elevation: 50 };

test('the wire adapter normalizes Apply outcomes and preserves presence, null and full values', () => {
  assert.deepEqual(adaptGeotagReply({ outcome: 'applied', before: null, after: value }),
    { status: 'applied', before: null, after: value });
  assert.deepEqual(adaptGeotagReply({ outcome: 'applied', before: value, after: null }),
    { status: 'applied', before: value, after: null });
  assert.deepEqual(adaptGeotagReply({ outcome: 'applied', after: value }),
    { status: 'applied', after: value }, 'a missing before is not fabricated as null');
  assert.deepEqual(adaptGeotagReply({ outcome: 'applied', before: null }),
    { status: 'applied', before: null }, 'an explicit null before remains present');
  assert.deepEqual(adaptGeotagReply({ outcome: 'unchanged', before: value, after: value }),
    { status: 'unchanged', before: value, after: value }, 'unchanged carries full publication values');
  assert.deepEqual(adaptGeotagReply({ outcome: 'unchanged', after: null }),
    { status: 'unchanged', after: null });
  assert.deepEqual(adaptGeotagReply({ outcome: 'conflict', current: value }),
    { status: 'conflicted', current: value });
  assert.deepEqual(adaptGeotagReply({ outcome: 'conflict', current: null }),
    { status: 'conflicted', current: null });
  assert.deepEqual(adaptGeotagReply({ outcome: 'conflict' }),
    { status: 'conflicted' }, 'missing current is not an authoritative null');
  assert.deepEqual(adaptGeotagReply({ outcome: 'failed', reason: 'could not write the XMP sidecar' }),
    { status: 'failed', reason: 'write-failed' });
  assert.deepEqual(adaptGeotagReply({ outcome: 'failed', reason: 'driver-specific diagnostic' }),
    { status: 'failed', reason: 'driver-specific diagnostic' }, 'other diagnostics are preserved');
  assert.deepEqual(adaptGeotagReply({ outcome: 'unknown', reason: 'engine write: broken pipe' }),
    { status: 'unknown', reason: 'engine write: broken pipe' });
});

test('publication is outcome-aware and never turns an absent value into a cleared pin', () => {
  assert.deepEqual(geotagPublicationValue({ outcome: 'conflict', after: null, current: value }), value,
    'a conflict publishes current, never its absent after');
  assert.equal(geotagPublicationValue({ outcome: 'conflict', after: value }), undefined,
    'a missing current is not an authoritative clear');
  assert.equal(geotagPublicationValue({ outcome: 'unknown', after: null, current: null }), undefined);
  assert.equal(geotagPublicationValue({ outcome: 'not_attempted', before: null, after: null }), undefined);
  assert.equal(geotagPublicationValue({ outcome: 'failed', before: value, after: null }), undefined,
    'a failed write leaves the cached value untouched');
  assert.equal(geotagPublicationValue({ outcome: 'applied', after: null }), null,
    'an applied explicit clear remains publishable');
  assert.deepEqual(geotagPublicationValue({ outcome: 'unchanged', after: value }), value);
  assert.equal(geotagPublicationValue({ outcome: 'applied' }), undefined,
    'a missing required after is not fabricated as null');
});

test('not-attempted wire reasons become store reason codes', () => {
  for (const [reason, expected] of [
    ['engine restarted', 'engine-restarted'],
    ['engine-restarted', 'engine-restarted'],
    ['drive is not answering', 'drive-unavailable'],
    ['drive check failed: stopped', 'drive-unavailable'],
    ['invalid photo identity', 'request-refused'],
    [null, 'request-refused'],
  ]) {
    assert.deepEqual(adaptGeotagReply({ outcome: 'not_attempted', reason }),
      { status: 'not-attempted', reason: expected });
  }
});

test('Undo preserves full values and verifies restoring unchanged against requested before', () => {
  assert.deepEqual(adaptGeotagUndoReply({ outcome: 'applied', before: value, after: null }),
    { status: 'undone', before: value, after: null });
  assert.deepEqual(adaptGeotagUndoReply({ outcome: 'unchanged', before: value, after: value }, value),
    { status: 'undone', before: value, after: value });
  assert.deepEqual(adaptGeotagUndoReply({ outcome: 'unchanged', after: null }, null),
    { status: 'undone', after: null }, 'explicit null can prove a requested null restore');
  assert.deepEqual(adaptGeotagUndoReply({ outcome: 'unchanged', after: value }, null),
    { status: 'unchanged', after: value }, 'a different full value is not undone');
  assert.deepEqual(adaptGeotagUndoReply({ outcome: 'unchanged', before: value, after: value }),
    { status: 'unchanged', before: value, after: value }, 'without requested before, verification is deferred');
  assert.deepEqual(adaptGeotagUndoReply({ outcome: 'unchanged' }, value),
    { status: 'unchanged' }, 'missing after cannot prove Undo');
  assert.deepEqual(adaptGeotagUndoReply({
    outcome: 'unchanged', after: { ...value, elevation: 51 },
  }, value), { status: 'unchanged', after: { ...value, elevation: 51 } },
  'coordinates alone cannot prove full-value restoration');
  assert.deepEqual(adaptGeotagUndoReply({ outcome: 'conflict', current: value }),
    { status: 'conflicted', current: value });
  assert.deepEqual(adaptGeotagUndoReply({ outcome: 'failed', reason: 'write failed' }),
    { status: 'failed', reason: 'write failed' });
  assert.deepEqual(adaptGeotagUndoReply({ outcome: 'failed', reason: 'could not write the XMP sidecar' }),
    { status: 'failed', reason: 'write-failed' });
  assert.deepEqual(adaptGeotagUndoReply({ outcome: 'not_attempted', reason: 'engine restarted' }),
    { status: 'not-attempted', reason: 'engine-restarted' });
  assert.deepEqual(adaptGeotagUndoReply({ outcome: 'unknown', reason: 'reply lost' }),
    { status: 'unknown', reason: 'reply lost' });
});

test('missing optional reason fields have stable fallbacks and unknown outcomes never pass silently', () => {
  assert.deepEqual(adaptGeotagReply({ outcome: 'failed' }), { status: 'failed', reason: 'write-failed' });
  assert.deepEqual(adaptGeotagReply({ outcome: 'unknown' }), { status: 'unknown', reason: 'reply-lost' });
  assert.throws(() => adaptGeotagReply({ outcome: 'skipped' }), /unsupported location_set outcome/);
  assert.throws(() => adaptGeotagUndoReply({ outcome: 'skipped' }), /unsupported location_set outcome/);
});
