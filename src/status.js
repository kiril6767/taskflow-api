import { body, HttpError, json } from './http.js';

const statuses = ['todo', 'in_progress', 'done'];
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export async function changeStatus(request, db, id, owner) {
  if (request.method !== 'PATCH') {
    throw new HttpError(405, 'Method not allowed');
  }

  if (!uuid.test(id)) throw new HttpError(400, 'Invalid id');

  const { status, version } = await body(request);

  if (
    !statuses.includes(status) ||
    !Number.isSafeInteger(version) ||
    version < 0
  ) {
    throw new HttpError(400, 'Invalid status or version');
  }

  // Власник і версія перевіряються в тому самому UPDATE, що й запис.
  const result = await db
    .prepare(
      `UPDATE tasks SET status = ?, updatedAt = ?
       WHERE id = ? AND owner_id = ? AND status_version = ?`,
    )
    .bind(status, new Date().toISOString(), id, owner, version)
    .run();

  if (result.meta.changes) return json({ ok: true });

  // Рядок не змінено: повтор успішної дії, конфлікт або немає доступу.
  const task = await db
    .prepare('SELECT status FROM tasks WHERE id = ? AND owner_id = ?')
    .bind(id, owner)
    .first();

  if (!task) throw new HttpError(404, 'Task not found');
  if (task.status === status) return json({ ok: true });

  throw new HttpError(409, 'Status changed on the server');
}
