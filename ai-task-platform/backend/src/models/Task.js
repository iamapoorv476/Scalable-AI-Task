const mongoose = require('mongoose');

const logEntrySchema = new mongoose.Schema({
  timestamp: { type: Date, default: Date.now },
  level: { type: String, enum: ['info', 'warn', 'error'], default: 'info' },
  message: { type: String, required: true }
}, { _id: false });

const taskSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true
  },
  title: {
    type: String,
    required: true,
    trim: true,
    maxlength: 200
  },
  inputText: {
    type: String,
    required: true,
    maxlength: 10000
  },
  operation: {
    type: String,
    required: true,
    enum: ['uppercase', 'lowercase', 'reverse', 'word_count']
  },
  status: {
    type: String,
    enum: ['pending', 'running', 'success', 'failed'],
    default: 'pending',
    index: true
  },
  result: {
    type: mongoose.Schema.Types.Mixed,
    default: null
  },
  logs: [logEntrySchema],
  errorMessage: {
    type: String,
    default: null
  },
  startedAt: { type: Date, default: null },
  completedAt: { type: Date, default: null },
  createdAt: {
    type: Date,
    default: Date.now,
    index: true
  }
});

// Compound indexes for common queries
taskSchema.index({ userId: 1, createdAt: -1 });
taskSchema.index({ userId: 1, status: 1 });
taskSchema.index({ status: 1, createdAt: 1 }); // For worker polling fallback

module.exports = mongoose.model('Task', taskSchema);
