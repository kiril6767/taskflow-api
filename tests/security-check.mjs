// Перевірка сценаріїв 1–17 і додаткових завдань.
// Запуск: node tests/security-check.mjs (сервер wrangler dev має працювати).
// Акаунти й паролі випадкові; токени та паролі не виводяться.
import { randomBytes } from 'node:crypto';

const base = process.env.API_URL ?? 'http://localhost:8787/api';
const run = randomBytes(4).toString('hex');
const password = randomBytes(12).toString('hex');
const emailA = `check-a-${run}@example.test`;
const emailB = `check-b-${run}@example.test`;
let failed = 0;

async function call(method, path, { token, data } = {}) {
  const response = await fetch(base + path, {
    method,
    headers: {
      ...(data ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: data ? JSON.stringify(data) : undefined,
  });

  return {
    status: response.status,
    cache: response.headers.get('Cache-Control'),
    data: await response.json(),
  };
}

function check(number, name, result, status, condition = true) {
  const ok = result.status === status && condition;
  if (!ok) failed += 1;
  console.log(
    `${String(number).padStart(2)}  ${name.padEnd(46)} ${status}  ${result.status}  ${ok ? 'OK' : 'ПОМИЛКА'}`,
  );
}

console.log(' №  Сценарій                                       Очік. Факт');

const account = { email: emailA, password };
const wrong = { email: emailA, password: 'wrong-password-000' };

let r = await call('POST', '/auth/register', { data: account });
const tokenA = r.data.token;
const userA = r.data.user;
check(1, 'Реєстрація нового email', r, 201, Boolean(tokenA));

r = await call('POST', '/auth/register', { data: account });
check(2, 'Повторна реєстрація того ж email', r, 409);

r = await call('POST', '/auth/login', { data: wrong });
check(3, 'Вхід із неправильним паролем', r, 401);

r = await call('POST', '/auth/login', { data: account });
check(4, 'Вхід із правильним паролем', r, 200, Boolean(r.data.token));

r = await call('GET', '/tasks');
check(5, 'GET /tasks без токена', r, 401);

r = await call('GET', '/auth/me', { token: tokenA });
check(6, 'GET /auth/me з tokenA', r, 200, r.data.email === emailA);

const project = await call('POST', '/projects', {
  token: tokenA,
  data: { name: 'Project A' },
});
const taskData = {
  title: 'Task A',
  description: 'Lab',
  status: 'todo',
  priority: 'medium',
  projectId: project.data.id,
};
const task = await call('POST', '/tasks', { token: tokenA, data: taskData });
check(7, 'POST /projects і /tasks з tokenA', task, 201, project.status === 201);

const second = await call('POST', '/auth/register', {
  data: { email: emailB, password },
});
const tokenB = second.data.token;

r = await call('GET', '/tasks', { token: tokenB });
check(8, 'GET /tasks з tokenB: немає записів A', r, 200, r.data.length === 0);

const taskA = `/tasks/${task.data.id}`;

r = await call('GET', taskA, { token: tokenB });
check(9, 'GET завдання A з tokenB', r, 404);

r = await call('PUT', taskA, {
  token: tokenB,
  data: { ...taskData, projectId: null },
});
check(10, 'PUT завдання A з tokenB', r, 404);

r = await call('DELETE', taskA, { token: tokenB });
check(11, 'DELETE завдання A з tokenB', r, 404);

r = await call('POST', '/tasks', { token: tokenB, data: taskData });
check(12, 'POST завдання B з чужим projectId', r, 404);

r = await call('PUT', taskA, {
  token: tokenA,
  data: { ...taskData, status: 'done', priority: 'high' },
});
check(
  13,
  'PUT завдання A з tokenA: статус і пріоритет',
  r,
  200,
  r.data.status === 'done' && r.data.priority === 'high',
);

r = await call('DELETE', `/projects/${project.data.id}`, { token: tokenA });
check(14, 'DELETE проєкту A, що містить завдання', r, 409);

// Додаткове завдання: owner_id із JSON не змінює власника.
const forged = await call('POST', '/tasks', {
  token: tokenB,
  data: { title: 'Forged', owner_id: userA.id },
});
const listA = await call('GET', '/tasks', { token: tokenA });
const ownerKept =
  forged.data.owner_id === second.data.user.id &&
  !listA.data.some((item) => item.id === forged.data.id);
const forgedPut = await call('PUT', `/tasks/${forged.data.id}`, {
  token: tokenB,
  data: { title: 'Forged', owner_id: userA.id },
});

const removed = await call('DELETE', taskA, { token: tokenA });
const emptied = await call('DELETE', `/projects/${project.data.id}`, {
  token: tokenA,
});

r = await call('POST', '/auth/logout', { token: tokenA });
check(15, 'POST /auth/logout з tokenA', r, 200);

r = await call('GET', '/auth/me', { token: tokenA });
check(16, 'GET /auth/me зі старим tokenA', r, 401);

r = await call('GET', '/tasks', { token: randomBytes(32).toString('hex') });
check(17, 'GET /tasks з вигаданим токеном', r, 401);

console.log('\nДодаткові перевірки');
check(18, 'POST з підміненим owner_id: власник не змінився', forged, 201, ownerKept);
check(
  19,
  'PUT з підміненим owner_id: власник не змінився',
  forgedPut,
  200,
  forgedPut.data.owner_id === second.data.user.id,
);
check(20, 'DELETE власного завдання A', removed, 200);
check(21, 'DELETE порожнього проєкту A', emptied, 200);
check(22, 'Заголовок Cache-Control: no-store', listA, 200, listA.cache === 'no-store');

for (let i = 0; i < 5; i += 1) {
  await call('POST', '/auth/login', { data: wrong });
}

r = await call('POST', '/auth/login', { data: account });
check(23, 'Вхід після 5 невдалих спроб заблоковано', r, 429);

await call('DELETE', `/tasks/${forged.data.id}`, { token: tokenB });
await call('POST', '/auth/logout', { token: tokenB });

console.log(failed ? `\nПомилок: ${failed}` : '\nУсі перевірки пройдено: 23 із 23');
process.exitCode = failed ? 1 : 0;
