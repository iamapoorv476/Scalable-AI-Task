const express = require('express');
const Task = require('../models/Task');
const authMiddleware = require('../middleware/auth');
const { getRedisClient } = require('../utils/redis');
const logger = require('../utils/logger');

const router = express.Router();

const VALID_OPERATIONS = ['uppercase', 'lowercase', 'reverse', 'word_count'];
const QUEUE_NAME = process.env.REDIS_QUEUE || 'task_queue';

// Create a new task
router.post('/', authMiddleware, async (req, res) => {
  try {
    const { title, inputText, operation } = req.body;

    if (!title || !inputText || !operation) {
      return res.status(400).json({ error: 'Title, inputText, and operation are required' });
    }

    if (!VALID_OPERATIONS.includes(operation)) {
      return res.status(400).json({
        error: `Invalid operation. Must be one of: ${VALID_OPERATIONS.join(', ')}`
      });
    }

    if (inputText.length > 10000) {
      return res.status(400).json({ error: 'Input text must be under 10,000 characters' });
    }

    const task = new Task({
      userId: req.user._id,
      title,
      inputText,
      operation,
      status: 'pending',
      logs: [{ level: 'info', message: 'Task created and queued for processing' }]
    });
    await task.save();

    // Push to Redis queue
    const redis = getRedisClient();
    const jobPayload = JSON.stringify({ taskId: task._id.toString() });
    await redis.rpush(QUEUE_NAME, jobPayload);

    logger.info(`Task ${task._id} created and queued`);
    res.status(201).json({ task });
  } catch (err) {
    logger.error('Task creation error:', err);
    res.status(500).json({ error: 'Failed to create task' });
  }
});

// Get all tasks for current user
router.get('/', authMiddleware, async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit) || 20));
    const status = req.query.status;

    const filter = { userId: req.user._id };
    if (status && VALID_OPERATIONS.includes(status)) {
      filter.status = status;
    }

    const [tasks, total] = await Promise.all([
      Task.find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .select('-logs'), // Exclude logs in list view for performance
      Task.countDocuments(filter)
    ]);

    res.json({
      tasks,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit)
      }
    });
  } catch (err) {
    logger.error('Task list error:', err);
    res.status(500).json({ error: 'Failed to retrieve tasks' });
  }
});

// Get a single task with full logs
router.get('/:id', authMiddleware, async (req, res) => {
  try {
    const task = await Task.findOne({ _id: req.params.id, userId: req.user._id });
    if (!task) {
      return res.status(404).json({ error: 'Task not found' });
    }
    res.json({ task });
  } catch (err) {
    logger.error('Task fetch error:', err);
    res.status(500).json({ error: 'Failed to retrieve task' });
  }
});

// Delete a task
router.delete('/:id', authMiddleware, async (req, res) => {
  try {
    const task = await Task.findOneAndDelete({ _id: req.params.id, userId: req.user._id });
    if (!task) {
      return res.status(404).json({ error: 'Task not found' });
    }
    res.json({ message: 'Task deleted' });
  } catch (err) {
    logger.error('Task delete error:', err);
    res.status(500).json({ error: 'Failed to delete task' });
  }
});

module.exports = router;
