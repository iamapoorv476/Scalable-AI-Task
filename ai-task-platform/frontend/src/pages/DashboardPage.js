import React, { useState, useEffect, useCallback } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { tasksApi } from '../api';

const OPERATIONS = [
  { value: 'uppercase', label: 'Uppercase' },
  { value: 'lowercase', label: 'Lowercase' },
  { value: 'reverse', label: 'Reverse String' },
  { value: 'word_count', label: 'Word Count' }
];

function StatusBadge({ status }) {
  return (
    <span className={`badge badge-${status}`}>
      <span className="badge-dot" />
      {status}
    </span>
  );
}

function TaskCard({ task, onDelete }) {
  const navigate = useNavigate();
  const [deleting, setDeleting] = useState(false);

  const handleDelete = async (e) => {
    e.preventDefault(); e.stopPropagation();
    if (!window.confirm('Delete this task?')) return;
    setDeleting(true);
    try {
      await tasksApi.delete(task._id);
      onDelete(task._id);
    } catch { setDeleting(false); }
  };

  return (
    <div className="task-card" onClick={() => navigate(`/tasks/${task._id}`)}>
      <div className="task-card-body">
        <div className="task-card-title">{task.title}</div>
        <div className="task-card-meta">
          {task.operation} · {new Date(task.createdAt).toLocaleString()}
        </div>
      </div>
      <div className="task-card-actions">
        <StatusBadge status={task.status} />
        <button
          className="btn btn-sm btn-danger"
          onClick={handleDelete}
          disabled={deleting}
        >
          {deleting ? '...' : 'Del'}
        </button>
      </div>
    </div>
  );
}

export default function DashboardPage() {
  const { user, logout } = useAuth();
  const [tasks, setTasks] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, pages: 1 });
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');
  const [form, setForm] = useState({ title: '', inputText: '', operation: 'uppercase' });

  const fetchTasks = useCallback(async (page = 1) => {
    try {
      const res = await tasksApi.list({ page, limit: 20 });
      setTasks(res.data.tasks);
      setPagination(res.data.pagination);
    } catch {
      // silent
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchTasks();
    // Poll for status updates every 3 seconds
    const interval = setInterval(() => fetchTasks(pagination.page), 3000);
    return () => clearInterval(interval);
  }, [fetchTasks, pagination.page]);

  const handleCreate = async (e) => {
    e.preventDefault();
    setError(''); setCreating(true);
    try {
      const res = await tasksApi.create(form);
      setTasks(prev => [res.data.task, ...prev]);
      setForm({ title: '', inputText: '', operation: 'uppercase' });
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to create task');
    } finally {
      setCreating(false);
    }
  };

  const handleDelete = (id) => {
    setTasks(prev => prev.filter(t => t._id !== id));
  };

  return (
    <div className="page">
      <nav className="navbar">
        <Link to="/dashboard" className="navbar-brand">⬡ AI Task Platform</Link>
        <div className="navbar-actions">
          <span className="navbar-user">{user?.username}</span>
          <button className="btn btn-ghost btn-sm" onClick={logout}>Logout</button>
        </div>
      </nav>

      <main className="dashboard">
        <div className="dashboard-header">
          <div>
            <h1 className="dashboard-title">Task Queue</h1>
            <p className="dashboard-subtitle">{tasks.length} task(s) · auto-refreshes every 3s</p>
          </div>
        </div>

        {/* Create Task */}
        <div className="create-task-panel">
          <div className="panel-title">// New Task</div>
          {error && <div className="alert-error">{error}</div>}
          <form onSubmit={handleCreate}>
            <div className="form-row">
              <div className="form-group">
                <label className="form-label">Title</label>
                <input
                  className="form-input" required
                  value={form.title}
                  onChange={e => setForm(f => ({ ...f, title: e.target.value }))}
                  placeholder="My task name"
                />
              </div>
              <div className="form-group">
                <label className="form-label">Operation</label>
                <select
                  className="form-select"
                  value={form.operation}
                  onChange={e => setForm(f => ({ ...f, operation: e.target.value }))}
                >
                  {OPERATIONS.map(op => (
                    <option key={op.value} value={op.value}>{op.label}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="form-group">
              <label className="form-label">Input Text</label>
              <textarea
                className="form-textarea" required
                value={form.inputText}
                onChange={e => setForm(f => ({ ...f, inputText: e.target.value }))}
                placeholder="Enter text to process..."
                rows={4}
              />
            </div>
            <button className="btn btn-primary" type="submit" disabled={creating}>
              {creating ? 'Creating...' : '▶ Run Task'}
            </button>
          </form>
        </div>

        {/* Task List */}
        {loading ? (
          <div style={{ textAlign: 'center', padding: '40px', color: 'var(--text-muted)' }}>
            Loading tasks...
          </div>
        ) : tasks.length === 0 ? (
          <div className="task-empty">
            <div className="task-empty-icon">⬡</div>
            <p>No tasks yet. Create one above to get started.</p>
          </div>
        ) : (
          <div className="task-list">
            {tasks.map(task => (
              <TaskCard key={task._id} task={task} onDelete={handleDelete} />
            ))}
          </div>
        )}

        {/* Pagination */}
        {pagination.pages > 1 && (
          <div className="pagination">
            <button
              className="btn btn-ghost btn-sm"
              disabled={pagination.page <= 1}
              onClick={() => fetchTasks(pagination.page - 1)}
            >← Prev</button>
            <span style={{ color: 'var(--text-muted)', fontSize: '13px' }}>
              {pagination.page} / {pagination.pages}
            </span>
            <button
              className="btn btn-ghost btn-sm"
              disabled={pagination.page >= pagination.pages}
              onClick={() => fetchTasks(pagination.page + 1)}
            >Next →</button>
          </div>
        )}
      </main>
    </div>
  );
}
