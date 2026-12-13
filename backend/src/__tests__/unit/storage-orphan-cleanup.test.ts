import { describe, expect, it } from '@jest/globals';
import {
  OrphanObjectCleanupService,
  type OrphanPolicy,
  type StorageInventoryAdapter,
  type StorageInventoryObject,
  type StorageObjectReference,
} from '../../services/storage/orphan-object-cleanup.service';

const DAY = 24 * 60 * 60 * 1000;
const now = new Date('2026-12-12T12:00:00Z');

const policy: OrphanPolicy = {
  allowedPrefixes: ['exports/', 'conversations/', 'tenants/'],
  protectedPrefixes: ['public/', 'historical/'],
  minAgeMs: DAY,
  batchSize: 10,
};

class FakeStorage implements StorageInventoryAdapter {
  readonly objects = new Map<string, StorageInventoryObject>();
  readonly deleted: string[] = [];
  failDeletes = 0;
  failList = false;
  beforeDelete?: (key: string) => void;

  put(object: StorageInventoryObject): void {
    this.objects.set(object.key, object);
  }

  async list(prefix: string): Promise<StorageInventoryObject[]> {
    if (this.failList) throw new Error('bucket unavailable');
    return [...this.objects.values()].filter((object) => object.key.startsWith(prefix));
  }

  async delete(key: string, precondition?: { generation?: string }): Promise<boolean> {
    if (this.failDeletes > 0) {
      this.failDeletes -= 1;
      throw new Error('storage write failed');
    }
    this.beforeDelete?.(key);
    const object = this.objects.get(key);
    if (!object) return false;
    if (precondition?.generation && object.generation !== precondition.generation) return false;
    this.objects.delete(key);
    this.deleted.push(key);
    return true;
  }
}

function reference(key: string, extra: Partial<StorageObjectReference> = {}): StorageObjectReference {
  return {
    key,
    ownerType: 'attachment',
    ownerId: 'owner-1',
    tenantId: null,
    createdAt: new Date(now.getTime() - 10 * DAY),
    ...extra,
  };
}

function oldObject(key: string, extra: Partial<StorageInventoryObject> = {}): StorageInventoryObject {
  return { key, createdAt: new Date(now.getTime() - 5 * DAY), generation: '1', ...extra };
}

function service(storage: FakeStorage): OrphanObjectCleanupService {
  return new OrphanObjectCleanupService(storage, policy, () => now);
}

describe('storage orphan cleanup with a fake adapter', () => {
  it('deletes an unreferenced, old object inside the allowed namespace', async () => {
    const storage = new FakeStorage();
    storage.put(oldObject('exports/citizens/a.xlsx'));
    const report = await service(storage).cleanup({
      prefix: '',
      references: [],
      dryRun: false,
    });
    expect(report.entries[0]?.classification).toBe('orphan_eligible');
    expect(report.deleted).toBe(1);
    expect(storage.deleted).toEqual(['exports/citizens/a.xlsx']);
  });

  it('protects referenced objects, including references owned by another tenant', async () => {
    const storage = new FakeStorage();
    storage.put(oldObject('conversations/a.png'));
    storage.put(oldObject('conversations/b.png'));
    const report = await service(storage).cleanup({
      prefix: '',
      references: [
        reference('conversations/a.png', { tenantId: 'tenant-A' }),
        reference('conversations/b.png', { tenantId: 'tenant-B' }),
      ],
      dryRun: false,
    });
    expect(report.entries.every((entry) => entry.classification === 'referenced')).toBe(true);
    expect(report.deleted).toBe(0);
  });

  it('rejects manipulated or protected namespaces', async () => {
    const storage = new FakeStorage();
    storage.put(oldObject('exports/../secrets/a.xlsx'));
    storage.put(oldObject('public/logo.png'));
    storage.put(oldObject('other/a.xlsx'));
    const report = await service(storage).cleanup({ prefix: '', references: [], dryRun: false });
    expect(report.entries.map((entry) => entry.classification)).toEqual([
      'invalid_namespace',
      'protected_namespace',
      'invalid_namespace',
    ]);
    expect(report.deleted).toBe(0);
    expect(storage.deleted).toHaveLength(0);
  });

  it('protects an upload in progress and a too-young object', async () => {
    const storage = new FakeStorage();
    storage.put(oldObject('tenants/a/logo.png'));
    storage.put(oldObject('tenants/a/new.png', { createdAt: new Date(now.getTime() - 1000) }));
    const report = await service(storage).cleanup({
      prefix: '',
      references: [],
      inFlightKeys: new Set(['tenants/a/logo.png']),
      dryRun: false,
    });
    expect(report.entries[0]?.classification).toBe('in_flight');
    expect(report.entries[1]?.classification).toBe('too_new');
    expect(report.deleted).toBe(0);
  });

  it('is recoverable after a failed compensation: the object stays and the next run deletes it', async () => {
    const storage = new FakeStorage();
    storage.put(oldObject('exports/citizens/a.xlsx'));
    storage.failDeletes = 1;
    const first = await service(storage).cleanup({ prefix: '', references: [], dryRun: false });
    expect(first.deleted).toBe(0);
    expect(first.errors[0]).toContain('Error');
    expect(storage.objects.size).toBe(1);

    const second = await service(storage).cleanup({ prefix: '', references: [], dryRun: false });
    expect(second.deleted).toBe(1);
    expect(storage.objects.size).toBe(0);
  });

  it('does not delete an object replaced concurrently when a generation precondition exists', async () => {
    const storage = new FakeStorage();
    storage.put(oldObject('exports/citizens/a.xlsx', { generation: '1' }));
    storage.beforeDelete = (key) => {
      const current = storage.objects.get(key);
      if (current) storage.objects.set(key, { ...current, generation: '2' });
    };
    const report = await service(storage).cleanup({ prefix: '', references: [], dryRun: false });
    expect(report.deleted).toBe(0);
    expect(report.errors).toContain('exports/citizens/a.xlsx:precondition_failed');
    expect(storage.objects.get('exports/citizens/a.xlsx')?.generation).toBe('2');
  });

  it('rechecks references immediately before deleting', async () => {
    const storage = new FakeStorage();
    storage.put(oldObject('exports/citizens/a.xlsx'));
    const report = await service(storage).cleanup({
      prefix: '',
      references: [],
      dryRun: false,
      refreshReferences: async () => [reference('exports/citizens/a.xlsx')],
    });
    expect(report.deleted).toBe(0);
    expect(report.entries[0]?.reason).toBe('reference_appeared_before_delete');
    expect(storage.objects.size).toBe(1);
  });

  it('is safe to repeat and reports storage failures without losing evidence', async () => {
    const storage = new FakeStorage();
    storage.put(oldObject('exports/citizens/a.xlsx'));
    await service(storage).cleanup({ prefix: '', references: [], dryRun: false });
    const repeated = await service(storage).cleanup({ prefix: '', references: [], dryRun: false });
    expect(repeated.deleted).toBe(0);

    storage.failList = true;
    const failed = await service(storage).cleanup({ prefix: '', references: [], dryRun: false });
    expect(failed.errors).toHaveLength(1);
    expect(failed.deleted).toBe(0);
  });

  it('dry-run never performs a destructive operation', async () => {
    const storage = new FakeStorage();
    storage.put(oldObject('exports/citizens/a.xlsx'));
    const report = await service(storage).cleanup({ prefix: '', references: [], dryRun: true });
    expect(report.eligible).toBe(1);
    expect(report.deleted).toBe(0);
    expect(storage.deleted).toHaveLength(0);
  });
});
