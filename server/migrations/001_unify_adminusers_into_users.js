// server/migrations/001_unify_adminusers_into_users.js
const LEGACY_COLLECTION = 'adminusers';

function normalizeRole(rawRole) {
  if (rawRole === 'regular') return 'user';
  if (rawRole === 'admin' || rawRole === 'premium' || rawRole === 'user') return rawRole;
  return 'user';
}

function mergeRole(existingRole, legacyRole) {
  if (existingRole === 'admin' || legacyRole === 'admin') return 'admin';
  if (existingRole === 'premium' || legacyRole === 'premium') return 'premium';
  return existingRole || legacyRole || 'user';
}

module.exports = {
  version: '001',
  name: 'unify_adminusers_into_users',
  reversible: false,
  rollbackLimitation:
    'Legacy adminusers collection merge alters/creates authoritative User records and increments tokenVersion; rollback requires restoring a pre-migration database snapshot.',

  async up({ connection, dryRun = false }) {
    const db = connection.db;
    const collections = await db.listCollections({ name: LEGACY_COLLECTION }).toArray();
    if (collections.length === 0) {
      return {
        legacyCollectionPresent: false,
        scanned: 0,
        plannedUpdates: 0,
        plannedCreates: 0,
        updated: 0,
        created: 0,
        bannedApplied: 0,
        skippedInvalid: 0,
        dryRun: Boolean(dryRun),
      };
    }

    const legacyDocs = await db.collection(LEGACY_COLLECTION).find({}).toArray();
    const usersColl = db.collection('users');

    let scanned = 0;
    let plannedUpdates = 0;
    let plannedCreates = 0;
    let updated = 0;
    let created = 0;
    let bannedApplied = 0;
    let skippedInvalid = 0;

    for (const doc of legacyDocs) {
      scanned += 1;
      const email = typeof doc.email === 'string' ? doc.email.trim().toLowerCase() : '';
      if (!email || !email.includes('@')) {
        skippedInvalid += 1;
        continue;
      }

      const mappedRole = normalizeRole(doc.role);
      const isBanned = doc.status === 'banned';
      const existing = await usersColl.findOne({ email });

      if (existing) {
        plannedUpdates += 1;
        if (isBanned) bannedApplied += 1;

        if (!dryRun) {
          const nextRole = mergeRole(existing.role, mappedRole);
          const nextStatus = isBanned ? 'banned' : (existing.status || 'active');
          const setFields = {
            role: nextRole,
            status: nextStatus,
          };

          if (doc.avatarColor) setFields.avatarColor = doc.avatarColor;
          if (doc.timezone) setFields.timezone = doc.timezone;
          if (doc.notificationSettings) setFields.notificationSettings = doc.notificationSettings;
          if (doc.defaultSettings) setFields.defaultSettings = doc.defaultSettings;
          if (doc.privacy) setFields.privacy = doc.privacy;
          if (doc.securitySettings) setFields.securitySettings = doc.securitySettings;
          if (doc.autoDestructRules) setFields.autoDestructRules = doc.autoDestructRules;
          if (typeof doc.twoFactorEnabled === 'boolean') {
            setFields.twoFactorEnabled = doc.twoFactorEnabled;
          }

          const updateDoc = { $set: setFields };
          if (isBanned && existing.status !== 'banned') {
            updateDoc.$inc = { tokenVersion: 1 };
          }
          await usersColl.updateOne({ _id: existing._id }, updateDoc);
          updated += 1;
        }
      } else {
        plannedCreates += 1;
        if (isBanned) bannedApplied += 1;

        if (!dryRun) {
          const now = new Date();
          await usersColl.insertOne({
            name: doc.name || email.split('@')[0],
            email,
            password: null,
            googleId: null,
            role: mappedRole,
            status: isBanned ? 'banned' : 'active',
            tokenVersion: 0,
            avatarColor: doc.avatarColor || '#10B981',
            timezone: doc.timezone || 'UTC',
            notificationSettings: doc.notificationSettings || {},
            defaultSettings: doc.defaultSettings || {},
            privacy: doc.privacy || {},
            securitySettings: doc.securitySettings || {},
            autoDestructRules: doc.autoDestructRules || {},
            twoFactorEnabled: Boolean(doc.twoFactorEnabled),
            lastLoginAt: doc.lastLoginAt || null,
            createdAt: doc.createdAt || now,
            updatedAt: now,
          });
          created += 1;
        }
      }
    }

    return {
      legacyCollectionPresent: true,
      scanned,
      plannedUpdates,
      plannedCreates,
      updated,
      created,
      bannedApplied,
      skippedInvalid,
      dryRun: Boolean(dryRun),
    };
  },

  async down() {
    throw new Error(
      `Migration ${this.version} (${this.name}) is non-reversible: ${this.rollbackLimitation}`
    );
  },
};
