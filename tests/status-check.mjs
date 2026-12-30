// Перевірка маршруту PATCH /api/tasks/{id}/status.
// Акаунти й паролі випадкові; токени та паролі не виводяться.
import { randomBytes } from 'node:crypto';

const base = process.env.API_URL ?? 'http://localhost:8787/api';
const run = randomBytes(4).toString('hex');
const password = randomBytes(12).toString('hex');
let number = 0;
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

  return { status: response.status, data: await response.json() };
}

async function register(name) {
  const { data } = await call('POST', '/auth/register', {
    data: { email: `status-${name}-${run}@example.test`, password },
  });
  return data.token;
}

const tokenA = await register('a');
const tokenB = await register('b');
const fields = { title: 'Status check', description: '', priority: 'low' };
const created = await call('POST', '/tasks', {
  token: tokenA,
  data: { ...fields, status: 'todo' },
});
const path = `/tasks/${created.data.id}`;

const patch = (status, version, token = tokenA) =>
  call('PATCH', `${path}/status`, { token, data: { status, version } });

async function check(name, result, code, status, version) {
  const { data: card } = await call('GET', path, { token: tokenA });
  const ok =
    result.status === code &&
    card.status === status &&
    card.status_version === version;

  number += 1;
  if (!ok) failed += 1;
  console.log(
    `${String(number).padStart(2)}  ${name.padEnd(43)} ${result.status}  ${card.status.padEnd(12)} ${card.status_version}  ${ok ? 'OK' : 'ПОМИЛКА'}`,
  );
}

console.log('\n №  Сценарій                                    Код  Статус у D1  Версія');

await check('Нова картка', created, 201, 'todo', 0);
await check('PATCH in_progress, версія 0', await patch('in_progress', 0), 200, 'in_progress', 1);
await check('Повтор того самого PATCH, версія 0', await patch('in_progress', 0), 200, 'in_progress', 1);
await check('PATCH done зі старою версією 0', await patch('done', 0), 409, 'in_progress', 1);
await check('PATCH done з чужою сесією', await patch('done', 1, tokenB), 404, 'in_progress', 1);
await check('PATCH з невідомим статусом', await patch('archived', 1), 400, 'in_progress', 1);
await check('PATCH без токена', await patch('done', 1, null), 401, 'in_progress', 1);
await check('GET замість PATCH', await call('GET', `${path}/status`, { token: tokenA }), 405, 'in_progress', 1);
await check(
  'PUT зі зміною лише опису',
  await call('PUT', path, {
    token: tokenA,
    data: { ...fields, description: 'Новий опис', status: 'in_progress' },
  }),
  200,
  'in_progress',
  1,
);
await check(
  'PUT зі зміною статусу через форму',
  await call('PUT', path, { token: tokenA, data: { ...fields, status: 'done' } }),
  200,
  'done',
  2,
);

const removed = await call('DELETE', path, { token: tokenA });
const late = await patch('todo', 2);
const lateOk = removed.status === 200 && late.status === 404;

number += 1;
if (!lateOk) failed += 1;
console.log(
  `${number}  ${'PATCH після видалення картки'.padEnd(43)} ${late.status}  ${'—'.padEnd(12)} —  ${lateOk ? 'OK' : 'ПОМИЛКА'}`,
);

await call('POST', '/auth/logout', { token: tokenA });
await call('POST', '/auth/logout', { token: tokenB });

console.log(
  failed ? `\nПомилок: ${failed}` : `\nУсі перевірки статусу пройдено: ${number} із ${number}`,
);
process.exitCode = failed ? 1 : 0;
