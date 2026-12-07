// server/migrations/002_hash_plaintext_link_passwords.js
const bcrypt = require('bcryptjs');

const BCRYPT_PATTERN = /^\$2[aby]\$/;

module.exports = {
  version: '002',
  name: 'hash_plaintext_link_passwords',
  reversible: false,
  rollbackLimitation:
    'Bcrypt password hashing is cryptographically one-way; rollback requires restoring a pre-migration database backup.',

  async up({ connection, dryRun = false }) {
    const linksColl = connection.db.collection('links');
    const cursor = linksColl.find({ password: { $ne: null } });

    let scanned = 0;
    let plaintextFound = 0;
    let alreadyHashed = 0;
    let hashed = 0;
    let emptyCleared = 0;

    for await (const doc of cursor) {
      scanned += 1;
      if (typeof doc.password !== 'string') continue;

      if (doc.password.length === 0) {
        if (!dryRun) {
          await linksColl.updateOne({ _id: doc._id }, { $set: { password: null } });
        }
        emptyCleared += 1;
        continue;
      }

      if (BCRYPT_PATTERN.test(doc.password)) {
        alreadyHashed += 1;
        continue;
      }

      plaintextFound += 1;
      if (!dryRun) {
        const digest = await bcrypt.hash(doc.password, 10);
        await linksColl.updateOne(
          { _id: doc._id },
          {
            $set: { password: digest },
            $inc: { passwordVersion: 1 },
          }
        );
        hashed += 1;
      }
    }

    return {
      scanned,
      plaintextFound,
      alreadyHashed,
      hashed,
      emptyCleared,
      dryRun: Boolean(dryRun),
    };
  },

  async down() {
    throw new Error(
      `Migration ${this.version} (${this.name}) is non-reversible: ${this.rollbackLimitation}`
    );
  },
};
