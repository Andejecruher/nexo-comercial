import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { UserRepository } from '../../repositories/user.repository';
import type { PrismaService } from '../../services/prisma.service';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

/**
 * Phase 2.7F.0 — administrative password change.
 *
 * A credential change used for account recovery must not leave sessions
 * created with the old credential usable. The revocation, the password write
 * and the invalidation intent share one transaction; non-credential updates
 * never revoke sessions.
 */
const admin = new PrismaClient();
const database = `pwd_revoke_${randomUUID().replace(/-/g, '')}`;
const suffix = randomUUID().slice(0, 8);
let db: PrismaClient;
let users: UserRepository;
let userId: string;
let otherUserId: string;

async function makeUser(key: string): Promise<string> {
  return (
    await db.user.create({
      data: {
        email: `pwd-${key}-${suffix}@example.test`,
        hashedPassword: 'old-hash',
        isActive: true,
      },
    })
  ).id;
}

async function makeSession(targetUserId: string, device: string): Promise<string> {
  return (
    await db.refreshSession.create({
      data: {
        userId: targetUserId,
        deviceId: device,
        jti: randomUUID(),
        tokenHash: `hash-${device}-${suffix}`,
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    })
  ).id;
}

beforeAll(async () => {
  const url = await migrateIsolatedDatabase(admin, database);
  db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  users = new UserRepository(db as unknown as PrismaService);
  userId = await makeUser('target');
  otherUserId = await makeUser('other');
}, 60_000);

afterAll(async () => {
  await db.$disconnect();
  await dropIsolatedDatabase(admin, database);
  await admin.$disconnect();
});

describe('administrative password change', () => {
  it('revokes every session of the user and records the invalidation', async () => {
    const first = await makeSession(userId, 'device-a');
    const second = await makeSession(userId, 'device-b');
    const untouched = await makeSession(otherUserId, 'device-c');

    await users.updateFields(userId, { hashedPassword: 'new-hash' });

    expect(await db.refreshSession.count({ where: { id: { in: [first, second] } } })).toBe(0);
    // Not a global revocation: another user's session survives.
    expect(await db.refreshSession.count({ where: { id: untouched } })).toBe(1);
    expect(
      await db.authorizationInvalidationEvent.count({
        where: { subject: 'user', subjectId: userId, reason: 'password.reset' },
      }),
    ).toBe(1);
    expect(
      (await db.user.findUniqueOrThrow({ where: { id: userId } })).hashedPassword,
    ).toBe('new-hash');
  });

  it('does not revoke sessions for a non-credential update', async () => {
    const session = await makeSession(userId, 'device-d');
    await users.updateFields(userId, { fullName: 'Renamed' });
    expect(await db.refreshSession.count({ where: { id: session } })).toBe(1);
  });
});
