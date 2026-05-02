#!/usr/bin/env python3
"""
AI Task Platform - Background Worker
Processes tasks from Redis queue and updates MongoDB.
"""

import os
import json
import time
import signal
import logging
from datetime import datetime, timezone
from typing import Optional

import redis
from pymongo import MongoClient
from pymongo.errors import PyMongoError
from dotenv import load_dotenv

load_dotenv()

# ─── Logging ─────────────────────────────────────────────────────────────────
logging.basicConfig(
    level=os.getenv("LOG_LEVEL", "INFO"),
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    datefmt="%Y-%m-%dT%H:%M:%S"
)
logger = logging.getLogger("worker")

# ─── Config ──────────────────────────────────────────────────────────────────
REDIS_URL = os.getenv("REDIS_URL", "redis://localhost:6379")
MONGO_URI = os.getenv("MONGODB_URI", "mongodb://localhost:27017/aitasks")
QUEUE_NAME = os.getenv("REDIS_QUEUE", "task_queue")
DEAD_LETTER_QUEUE = f"{QUEUE_NAME}:dead"
WORKER_ID = os.getenv("HOSTNAME", "worker-unknown")
POLL_TIMEOUT = int(os.getenv("POLL_TIMEOUT", "5"))

# ─── Graceful shutdown ────────────────────────────────────────────────────────
shutdown_requested = False

def handle_shutdown(signum, frame):
    global shutdown_requested
    logger.info(f"Shutdown signal received ({signum}). Finishing current task...")
    shutdown_requested = True

signal.signal(signal.SIGTERM, handle_shutdown)
signal.signal(signal.SIGINT, handle_shutdown)


# ─── Task Operations ─────────────────────────────────────────────────────────
def process_operation(operation: str, input_text: str) -> dict:
    """Execute the requested text operation and return result with logs."""
    logs = []

    def log(msg: str, level: str = "info"):
        logs.append({
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "level": level,
            "message": msg
        })
        logger.info(f"[task-log] {msg}")

    log(f"Worker {WORKER_ID} starting operation: {operation}")
    log(f"Input length: {len(input_text)} characters")

    if operation == "uppercase":
        result = input_text.upper()
        log("Converted text to uppercase")

    elif operation == "lowercase":
        result = input_text.lower()
        log("Converted text to lowercase")

    elif operation == "reverse":
        result = input_text[::-1]
        log("Reversed the string")

    elif operation == "word_count":
        words = input_text.split()
        word_count = len(words)
        unique_words = len(set(w.lower() for w in words))
        char_count = len(input_text)
        char_no_spaces = len(input_text.replace(" ", ""))
        result = {
            "word_count": word_count,
            "unique_words": unique_words,
            "char_count": char_count,
            "char_count_no_spaces": char_no_spaces,
            "sentence_count": input_text.count('.') + input_text.count('!') + input_text.count('?'),
            "avg_word_length": round(char_no_spaces / word_count, 2) if word_count > 0 else 0
        }
        log(f"Word count: {word_count}, unique: {unique_words}")

    else:
        raise ValueError(f"Unknown operation: {operation}")

    log(f"Operation completed successfully")
    return {"result": result, "logs": logs}


# ─── Worker ──────────────────────────────────────────────────────────────────
class TaskWorker:
    def __init__(self):
        self.redis_client = None
        self.mongo_client = None
        self.db = None
        self.tasks_collection = None

    def connect(self):
        """Connect to Redis and MongoDB with retry logic."""
        # Redis connection
        max_retries = 10
        for attempt in range(max_retries):
            try:
                self.redis_client = redis.from_url(
                    REDIS_URL,
                    decode_responses=True,
                    socket_connect_timeout=5,
                    socket_timeout=5,
                    retry_on_timeout=True,
                    health_check_interval=30
                )
                self.redis_client.ping()
                logger.info("Connected to Redis")
                break
            except redis.RedisError as e:
                if attempt == max_retries - 1:
                    raise
                wait = min(2 ** attempt, 30)
                logger.warning(f"Redis connect attempt {attempt + 1} failed: {e}. Retry in {wait}s")
                time.sleep(wait)

        # MongoDB connection
        for attempt in range(max_retries):
            try:
                self.mongo_client = MongoClient(MONGO_URI, serverSelectionTimeoutMS=5000)
                self.mongo_client.admin.command('ping')
                self.db = self.mongo_client.get_default_database()
                self.tasks_collection = self.db["tasks"]
                logger.info("Connected to MongoDB")
                break
            except PyMongoError as e:
                if attempt == max_retries - 1:
                    raise
                wait = min(2 ** attempt, 30)
                logger.warning(f"MongoDB connect attempt {attempt + 1} failed: {e}. Retry in {wait}s")
                time.sleep(wait)

    def update_task(self, task_id: str, update: dict):
        """Update a task document in MongoDB."""
        from bson import ObjectId
        self.tasks_collection.update_one(
            {"_id": ObjectId(task_id)},
            {"$set": update}
        )

    def push_log(self, task_id: str, log_entry: dict):
        """Append a log entry to a task."""
        from bson import ObjectId
        self.tasks_collection.update_one(
            {"_id": ObjectId(task_id)},
            {"$push": {"logs": log_entry}}
        )

    def process_job(self, payload: str):
        """Process a single job from the queue."""
        task_id = None
        try:
            job = json.loads(payload)
            task_id = job["taskId"]
            logger.info(f"Processing task {task_id}")

            # Mark as running
            self.update_task(task_id, {
                "status": "running",
                "startedAt": datetime.now(timezone.utc)
            })
            self.push_log(task_id, {
                "timestamp": datetime.now(timezone.utc),
                "level": "info",
                "message": f"Worker {WORKER_ID} picked up task"
            })

            # Fetch task from DB
            from bson import ObjectId
            task = self.tasks_collection.find_one({"_id": ObjectId(task_id)})
            if not task:
                raise ValueError(f"Task {task_id} not found in database")

            # Simulate processing time for realism
            time.sleep(0.5)

            # Execute operation
            output = process_operation(task["operation"], task["inputText"])

            # Save success
            self.update_task(task_id, {
                "status": "success",
                "result": output["result"],
                "completedAt": datetime.now(timezone.utc)
            })
            for log in output["logs"]:
                self.push_log(task_id, log)

            self.push_log(task_id, {
                "timestamp": datetime.now(timezone.utc),
                "level": "info",
                "message": "Task completed successfully"
            })
            logger.info(f"Task {task_id} completed successfully")

        except Exception as e:
            logger.error(f"Task {task_id} failed: {e}", exc_info=True)
            if task_id:
                try:
                    self.update_task(task_id, {
                        "status": "failed",
                        "errorMessage": str(e),
                        "completedAt": datetime.now(timezone.utc)
                    })
                    self.push_log(task_id, {
                        "timestamp": datetime.now(timezone.utc),
                        "level": "error",
                        "message": f"Task failed: {str(e)}"
                    })
                except Exception as update_err:
                    logger.error(f"Failed to update task {task_id} failure status: {update_err}")

                # Move to dead letter queue for inspection
                try:
                    self.redis_client.rpush(DEAD_LETTER_QUEUE, payload)
                except Exception:
                    pass

    def run(self):
        """Main worker loop."""
        logger.info(f"Worker {WORKER_ID} started. Listening on queue: {QUEUE_NAME}")

        while not shutdown_requested:
            try:
                # Blocking pop with timeout (BRPOP = right pop from queue, left push = LPUSH)
                result = self.redis_client.blpop(QUEUE_NAME, timeout=POLL_TIMEOUT)
                if result:
                    _, payload = result
                    self.process_job(payload)
            except redis.RedisError as e:
                logger.error(f"Redis error in main loop: {e}")
                time.sleep(5)
                # Attempt reconnect
                try:
                    self.redis_client.ping()
                except Exception:
                    logger.warning("Redis reconnecting...")
                    time.sleep(5)
            except Exception as e:
                logger.error(f"Unexpected error in main loop: {e}", exc_info=True)
                time.sleep(2)

        logger.info(f"Worker {WORKER_ID} shutting down gracefully")


if __name__ == "__main__":
    worker = TaskWorker()
    worker.connect()
    worker.run()
