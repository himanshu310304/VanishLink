// server/models/SchemaMigration.js
const mongoose = require('mongoose');

const schemaMigrationSchema = new mongoose.Schema(
  {
    version: { type: String, required: true, unique: true, trim: true },
    name: { type: String, required: true, trim: true },
    checksum: { type: String, required: true },
    reversible: { type: Boolean, default: false },
    appliedAt: { type: Date, default: Date.now },
    stats: { type: mongoose.Schema.Types.Mixed, default: {} },
  },
  {
    collection: 'schema_migrations',
    timestamps: false,
  }
);

module.exports =
  mongoose.models.SchemaMigration ||
  mongoose.model('SchemaMigration', schemaMigrationSchema);
