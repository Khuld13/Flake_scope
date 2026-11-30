import mongoose from 'mongoose';

const testCaseSchema = new mongoose.Schema({
  workspaceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Workspace', required: true },
  repository: { type: String, required: true, index: true },
  name: { type: String, required: true, trim: true },
  filePath: { type: String, required: true },
  framework: { type: String, required: true },
  classification: { type: String, enum: ['stable', 'flaky', 'new-failure'], default: 'stable' },
  failureRate: { type: Number, min: 0, max: 100, default: 0 },
  lastSeenAt: Date,
  resultHistory: [{
    status: { type: String, enum: ['passed', 'failed', 'skipped'], required: true },
    runId: { type: mongoose.Schema.Types.ObjectId, required: true },
    observedAt: { type: Date, required: true },
    failureFingerprint: { type: String, default: '' }
  }]
}, { timestamps: true });

testCaseSchema.index({ workspaceId: 1, repository: 1, filePath: 1, name: 1 }, { unique: true });

export const TestCase = mongoose.model('TestCase', testCaseSchema);
