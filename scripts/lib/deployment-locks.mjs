import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

// A second build in this checkout could change files underneath Wrangler. SQLite's file lock
// covers that local gap before D1 acquisition and the OS releases it even on process death.
export async function lockWorktree(worktree) {
  const { DatabaseSync } = await import('node:sqlite');
  const directory = join(worktree, '.tmp');
  await mkdir(directory, { recursive: true });
  const local = new DatabaseSync(join(directory, 'hub-deploy.sqlite'));
  try {
    local.exec('BEGIN EXCLUSIVE');
    return local;
  } catch (error) {
    local.close();
    if (error.errcode === 5) throw new Error('Another Hub deployment is using this worktree.', { cause: error });
    throw error;
  }
}

// An expired lease cannot fence an in-flight Wrangler process. Never steal on timeout;
// a crash requires the operator to confirm rollout has stopped before matching the owner.
export async function withDeploymentLock({ coordinator, coordinatorId, databaseId }, source, run, promoteFrom) {
  const owner = randomUUID();
  const acquired = await coordinator.prepare('INSERT INTO hub_deployment_lock (id, owner, source) VALUES (1, ?, ?) ON CONFLICT (id) DO NOTHING')
    .bind(owner, source).run();
  assert.ok(acquired.success && acquired.meta.changes === 1, 'Hub deployment locked. Check the existing rollout before retrying; see docs/operations.md.');
  const assertOwner = async () => {
    const lock = await coordinator.prepare('SELECT 1 FROM hub_deployment_lock WHERE id = 1 AND owner = ?').bind(owner).first();
    assert.ok(lock, 'Hub deployment lock lost.');
  };
  const setTarget = async (active, pending) => {
    const result = await coordinator.prepare(`UPDATE hub_deployment_target SET database_id = ?, pending_database_id = ?
      WHERE id = 1 AND EXISTS (SELECT 1 FROM hub_deployment_lock WHERE id = 1 AND owner = ?)`).bind(active, pending, owner).run();
    assert.ok(result.success && result.meta.changes === 1, 'Hub deployment lock lost.');
  };
  try {
    const state = await coordinator.prepare('SELECT database_id, pending_database_id FROM hub_deployment_target WHERE id = 1').first();
    assert.ok(state, 'Missing Hub deployment target. Inspect the coordinator before retrying.');
    const active = state.database_id ?? coordinatorId, pending = state.pending_database_id;
    if (promoteFrom === undefined) {
      assert.equal(pending, null, 'Hub promotion pending. Resolve the cutover before deploying or backing up.');
      assert.equal(databaseId, active, 'This checkout does not target the active Hub database.');
      return await run(assertOwner);
    }
    // After an ambiguous upload only a deliberate retry or a verified reversal may resolve the cutover.
    const forward = promoteFrom === active && databaseId !== active && (pending === null || pending === databaseId);
    const reverse = pending !== null && promoteFrom === pending && databaseId === active;
    assert.ok(forward || reverse, 'Promotion does not match the current Hub database and pending target.');
    const stage = pending === null ? () => setTarget(active, databaseId) : assertOwner;
    const result = await run(assertOwner, stage);
    await setTarget(databaseId, null);
    return result;
  } finally {
    const released = await coordinator.prepare('DELETE FROM hub_deployment_lock WHERE id = 1 AND owner = ?').bind(owner).run();
    assert.ok(released.success && released.meta.changes === 1, 'Hub deployment lock lost.');
  }
}
