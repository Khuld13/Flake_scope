import mongoose from 'mongoose';

const testRunSchema = new mongoose.Schema({
  workspaceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Workspace', required: true, index: true },
  repository: { type: String, required: true, trim: true },
  branch: { type: String, required: true, trim: true },
  commit: { type: String, required: true, trim: true },
  runner: { type: String, required: true, trim: true },
  origin: { type: String, enum: ['manual', 'github-actions'], default: 'manual' },
  startedAt: { type: Date, required: true },
  durationSeconds: { type: Number, min: 0, default: 0 },
  totalTests: { type: Number, min: 0, default: 0 },
  passed: { type: Number, min: 0, default: 0 },
  failed: { type: Number, min: 0, default: 0 },
  flaky: { type: Number, min: 0, default: 0 },
  status: { type: String, enum: ['passed', 'failed', 'unstable'], required: true },
  testResults: [{
    testCaseId: { type: mongoose.Schema.Types.ObjectId, ref: 'TestCase' },
    name: { type: String, required: true },
    suitePath: { type: String, required: true },
    status: { type: String, enum: ['passed', 'failed', 'skipped'], required: true },
    durationMs: { type: Number, min: 0, default: 0 },
    failureMessage: { type: String, default: '' },
    failureFingerprint: { type: String, default: '' }
  }]
}, { timestamps: true });

testRunSchema.index({ workspaceId: 1, startedAt: -1 });

export const TestRun = mongoose.model('TestRun', testRunSchema);
