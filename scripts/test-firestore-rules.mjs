/**
 * Real Firestore security rules test suite against the local Firestore emulator.
 *
 * Run via:
 *   npm run test:rules
 * (which executes `firebase emulators:exec --only firestore "node scripts/test-firestore-rules.mjs"`)
 *
 * Uses the Firestore emulator REST API with unsigned emulator JWTs so it
 * requires zero extra devDependencies while exercising the real rules engine.
 */

import assert from 'node:assert/strict';

const HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
const PROJECT = 'kanban-taskboard-bf4c3';
const BASE = `http://${HOST}/v1/projects/${PROJECT}/databases/(default)/documents`;

function b64url(obj) {
  return Buffer.from(JSON.stringify(obj))
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

/** Unsigned JWT accepted by the Firestore emulator to simulate Firebase Auth tokens. */
function makeToken(uid, email) {
  const header = { alg: 'none', typ: 'JWT' };
  const payload = {
    iss: `https://securetoken.google.com/${PROJECT}`,
    aud: PROJECT,
    auth_time: Math.floor(Date.now() / 1000),
    user_id: uid,
    sub: uid,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 3600,
    ...(email ? { email, email_verified: true } : {}),
    firebase: { sign_in_provider: email ? 'password' : 'anonymous' },
  };
  return `${b64url(header)}.${b64url(payload)}.`;
}

async function req(token, method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* non-json */
  }
  return { status: res.status, ok: res.ok, body: json ?? text };
}

const s = (v) => ({ stringValue: v });
const i = (v) => ({ integerValue: String(v) });
const arr = (vals) => ({ arrayValue: { values: vals } });
const map = (fields) => ({ mapValue: { fields } });

const ownerToken = makeToken('owner-1', 'owner@example.com');
const editorToken = makeToken('editor-1', 'editor@example.com');
const outsiderToken = makeToken('outsider-1', 'outsider@example.com');

const wid = `ws_rules_${Date.now()}`;

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

test('1. Owner creates workspace', async () => {
  const res = await req(ownerToken, 'PATCH', `/workspaces/${wid}`, {
    fields: {
      name: s('Shared Board'),
      ownerUid: s('owner-1'),
      members: map({ 'owner-1': s('owner') }),
      memberUids: arr([s('owner-1')]),
    },
  });
  assert.equal(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
});

test('2. Owner invites editor@example.com as editor', async () => {
  const res = await req(
    ownerToken,
    'PATCH',
    `/workspaces/${wid}/invites/${encodeURIComponent('editor@example.com')}`,
    {
      fields: {
        email: s('editor@example.com'),
        role: s('editor'),
        workspaceName: s('Shared Board'),
        invitedBy: s('owner@example.com'),
      },
    },
  );
  assert.equal(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
});

test('3. Uninvited outsider is denied reading workspace', async () => {
  const res = await req(outsiderToken, 'GET', `/workspaces/${wid}`);
  assert.equal(res.status, 403, `Expected 403, got ${res.status}`);
});

test('4. Invitee can read their own invite', async () => {
  const res = await req(
    editorToken,
    'GET',
    `/workspaces/${wid}/invites/${encodeURIComponent('editor@example.com')}`,
  );
  assert.equal(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
});

test('5. Invitee can GET workspace doc before claiming invite (fixes tx.get(wsRef))', async () => {
  const res = await req(editorToken, 'GET', `/workspaces/${wid}`);
  assert.equal(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
});

test('6. Invitee is denied escalating role to owner while claiming invite', async () => {
  const res = await req(editorToken, 'PATCH', `/workspaces/${wid}`, {
    fields: {
      name: s('Shared Board'),
      ownerUid: s('owner-1'),
      members: map({ 'owner-1': s('owner'), 'editor-1': s('owner') }),
      memberUids: arr([s('owner-1'), s('editor-1')]),
    },
  });
  assert.equal(res.status, 403, `Expected 403, got ${res.status}`);
});

test('7. Invitee accepts invite atomically (commit workspace update + member doc + delete invite)', async () => {
  const res = await req(editorToken, 'POST', ':commit', {
    writes: [
      {
        update: {
          name: `projects/${PROJECT}/databases/(default)/documents/workspaces/${wid}`,
          fields: {
            name: s('Shared Board'),
            ownerUid: s('owner-1'),
            members: map({ 'owner-1': s('owner'), 'editor-1': s('editor') }),
            memberUids: arr([s('owner-1'), s('editor-1')]),
          },
        },
        updateMask: { fieldPaths: ['members', 'memberUids'] },
      },
      {
        update: {
          name: `projects/${PROJECT}/databases/(default)/documents/workspaces/${wid}/members/editor-1`,
          fields: {
            email: s('editor@example.com'),
            displayName: s('Editor User'),
          },
        },
      },
      {
        delete: `projects/${PROJECT}/databases/(default)/documents/workspaces/${wid}/invites/editor@example.com`,
      },
    ],
  });
  assert.equal(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
});

test('8. Accepted editor can write and read the workspace board', async () => {
  const writeRes = await req(editorToken, 'PATCH', `/workspaces/${wid}/state/board`, {
    fields: {
      data: s('{"meta":{"version":3},"projects":[],"tags":[],"stories":[],"tasks":[]}'),
      rev: i(1),
      updatedBy: s('editor-1'),
    },
  });
  assert.equal(writeRes.status, 200, `Write failed: ${writeRes.status} ${JSON.stringify(writeRes.body)}`);

  const readRes = await req(editorToken, 'GET', `/workspaces/${wid}/state/board`);
  assert.equal(readRes.status, 200, `Read failed: ${readRes.status}`);
});

test('9. Accepted editor can upload and read an attachment', async () => {
  const writeRes = await req(editorToken, 'PATCH', `/workspaces/${wid}/attachments/att_test_1`, {
    fields: {
      name: s('hello.txt'),
      mimeType: s('text/plain'),
      size: i(5),
      addedAt: s('2026-12-05'),
      chunkCount: i(0),
      data: s('aGVsbG8='),
      createdBy: s('editor-1'),
    },
  });
  assert.equal(writeRes.status, 200, `Attachment write failed: ${writeRes.status} ${JSON.stringify(writeRes.body)}`);

  const readRes = await req(editorToken, 'GET', `/workspaces/${wid}/attachments/att_test_1`);
  assert.equal(readRes.status, 200, `Attachment read failed: ${readRes.status}`);
});

test('10. Accepted editor can create whiteboard, add objects, and publish presence', async () => {
  const wbRes = await req(editorToken, 'PATCH', `/workspaces/${wid}/whiteboards/main`, {
    fields: {
      name: s('Main Whiteboard'),
      createdBy: s('editor-1'),
      updatedBy: s('editor-1'),
    },
  });
  assert.equal(wbRes.status, 200, `Whiteboard write failed: ${wbRes.status} ${JSON.stringify(wbRes.body)}`);

  const objRes = await req(editorToken, 'PATCH', `/workspaces/${wid}/whiteboards/main/objects/stk_1`, {
    fields: {
      type: s('sticky'),
      x: i(100),
      y: i(120),
      w: i(180),
      h: i(160),
      zIndex: i(1),
      color: s('#18181b'),
      fill: s('#fef08a'),
      text: s('Brainstorm note'),
      rev: i(1),
      updatedAt: i(Date.now()),
      updatedBy: s('editor-1'),
    },
  });
  assert.equal(objRes.status, 200, `Whiteboard object write failed: ${objRes.status} ${JSON.stringify(objRes.body)}`);

  const presRes = await req(editorToken, 'PATCH', `/workspaces/${wid}/whiteboards/main/presence/sess_1`, {
    fields: {
      uid: s('editor-1'),
      sessionId: s('sess_1'),
      displayName: s('Editor User'),
      color: s('#60a5fa'),
      cursorX: i(240),
      cursorY: i(180),
      tool: s('select'),
      lastSeenMs: i(Date.now()),
    },
  });
  assert.equal(presRes.status, 200, `Presence write failed: ${presRes.status} ${JSON.stringify(presRes.body)}`);
});

test('11. Outsider is denied reading or writing workspace whiteboard & objects', async () => {
  const readWb = await req(outsiderToken, 'GET', `/workspaces/${wid}/whiteboards/main`);
  assert.equal(readWb.status, 403, `Expected 403, got ${readWb.status}`);

  const readObj = await req(outsiderToken, 'GET', `/workspaces/${wid}/whiteboards/main/objects/stk_1`);
  assert.equal(readObj.status, 403, `Expected 403, got ${readObj.status}`);

  const writeObj = await req(outsiderToken, 'PATCH', `/workspaces/${wid}/whiteboards/main/objects/stk_evil`, {
    fields: {
      type: s('sticky'),
      x: i(0),
      y: i(0),
      w: i(100),
      h: i(100),
      zIndex: i(2),
    },
  });
  assert.equal(writeObj.status, 403, `Expected 403, got ${writeObj.status}`);
});

test('12. Editor can leave workspace and loses access afterwards', async () => {
  const leaveRes = await req(editorToken, 'PATCH', `/workspaces/${wid}?updateMask.fieldPaths=members&updateMask.fieldPaths=memberUids`, {
    fields: {
      members: map({ 'owner-1': s('owner') }),
      memberUids: arr([s('owner-1')]),
    },
  });
  assert.equal(leaveRes.status, 200, `Leave failed: ${leaveRes.status} ${JSON.stringify(leaveRes.body)}`);

  const readAfter = await req(editorToken, 'GET', `/workspaces/${wid}`);
  assert.equal(readAfter.status, 403, `Expected 403 after leaving, got ${readAfter.status}`);

  const readWbAfter = await req(editorToken, 'GET', `/workspaces/${wid}/whiteboards/main/objects/stk_1`);
  assert.equal(readWbAfter.status, 403, `Expected 403 for whiteboard after leaving, got ${readWbAfter.status}`);
});

let passed = 0;
for (const t of tests) {
  try {
    await t.fn();
    console.log(`  ✓ ${t.name}`);
    passed += 1;
  } catch (err) {
    console.error(`  ✗ ${t.name}`);
    console.error(`    ${err.message}`);
    process.exit(1);
  }
}
console.log(`\nAll ${passed} Firestore security rules tests passed.`);
