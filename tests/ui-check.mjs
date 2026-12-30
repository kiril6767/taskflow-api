// Протокол кроку 7: сценарії дошки у справжньому Google Chrome.
// Два контексти браузера мають окремі IndexedDB і sessionStorage,
// тому працюють як два незалежні пристрої.
// Запуск: node tests/ui-check.mjs [адреса] [каталог скриншотів]
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const base = (process.argv[2] ?? 'http://127.0.0.1:8787').replace(/\/$/, '');
const shots = process.argv[3] ?? join('..', 'pr12-screens', 'local');
const run = randomBytes(3).toString('hex');
const password = randomBytes(12).toString('hex');
const emailA = `owner-${run}@example.test`;
const emailC = `other-${run}@example.test`;
const projectName = 'Реліз TaskFlow';
const title = 'Перевірити мобільну версію';
const report = [];

await mkdir(shots, { recursive: true });

function record(number, name, ok, fact) {
  report.push({ number, name, ok, fact });
  console.log(
    `${String(number).padStart(2)}  ${ok ? 'ПРОЙДЕНО ' : 'ПОМИЛКА  '} ${name}\n    ${fact}`,
  );
}

async function call(method, path, token, data) {
  const response = await fetch(`${base}/api${path}`, {
    method,
    headers: {
      ...(data ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: data ? JSON.stringify(data) : undefined,
  });

  return {
    status: response.status,
    type: response.headers.get('Content-Type') ?? '',
    data: await response.json().catch(() => null),
  };
}

const browser = await chromium.launch({
  channel: process.env.CHROME_PATH ? undefined : 'chrome',
  executablePath: process.env.CHROME_PATH,
  headless: process.env.HEADLESS === '1',
  slowMo: 250,
});

const clients = [];

async function openClient(name) {
  const context = await browser.newContext({
    viewport: { width: 1000, height: 720 },
    deviceScaleFactor: 1.5,
    locale: 'uk-UA',
  });
  const page = await context.newPage();
  const log = [];

  page.setDefaultTimeout(60_000);
  clients.push({ name, page, log });

  page.on('response', (response) => {
    const { pathname } = new URL(response.url());
    if (!pathname.startsWith('/api/')) return;
    log.push({ method: response.request().method(), path: pathname, status: response.status() });
  });

  await page.goto(base);

  const shot = (file) => page.screenshot({ path: join(shots, `${file}.png`) });
  const select = (card = title) =>
    page.locator('article', { hasText: card }).locator('select');
  const column = (status, card = title) =>
    page.locator(`[data-column="${status}"] article`, { hasText: card });
  const queue = (count) =>
    page.getByText(new RegExp(`У черзі: ${count}(?!\\d)`)).waitFor();

  async function sign(mode, email) {
    if (mode === 'register') await page.getByText('Реєстрація', { exact: true }).last().click();
    await page.fill('[name=email]', email);
    await page.fill('[name=password]', password);
    await page.click('form [type=submit]');
    await page.getByText(email).waitFor();
  }

  const open = (section) => page.getByText(section, { exact: true }).first().click();

  // Читає базу дошки так само, як її показує DevTools → Application.
  const board = () =>
    page.evaluate(async () => {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open('taskflow-board-v12');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const read = (store, method) =>
        new Promise((resolve) => {
          const request = db.transaction(store).objectStore(store)[method]();
          request.onsuccess = () => resolve(request.result);
        });
      const result = {
        owners: await read('snapshots', 'getAllKeys'),
        snapshots: await read('snapshots', 'getAll'),
        outbox: await read('outbox', 'getAll'),
      };
      db.close();
      return result;
    });

  return { name, context, page, log, shot, select, column, queue, sign, open, board };
}

try {
  console.log(`Адреса: ${base}\n`);

  const health = await call('GET', '/health');
  if (health.status !== 200 || !health.type.includes('json')) {
    throw new Error(`/api/health: ${health.status} ${health.type}`);
  }

  // Контрольні дані створюються через форму практичної № 11.
  const a = await openClient('A');
  await a.sign('register', emailA);
  await a.open('Завдання і проєкти');
  await a.page.locator('select').first().selectOption({ label: 'Проєкти' });
  await a.page.fill('[name=title]', projectName);
  await a.page.click('form [type=submit]');
  await a.page.locator('.item-title', { hasText: projectName }).waitFor();
  await a.page.locator('select').first().selectOption({ label: 'Завдання' });
  await a.page.fill('[name=title]', title);
  await a.page.locator('[name=projectId]').selectOption({ label: projectName });
  await a.shot('01-form');
  await a.page.click('form [type=submit]');
  await a.page.locator('.item-title', { hasText: title }).waitFor();
  await a.page.locator('.item-title', { hasText: title }).scrollIntoViewIfNeeded();
  await a.shot('02-created');

  const { data: login } = await call('POST', '/auth/login', null, { email: emailA, password });
  const token = login.token;
  const serverCard = async (id) =>
    (await call('GET', '/tasks', token)).data.find((card) => card.id === id);
  const cards = (await call('GET', '/tasks', token)).data;
  const id = cards[0].id;
  record(
    1,
    'Створення картки через форму № 11',
    cards.length === 1 && cards[0].status_version === 0 && cards[0].status === 'todo',
    `id=${id}, status=${cards[0].status}, status_version=${cards[0].status_version}`,
  );

  await a.open('Дошка');
  await a.queue(0);
  await a.column('todo').waitFor();
  await a.shot('03-board');
  await a.page.evaluate(() => navigator.serviceWorker.ready);

  // Офлайн-перехід.
  await a.context.setOffline(true);
  await a.select().selectOption('in_progress');
  await a.queue(1);
  await a.column('in_progress').getByText('Очікує').waitFor();
  await a.shot('04-offline');
  let local = await a.board();
  let remote = await serverCard(id);
  record(
    2,
    'Зміна статусу в Offline',
    local.outbox.length === 1 && remote.status === 'todo',
    `D1: ${remote.status}, snapshots: ${local.snapshots[0][0].status}, екран: in_progress, outbox: 1`,
  );
  console.log('\nЗапис outbox (IndexedDB, taskflow-board-v12):');
  console.log(JSON.stringify(local.outbox[0], null, 2), '\n');

  // Повернення онлайн.
  a.log.length = 0;
  await a.context.setOffline(false);
  await a.queue(0);
  await a.column('in_progress').waitFor();
  await a.shot('05-online');
  local = await a.board();
  remote = await serverCard(id);
  const exchange = a.log.map((item) => `${item.method} ${item.status}`).join(', ');
  record(
    3,
    'Повернення онлайн',
    /PATCH 200, GET 200/.test(exchange) &&
      remote.status_version === 1 &&
      local.snapshots[0][0].status === 'in_progress',
    `${exchange}; D1: ${remote.status}, snapshots: ${local.snapshots[0][0].status}, версія ${remote.status_version}, черга порожня`,
  );

  const again = await call('PATCH', `/tasks/${id}/status`, token, {
    status: 'in_progress',
    version: 0,
  });
  remote = await serverCard(id);
  record(
    4,
    'Повтор того самого PATCH зі старою версією',
    again.status === 200 && remote.status_version === 1,
    `код ${again.status}, версія залишилася ${remote.status_version}`,
  );

  // Конфлікт двох клієнтів.
  const b = await openClient('B');
  await b.sign('login', emailA);
  await b.column('in_progress').waitFor();
  await a.context.setOffline(true);
  await a.select().selectOption('done');
  await a.queue(1);
  await b.select().selectOption('todo');
  await b.queue(0);
  await b.column('todo').waitFor();
  const versionB = (await serverCard(id)).status_version;
  await b.shot('06-client-b');
  a.log.length = 0;
  await a.context.setOffline(false);
  await a.page.getByText('Ваш вибір: Виконано.').waitFor();
  await a.column('todo').getByText('Конфлікт').waitFor();
  await a.shot('07-conflict');
  const conflict = a.log.find((item) => item.method === 'PATCH');
  await a.page.getByText('Прийняти стан сервера').click();
  await a.queue(0);
  await a.shot('08-accepted');
  await b.page.getByText('Синхронізувати', { exact: true }).click();
  await b.column('todo').waitFor();
  const same = (await a.column('todo').count()) === 1 && (await b.column('todo').count()) === 1;
  record(
    5,
    'Різні статуси у двох профілях',
    conflict?.status === 409 && same,
    `клієнт B: todo, версія ${versionB}; застаріла зміна A: код ${conflict?.status}; після прийняття обидві дошки: todo`,
  );

  // Видалення картки до синхронізації.
  const extra = 'Тимчасова картка';
  const temporary = await call('POST', '/tasks', token, { title: extra });
  await a.page.getByText('Синхронізувати', { exact: true }).click();
  await a.column('todo', extra).waitFor();
  await a.context.setOffline(true);
  await a.select(extra).selectOption('done');
  await a.queue(1);
  await call('DELETE', `/tasks/${temporary.data.id}`, token);
  a.log.length = 0;
  await a.context.setOffline(false);
  await a.page.getByText('Завдання більше недоступне.').waitFor();
  await a.shot('09-deleted');
  const missing = a.log.find((item) => item.method === 'PATCH');
  await a.page.getByText('Прийняти стан сервера').click();
  await a.queue(0);
  record(
    6,
    'Видалення картки до синхронізації',
    missing?.status === 404 && (await a.column('done', extra).count()) === 0,
    `код ${missing?.status}; намір показано у списку проблем і прибрано`,
  );

  // Повторне відкриття без мережі.
  await a.page.waitForFunction(() => navigator.serviceWorker.controller);
  await a.context.setOffline(true);
  await a.page.reload();
  await a.page.getByText('Повторити', { exact: true }).waitFor();
  await a.shot('10-reload-offline');
  const hidden = (await a.page.locator('article').count()) === 0;
  await a.context.setOffline(false);
  await a.page.getByText('Повторити', { exact: true }).click();
  await a.column('todo').waitFor();
  const reload = hidden && (await a.column('todo').count()) === 1;

  // Інший акаунт у тому самому профілі браузера.
  await a.page.getByText('Вийти', { exact: true }).click();
  await a.page.locator('[name=email]').waitFor();
  await a.sign('register', emailC);
  await a.queue(0);
  await a.page.getByText('Немає карток').first().waitFor();
  await a.shot('11-other-account');
  const empty = (await a.page.locator('article').count()) === 0;
  const { data: other } = await call('POST', '/auth/login', null, { email: emailC, password });
  const foreign = await call('PATCH', `/tasks/${id}/status`, other.token, {
    status: 'done',
    version: versionB,
  });
  const owners = (await a.board()).owners.length;
  record(
    7,
    'Вхід під іншим акаунтом',
    empty && foreign.status === 404,
    `дошка порожня; PATCH чужої картки: код ${foreign.status}; ключів власників у snapshots: ${owners}`,
  );
  record(
    8,
    'Оновлення прогрітої сторінки офлайн',
    reload,
    'оболонка відкрилася з кнопкою «Повторити»; картки з’явилися після перевірки сесії',
  );

  const urls = await a.page.evaluate(async () => {
    const list = [];
    for (const name of await caches.keys()) {
      for (const request of await (await caches.open(name)).keys()) {
        list.push(new URL(request.url).pathname);
      }
    }
    return list;
  });
  record(
    9,
    'Cache Storage після входу',
    urls.length > 0 && !urls.some((url) => url.startsWith('/api')),
    `${urls.length} статичних ресурсів, адрес /api/ немає`,
  );
  console.log(`\nВміст Cache Storage:\n${urls.map((url) => `  ${url}`).join('\n')}\n`);

  // Повернення першого власника.
  await a.page.getByText('Вийти', { exact: true }).click();
  await a.page.locator('[name=email]').waitFor();
  await a.sign('login', emailA);
  await a.column('todo').waitFor();
  remote = await serverCard(id);
  const cloud = base.startsWith('https://');
  record(
    10,
    cloud ? 'Приймання хмарного релізу' : 'Повторний вхід власника',
    remote.status === 'todo',
    `${cloud ? 'HTTPS, ' : ''}/api/health: ${health.type}; після входу картка: ${remote.status}, версія ${remote.status_version}`,
  );
  await a.shot('12-owner-again');
} catch (error) {
  report.push({ ok: false, name: 'Сценарій зупинено', fact: error.message });
  console.log(`\nСЦЕНАРІЙ ЗУПИНЕНО: ${error.message}`);

  // Останні відповіді API та повідомлення на екрані пояснюють причину.
  for (const { name, page, log } of clients) {
    const alerts = await page.locator('[role=alert]').allInnerTexts().catch(() => []);
    console.log(`Клієнт ${name}: ${JSON.stringify(log.slice(-4))} ${alerts.join(' ')}`);
    await page.screenshot({ path: join(shots, `error-${name}.png`) }).catch(() => {});
  }
} finally {
  await browser.close();
}

const failed = report.filter((item) => !item.ok).length;
await writeFile(
  join(shots, 'result.json'),
  JSON.stringify({ base, date: new Date().toISOString(), report }, null, 2),
);
console.log(failed ? `\nНе пройдено: ${failed}` : `\nПротокол пройдено: ${report.length} із ${report.length}`);
process.exitCode = failed ? 1 : 0;
