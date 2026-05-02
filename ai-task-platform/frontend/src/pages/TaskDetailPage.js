import React, { useState, useEffect, useCallback } from 'react';
import { useParams, Link } from 'react-router-dom';
import { tasksApi } from '../api';

function StatusBadge({ status }) {
  return (
    <span className={`badge badge-${status}`}>
      <span className="badge-dot" />{status}
    </span>
  );
}

export default function TaskDetailPage() {
  const { id } = useParams();
  const [task, setTask] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const fetchTask = useCallback(async () => {
    try {
      const res = await tasksApi.get(id);
      setTask(res.data.task);
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to load task');
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    fetchTask();
    // Poll while task is pending or running
    const interval = setInterval(() => {
      if (task && (task.status === 'pending' || task.status === 'running')) {
        fetchTask();
      }
    }, 2000);
    return () => clearInterval(interval);
  }, [fetchTask, task?.status]);

  if (loading) return (
    <div className="page">
      <div className="loading-screen"><div className="spinner" /></div>
    </div>
  );

  if (error) return (
    <div className="page">
      <main className="task-detail">
        <Link to="/dashboard" className="back-link">← Back</Link>
        <div className="alert-error">{error}</div>
      </main>
    </div>
  );

  const isWordCount = task.operation === 'word_count' && typeof task.result === 'object';

  return (
    <div className="page">
      <nav className="navbar">
        <Link to="/dashboard" className="navbar-brand">⬡ AI Task Platform</Link>
      </nav>

      <main className="task-detail">
        <Link to="/dashboard" className="back-link">← Back to Dashboard</Link>

        <div className="detail-card">
          <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16 }}>
            <h1 className="detail-title">{task.title}</h1>
            <StatusBadge status={task.status} />
          </div>

          <div className="detail-meta">
            <span>Operation: <strong>{task.operation}</strong></span>
            <span>Created: {new Date(task.createdAt).toLocaleString()}</span>
            {task.startedAt && <span>Started: {new Date(task.startedAt).toLocaleString()}</span>}
            {task.completedAt && <span>Completed: {new Date(task.completedAt).toLocaleString()}</span>}
          </div>

          <div className="detail-section-title">Input Text</div>
          <div className="result-box" style={{ color: 'var(--text-muted)' }}>{task.inputText}</div>

          {task.status === 'success' && task.result !== null && (
            <>
              <div className="detail-section-title">Result</div>
              {isWordCount ? (
                <div className="result-stats">
                  {Object.entries(task.result).map(([key, val]) => (
                    <div className="stat-box" key={key}>
                      <div className="stat-value">{val}</div>
                      <div className="stat-label">{key.replace(/_/g, ' ')}</div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="result-box">{task.result}</div>
              )}
            </>
          )}

          {task.status === 'failed' && task.errorMessage && (
            <>
              <div className="detail-section-title">Error</div>
              <div className="result-box" style={{ color: 'var(--error)' }}>{task.errorMessage}</div>
            </>
          )}

          {task.status === 'pending' && (
            <div style={{ marginTop: 20, color: 'var(--text-muted)', fontFamily: 'var(--font-mono)', fontSize: 13 }}>
              ⏳ Task is queued. Waiting for a worker to pick it up...
            </div>
          )}

          {task.status === 'running' && (
            <div style={{ marginTop: 20, color: 'var(--accent)', fontFamily: 'var(--font-mono)', fontSize: 13 }}>
              ⚡ Worker is processing your task...
            </div>
          )}
        </div>

        {/* Logs */}
        {task.logs && task.logs.length > 0 && (
          <div className="detail-card">
            <div className="panel-title">// Execution Logs</div>
            <div className="logs-box">
              {task.logs.map((log, i) => (
                <div className="log-entry" key={i}>
                  <span className="log-time">
                    {new Date(log.timestamp).toLocaleTimeString()}
                  </span>
                  <span className={`log-level-${log.level}`}>[{log.level.toUpperCase()}]</span>
                  <span className="log-msg">{log.message}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
