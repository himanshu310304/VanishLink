// server/migrations/003_backfill_link_defaults.js
const MAX_ROLLBACK_SNAPSHOTS = 1000;

module.exports = {
  version: '003',
  name: 'backfill_link_defaults',
  reversible: true,
  rollbackLimitation:
    'Supports reverting normalized ownerEmail/createdBy/maxClicks/default scalar fields recorded in ledger up to 1000 documents.',

  async up({ connection, dryRun = false }) {
    const db = connection.db;
    const linksColl = db.collection('links');
    const usersColl = db.collection('users');
    const userCache = new Map();

    const cursor = linksColl.find({});
    let scanned = 0;
    let wouldModify = 0;
    let modified = 0;
    let ownershipLinked = 0;
    let preservedProtectedLinks = 0;
    const rollbackOps = [];
    let rollbackTruncated = false;

    for await (const doc of cursor) {
      scanned += 1;
      if (doc.password || doc.isRecipientBound) {
        preservedProtectedLinks += 1;
      }

      const $set = {};
      const priorFields = {};
      const unsetFields = [];

      if (typeof doc.ownerEmail === 'string') {
        const normalized = doc.ownerEmail.trim().toLowerCase();
        if (normalized !== doc.ownerEmail) {
          priorFields.ownerEmail = doc.ownerEmail;
          $set.ownerEmail = normalized || null;
        }
      }

      const resolvedEmail =
        typeof $set.ownerEmail === 'string'
          ? $set.ownerEmail
          : typeof doc.ownerEmail === 'string'
          ? doc.ownerEmail.trim().toLowerCase()
          : '';

      if ((doc.createdBy === null || doc.createdBy === undefined) && resolvedEmail) {
        if (!userCache.has(resolvedEmail)) {
          const matched = await usersColl.findOne(
            { email: resolvedEmail },
            { projection: { _id: 1 } }
          );
          userCache.set(resolvedEmail, matched ? matched._id : null);
        }
        const matchedId = userCache.get(resolvedEmail);
        if (matchedId) {
          priorFields.createdBy = doc.createdBy === undefined ? '__UNSET__' : doc.createdBy;
          $set.createdBy = matchedId;
          ownershipLinked += 1;
        }
      }

      if (doc.visibility === null || doc.visibility === undefined) {
        unsetFields.push('visibility');
        $set.visibility = doc.isRecipientBound ? 'private' : 'public';
      }

      if (doc.status === null || doc.status === undefined) {
        unsetFields.push('status');
        $set.status = 'active';
      }

      if (doc.moderationStatus === null || doc.moderationStatus === undefined) {
        unsetFields.push('moderationStatus');
        $set.moderationStatus = 'clean';
      }

      if (doc.clicks === null || doc.clicks === undefined) {
        unsetFields.push('clicks');
        $set.clicks = 0;
      }

      if (doc.passwordVersion === null || doc.passwordVersion === undefined) {
        unsetFields.push('passwordVersion');
        $set.passwordVersion = 0;
      }

      if (doc.isOneTime === true && (!Number.isFinite(doc.maxClicks) || doc.maxClicks < 1)) {
        priorFields.maxClicks = doc.maxClicks === undefined ? '__UNSET__' : doc.maxClicks;
        $set.maxClicks = 1;
      } else if (doc.maxClicks === null || doc.maxClicks === undefined) {
        unsetFields.push('maxClicks');
        $set.maxClicks = 0;
      }

      if (Object.keys($set).length === 0) continue;

      wouldModify += 1;
      if (rollbackOps.length < MAX_ROLLBACK_SNAPSHOTS) {
        rollbackOps.push({
          _id: doc._id,
          priorFields,
          unsetFields,
        });
      } else {
        rollbackTruncated = true;
      }

      if (!dryRun) {
        await linksColl.updateOne({ _id: doc._id }, { $set });
        modified += 1;
      }
    }

    return {
      scanned,
      wouldModify,
      modified,
      ownershipLinked,
      preservedProtectedLinks,
      rollbackTruncated,
      rollbackOps: dryRun ? [] : rollbackOps,
      dryRun: Boolean(dryRun),
    };
  },

  async down({ connection, ledgerRecord }) {
    const stats = ledgerRecord?.stats || {};
    if (stats.rollbackTruncated) {
      throw new Error(
        'Migration 003 affected more than 1000 documents; automatic partial rollback refused to preserve data integrity.'
      );
    }

    const linksColl = connection.db.collection('links');
    const ops = Array.isArray(stats.rollbackOps) ? stats.rollbackOps : [];
    let reverted = 0;

    for (const op of ops) {
      const $set = {};
      const $unset = {};
      for (const [key, prev] of Object.entries(op.priorFields || {})) {
        if (prev === '__UNSET__') $unset[key] = '';
        else $set[key] = prev;
      }
      for (const key of op.unsetFields || []) {
        $unset[key] = '';
      }

      const update = {};
      if (Object.keys($set).length > 0) update.$set = $set;
      if (Object.keys($unset).length > 0) update.$unset = $unset;
      if (Object.keys(update).length > 0) {
        await linksColl.updateOne({ _id: op._id }, update);
        reverted += 1;
      }
    }

    return { reverted };
  },
};
