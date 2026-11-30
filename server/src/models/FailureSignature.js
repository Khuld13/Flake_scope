import mongoose from 'mongoose';

const failureSignatureSchema = new mongoose.Schema({
  workspaceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Workspace', required: true },
  fingerprint: { type: String, required: true },
  summary: { type: String, required: true, trim: true },
  normalizedMessage: { type: String, required: true },
  sampleMessage: { type: String, default: '' },
  occurrences: { type: Number, min: 1, default: 1 },
  repositories: [{ type: String }],
  tests: [{
    testCaseId: { type: mongoose.Schema.Types.ObjectId, ref: 'TestCase', required: true },
    name: { type: String, required: true },
    filePath: { type: String, required: true },
    occurrences: { type: Number, min: 1, default: 1 },
    lastSeenAt: { type: Date, required: true }
  }],
  runs: [{ type: mongoose.Schema.Types.ObjectId, ref: 'TestRun' }],
  firstSeenAt: { type: Date, required: true },
  lastSeenAt: { type: Date, required: true }
}, { timestamps: true });

failureSignatureSchema.index({ workspaceId: 1, lastSeenAt: -1 });
failureSignatureSchema.index({ workspaceId: 1, fingerprint: 1 }, { unique: true });

export const FailureSignature = mongoose.model('FailureSignature', failureSignatureSchema);
