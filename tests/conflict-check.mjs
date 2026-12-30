// Дослід роботи № 13: лічильник конфліктів у двох профілях Google Chrome.
// Запуск: node tests/conflict-check.mjs [адреса] [каталог скриншотів]
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const base = (process.argv[2] ?? 'http://127.0.0.1:8787').replace(/\/$/, '');
const shots = process.argv[3] ?? join('..', 'pr13-screens');
const run = randomBytes(3).toString('hex');
const email = `conflict-${run}@example.test`;
const password = randomBytes(12).toString('hex');
const first = 'Підготувати реліз';
const second = 'Перевірити мобільну версію';
const report = [];

await mkdir(shots, { recursive: true });

async function call(method, path, token, data) {
  const response = await fetch(`${base}/api${path}`, {
    method,
    headers: {
      ...(data ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: data ? JSON.stringify(data) : undefined,
  });

  return { status: response.status, data: await response.json() };
}

const browser = await chromium.launch({
  channel: process.env.CHROME_PATH ? undefined : 'chrome',
  executablePath: process.env.CHROME_PATH,
  headless: process.env.HEADLESS === '1',
  slowMo: 250,
});

async function openClient() {
  const context = await browser.newContext({
    viewport: { width: 1000, height: 900 },
    deviceScaleFactor: 1.5,
    locale: 'uk-UA',
  });
  const page = await context.newPage();
  const codes = [];

  page.setDefaultTimeout(60_000);
  page.on('response', (response) => {
    if (response.request().method() === 'PATCH') codes.push(response.status());
  });
  await page.goto(base);
  await page.fill('[name=email]', email);
  await page.fill('[name=password]', password);
  await page.click('form [type=submit]');
  await page.locator('.state').waitFor();

  const card = (title) => page.locator('article', { hasText: title });

  return {
    context,
    page,
    codes,
    shot: (name) => page.screenshot({ path: join(shots, `${name}.png`) }),
    waitCard: (title) => card(title).waitFor(),
    move: (title, status) => card(title).locator('select').selectOption(status),
    sync: () => page.getByText('Синхронізувати', { exact: true }).click(),
    accept: (title) =>
      page
        .locator('.issue', { hasText: title })
        .getByText('Прийняти стан сервера')
        .click(),
    async counters() {
      const text = await page.locator('.state').innerText();
      const [, queue, conflicts] = text.match(/У черзі: (\d+) · Конфліктів: (\d+)/);
      return [Number(queue), Number(conflicts)];
    },
  };
}

// Чекає на показники дошки та додає рядок до таблиці результатів.
async function expectState(client, name, queue, conflicts, codes = '—', ok = true) {
  await client.page
    .getByText(new RegExp(`У черзі: ${queue} · Конфліктів: ${conflicts}$`))
    .waitFor()
    .catch(() => {});
  const fact = await client.counters();
  const passed = ok && fact[0] === queue && fact[1] === conflicts;

  report.push({ name, codes, expected: [queue, conflicts], fact, ok: passed });
  console.log(
    `${String(report.length).padStart(2)}  ${name.padEnd(44)} ${String(codes).padEnd(9)} ${queue} / ${conflicts}   ${fact.join(' / ')}   ${passed ? 'OK' : 'ПОМИЛКА'}`,
  );
}

try {
  const registered = await call('POST', '/auth/register', null, { email, password });
  if (registered.status !== 201) throw new Error(`Реєстрація: код ${registered.status}`);
  const { token } = registered.data;
  const create = async (title) =>
    (await call('POST', '/tasks', token, { title })).data.id;

  await create(first);
  await create(second);

  console.log(`Адреса: ${base}\n`);
  console.log(' №  Подія у профілі A                            PATCH     Очік.   Факт');
  console.log('                                                           черга / конфлікти');

  const a = await openClient();
  const b = await openClient();
  await a.waitCard(first);
  await b.waitCard(second);
  await expectState(a, 'Порожня черга', 0, 0);
  await a.shot('01-start');

  // Профіль A без мережі переміщує дві картки.
  await a.context.setOffline(true);
  await a.move(first, 'done');
  await a.move(second, 'in_progress');
  await expectState(a, 'Дві картки переміщено офлайн', 2, 0);
  await a.shot('02-offline');

  // Профіль B зберігає для тих самих карток інші статуси.
  await b.move(first, 'in_progress');
  await b.page.locator('[data-column="in_progress"] article', { hasText: first }).waitFor();
  await b.move(second, 'done');
  await b.page.locator('[data-column="done"] article', { hasText: second }).waitFor();
  await expectState(b, 'Профіль B зберіг інші статуси', 0, 0, b.codes.join(', '));
  await b.shot('03-profile-b');

  await a.context.setOffline(false);
  await a.page.locator('.issue').nth(1).waitFor();
  await expectState(a, 'Зв’язок відновлено', 2, 2, a.codes.join(', '), a.codes.join() === '409,409');
  await a.shot('04-two-conflicts');

  await a.accept(first);
  await expectState(a, 'Прийнято перше рішення', 1, 1);
  await a.shot('05-first-accepted');

  await a.accept(second);
  await expectState(a, 'Прийнято друге рішення', 0, 0);
  await a.shot('06-resolved');

  // Видалена картка залишається в черзі, але не є конфліктом.
  const deleted = 'Тимчасова картка';
  const deletedId = await create(deleted);
  await a.sync();
  await a.waitCard(deleted);
  a.codes.length = 0;
  await a.context.setOffline(true);
  await a.move(deleted, 'done');
  await a.page.getByText(/У черзі: 1/).waitFor();
  await call('DELETE', `/tasks/${deletedId}`, token);
  await a.context.setOffline(false);
  await a.page.locator('.issue').waitFor();
  await expectState(a, 'Картку видалено на сервері', 1, 0, a.codes.join(', '), a.codes.join() === '404');
  await a.shot('07-deleted');
  await a.accept(deleted);
  await a.page.getByText(/У черзі: 0/).waitFor();

  // Запис із роботи № 12 не має поля issueStatus.
  await a.page.evaluate(async () => {
    const db = await new Promise((resolve) => {
      indexedDB.open('taskflow-board-v12').onsuccess = (event) =>
        resolve(event.target.result);
    });
    const tx = db.transaction(['snapshots', 'outbox'], 'readwrite');
    const done = new Promise((resolve) => (tx.oncomplete = resolve));
    const store = tx.objectStore('snapshots');
    store.getAllKeys().onsuccess = ({ target }) => {
      const [owner] = target.result;
      store.get(owner).onsuccess = ({ target: { result } }) =>
        tx.objectStore('outbox').add({
          owner,
          taskId: result[0].id,
          title: result[0].title,
          status: 'todo',
          version: 0,
          key: crypto.randomUUID(),
          issue: 'Статус змінився в іншій вкладці.',
        });
    };
    await done;
    db.close();
  });
  await a.page.reload();
  await a.page.locator('.issue').waitFor();
  await expectState(a, 'Запис № 12 без issueStatus', 1, 1);
  await a.page.locator('.issue').getByText('Прийняти стан сервера').click();
  await a.page.getByText(/У черзі: 0/).waitFor();

  // Додаткове завдання: однаковий кінцевий статус в обох профілях.
  const same = 'Однаковий статус';
  await create(same);
  await a.sync();
  await b.sync();
  await a.waitCard(same);
  await b.waitCard(same);
  a.codes.length = 0;
  b.codes.length = 0;
  await a.context.setOffline(true);
  await a.move(same, 'done');
  await a.page.getByText(/У черзі: 1/).waitFor();
  await b.move(same, 'done');
  await b.page.locator('[data-column="done"] article', { hasText: same }).waitFor();
  await b.page.getByText(/У черзі: 0/).waitFor();
  const answer = a.page.waitForResponse(
    (response) => response.request().method() === 'PATCH',
  );
  await a.context.setOffline(false);
  await answer;
  await expectState(a, 'Однаковий статус в обох профілях', 0, 0, a.codes.join(', '), a.codes.join() === '200');
  const card = (await call('GET', '/tasks', token)).data.find((item) => item.title === same);
  console.log(`    Картка «${same}» у D1: ${card.status}, версія ${card.status_version}`);
  report.push({ name: 'Версія після повтору', fact: card.status_version, ok: card.status_version === 1 });
  await a.shot('08-same-status');
} catch (error) {
  report.push({ name: 'Сценарій зупинено', fact: error.message, ok: false });
  console.log(`\nСЦЕНАРІЙ ЗУПИНЕНО: ${error.message}`);
} finally {
  await browser.close();
}

const failed = report.filter((item) => !item.ok).length;
await writeFile(join(shots, 'result.json'), JSON.stringify({ base, date: new Date().toISOString(), report }, null, 2));
console.log(failed ? `\nНе пройдено: ${failed}` : '\nУсі показники збіглися з очікуваними');
process.exitCode = failed ? 1 : 0;
