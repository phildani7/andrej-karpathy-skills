import { test as base, expect, type Page } from '@playwright/test';

// Every test also fails on any uncaught error or console error.
const test = base.extend<{ errors: string[] }>({
  errors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
      await use(errors);
      expect(errors).toEqual([]);
    },
    { auto: true },
  ],
});

const title = (p: Page) => p.getByLabel('Title');
const body = (p: Page) => p.getByLabel('Note text');
const search = (p: Page) => p.getByLabel('Search notes');
const items = (p: Page) => p.locator('.item-title');
const panel = (p: Page, name: 'Tags' | 'Links' | 'Backlinks') =>
  p.locator('.panel section').filter({ has: p.getByRole('heading', { name: new RegExp(`^${name}`) }) });

async function boot(page: Page, path = '/') {
  await page.goto(path);
  await expect(title(page)).toHaveValue('Welcome to Memory');
}

async function openNote(page: Page, name: string) {
  await search(page).fill('');
  await items(page).getByText(name, { exact: true }).click();
  await expect(title(page)).toHaveValue(name);
}

/** Creates a note. Bodies should carry a #tag: the panel updating proves the save landed. */
async function newNote(page: Page, name: string, text?: string, tag?: string) {
  await page.getByRole('button', { name: 'New' }).click();
  await expect(title(page)).toHaveValue(/^Untitled/);
  await title(page).fill(name);
  await title(page).press('Enter');
  await expect(items(page).getByText(name, { exact: true })).toBeVisible();
  if (text !== undefined) {
    await body(page).fill(text);
    if (tag) await expect(panel(page, 'Tags').getByText(tag, { exact: true })).toBeVisible();
  }
}

test('first run shows the welcome notes with persistent storage', async ({ page }) => {
  await boot(page);
  await expect(items(page)).toHaveText(['Welcome to Memory', 'Your data', 'Tags and search', 'Linking notes']);
  await expect(page.locator('.sidebar > .tags .tag').first()).toHaveText('#guide 4');
  await expect(page.locator('.foot span')).toHaveText('4 notes · 6 links');
  await expect(page.locator('.banner')).toHaveCount(0);
  await expect(panel(page, 'Links').locator('li')).toHaveText(['Linking notes', 'Tags and search', 'Your data']);
});

test('[[ autocomplete: suggestions, keys, caret lands after the link', async ({ page }) => {
  await boot(page);
  await newNote(page, 'Project Atlas');
  await body(page).click();
  const backspace = async (n: number) => {
    for (let i = 0; i < n; i++) await page.keyboard.press('Backspace');
  };
  const options = page.locator('.suggest li');
  await page.keyboard.type('See [[Proj');
  await expect(page.locator('.suggest')).toHaveCount(0); // never suggests the note itself
  await backspace(4);
  await page.keyboard.type('note');
  await expect(options).toHaveText(['Linking notes']);
  await page.keyboard.press('Escape');
  await expect(page.locator('.suggest')).toHaveCount(0);
  await backspace(4); // bare [[ lists recent notes
  await expect(options).toHaveText(['Welcome to Memory', 'Your data', 'Tags and search', 'Linking notes']);
  const names = await options.allTextContents();
  await page.keyboard.press('ArrowDown');
  await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp'); // wraps to the last option
  await expect(options.last()).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Tab');
  await page.keyboard.type(' next #atlas');
  await expect(body(page)).toHaveValue(`See [[${names.at(-1)}]] next #atlas`);
  await expect(panel(page, 'Links').locator('li')).toHaveText([names.at(-1)!]);
});

test('open links create the note; backlinks show the linking line', async ({ page }) => {
  await boot(page);
  await newNote(page, 'Kickoff', 'intro\nneeds [[Budget plan]] soon #k', '#k');
  const open = panel(page, 'Links').getByRole('button', { name: /Budget plan/ });
  await expect(open).toContainText('+ create');
  await open.click();
  await expect(title(page)).toHaveValue('Budget plan');
  await expect(panel(page, 'Backlinks').locator('li')).toHaveText(['Kickoffneeds [[Budget plan]] soon #k']);
  await openNote(page, 'Kickoff');
  await expect(panel(page, 'Links').getByRole('button', { name: 'Budget plan' })).not.toContainText('+ create');
});

test('rename rewrites links everywhere; duplicate titles are refused', async ({ page }) => {
  await boot(page);
  await newNote(page, 'Old name');
  await newNote(page, 'Ref', 'see [[old name|alias]] and [[Old Name#part]] #r', '#r');
  await openNote(page, 'Old name');
  await title(page).fill('New name');
  await title(page).press('Enter');
  await expect(items(page).getByText('New name', { exact: true })).toBeVisible();
  await openNote(page, 'Ref');
  await expect(body(page)).toHaveValue('see [[New name|alias]] and [[New name#part]] #r');
  await title(page).fill('welcome to memory');
  await title(page).press('Enter');
  await expect(page.locator('.error')).toHaveText('A note named “welcome to memory” already exists');
  await expect(items(page).getByText('Ref', { exact: true })).toBeVisible();
});

test('typing straight after Enter on the title is never overwritten by the rename', async ({ page }) => {
  await boot(page);
  await page.getByRole('button', { name: 'New' }).click();
  await expect(title(page)).toHaveValue(/^Untitled/);
  await title(page).fill('Quick');
  await title(page).press('Enter');
  await page.keyboard.type('typed at once #q'); // no waiting: races the rename round-trip
  await expect(panel(page, 'Tags').getByText('#q')).toBeVisible();
  await expect(body(page)).toHaveValue('typed at once #q');
});

test('editing a title then clicking another note keeps that note open', async ({ page }) => {
  await boot(page);
  await newNote(page, 'First');
  await title(page).fill('First renamed');
  await items(page).getByText('Your data', { exact: true }).click(); // blur commits the rename
  await expect(items(page).getByText('First renamed', { exact: true })).toBeVisible();
  await page.waitForTimeout(300);
  await expect(title(page)).toHaveValue('Your data');
});

test('ctrl/cmd-click follows a link in the editor, or creates it', async ({ page }) => {
  await boot(page);
  const clickAt = async (text: string) => {
    await body(page).evaluate((el: HTMLTextAreaElement, t) => {
      const i = el.value.indexOf(t) + 3;
      el.setSelectionRange(i, i);
    }, text);
    await body(page).dispatchEvent('click', { ctrlKey: true });
  };
  await clickAt('[[Your data]]');
  await expect(title(page)).toHaveValue('Your data');
  await newNote(page, 'Linker', 'go [[Brand new]] #l', '#l');
  await clickAt('[[Brand new]]');
  await expect(title(page)).toHaveValue('Brand new');
});

test('tags: cloud filters, nested tags roll up, clicking again clears', async ({ page }) => {
  await boot(page);
  await newNote(page, 'Extra', 'more #guide/extra', '#guide/extra');
  const chip = page.locator('.sidebar > .tags .tag').filter({ hasText: /^#guide \d/ });
  await chip.click();
  await expect(search(page)).toHaveValue('#guide');
  await expect(items(page)).toHaveCount(5);
  await chip.click();
  await expect(search(page)).toHaveValue('');
  await panel(page, 'Tags').getByRole('button', { name: '#guide/extra' }).click();
  await expect(search(page)).toHaveValue('#guide/extra');
  await expect(items(page)).toHaveText(['Extra']);
});

test('search: shortcut, prefix, accents, highlights, tag mix, odd input, escape', async ({ page }) => {
  await boot(page);
  await page.keyboard.press('ControlOrMeta+k');
  await expect(search(page)).toBeFocused();
  await page.keyboard.type('linki');
  await expect(items(page).first()).toHaveText('Linking notes'); // title match ranks first
  await search(page).fill('cafe');
  await expect(items(page)).toHaveText(['Tags and search']);
  await expect(page.locator('.snippet mark').first()).toHaveText(/^caf[eé]$/i);
  await search(page).fill('#guide links');
  await expect(items(page)).toContainText(['Tags and search']);
  for (const q of ['"', '(', 'AND', 'c++', '*', '#', ':', "'; DROP TABLE notes; --"]) {
    await search(page).fill(q);
    await expect(page.locator('.result-meta')).toHaveAttribute('data-q', q);
  }
  await search(page).fill('zzqqxx');
  await expect(page.locator('.none')).toHaveText('No notes match.');
  await search(page).press('Escape');
  await expect(search(page)).toHaveValue('');
  await expect(items(page)).toHaveCount(4);
});

test('notes survive a reload, including text typed right before it', async ({ page }) => {
  await boot(page);
  await newNote(page, 'Persist me', 'hello #kept', '#kept');
  await page.reload();
  await openNote(page, 'Persist me');
  await expect(body(page)).toHaveValue('hello #kept');
  await body(page).press('End');
  await page.keyboard.type(' world');
  await page.reload(); // inside the autosave delay
  await openNote(page, 'Persist me');
  await expect(body(page)).toHaveValue('hello #kept world');
});

test('delete asks first; links to a deleted note become open links', async ({ page }) => {
  await boot(page);
  await openNote(page, 'Your data');
  page.once('dialog', (d) => d.dismiss());
  await page.getByRole('button', { name: 'Delete' }).click();
  await expect(items(page).getByText('Your data', { exact: true })).toBeVisible();
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'Delete' }).click();
  await expect(items(page).getByText('Your data', { exact: true })).toHaveCount(0);
  await openNote(page, 'Welcome to Memory');
  await expect(panel(page, 'Links').getByRole('button', { name: /Your data/ })).toContainText('+ create');
  await page.reload();
  await expect(items(page)).toHaveCount(3);
});

test('export, import into fresh storage, markdown import, bad file', async ({ page, browser }) => {
  await boot(page);
  await newNote(page, 'Exported', 'body [[Welcome to Memory]] #exp', '#exp');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const dl = await download;
  expect(dl.suggestedFilename()).toMatch(/^memory-\d{4}-\d{2}-\d{2}\.json$/);
  const { readFile } = await import('node:fs/promises');
  const text = await readFile(await dl.path(), 'utf8');
  const json = JSON.parse(text);
  expect(json.notes).toHaveLength(5);
  expect(json.notes.find((n: { title: string }) => n.title === 'Exported').body).toBe('body [[Welcome to Memory]] #exp');

  const ctx = await browser.newContext();
  const fresh = await ctx.newPage();
  await boot(fresh);
  const input = fresh.locator('input[type=file]');
  await input.setInputFiles({ name: dl.suggestedFilename(), mimeType: 'application/json', buffer: Buffer.from(text) });
  await expect(fresh.locator('.foot span')).toHaveText(/^9 notes/);
  await expect(items(fresh).getByText('Welcome to Memory 2', { exact: true })).toBeVisible();
  await input.setInputFiles([
    { name: 'Idea one.md', mimeType: 'text/markdown', buffer: Buffer.from('links [[Idea two]] #md') },
    { name: 'Idea two.md', mimeType: 'text/markdown', buffer: Buffer.from('second') },
  ]);
  await openNote(fresh, 'Idea one');
  await expect(panel(fresh, 'Links').getByRole('button', { name: 'Idea two' })).not.toContainText('+ create');
  const alert = fresh.waitForEvent('dialog');
  await input.setInputFiles({ name: 'broken.json', mimeType: 'application/json', buffer: Buffer.from('{nope') });
  const dialog = await alert;
  expect(dialog.message()).toMatch(/^Import failed/);
  await dialog.accept();
  await expect(fresh.locator('.foot span')).toHaveText(/^11 notes/);
  await ctx.close();
});

test('a second tab waits, then takes over when the first closes', async ({ page, context }) => {
  await boot(page);
  const second = await context.newPage();
  await second.goto('/');
  await expect(second.locator('.overlay')).toContainText('open in another tab');
  await page.close();
  await expect(second.locator('.overlay')).toHaveCount(0);
  await expect(title(second)).toHaveValue('Welcome to Memory');
});

test('note text is shown as text, never run as HTML', async ({ page }) => {
  await boot(page);
  const evil = '<img src=x onerror="window.__xss=1"><script>window.__xss=2</script>';
  await newNote(page, evil, `${evil} payload #xss`, '#xss');
  await search(page).fill('payload');
  await expect(page.locator('.snippet')).toContainText('<script>window.__xss=2</script> payload');
  await expect(items(page).first()).toHaveText(evil);
  expect(await page.evaluate(() => (window as { __xss?: number }).__xss)).toBeUndefined();
});

test('seeded list: infinite scroll reaches every note once; reload does not re-seed', async ({ page }) => {
  await page.goto('/?seed=450');
  await expect(page.locator('.foot span')).toHaveText(/^454 notes/, { timeout: 30_000 });
  await expect(page).toHaveURL(/\/$/);
  const list = page.locator('.list');
  while (await page.locator('.more').count()) {
    await list.evaluate((el) => (el.scrollTop = el.scrollHeight));
    await page.waitForTimeout(50);
  }
  const all = await items(page).allTextContents();
  expect(all).toHaveLength(454);
  expect(new Set(all).size).toBe(454);
  await page.reload();
  await expect(page.locator('.foot span')).toHaveText(/^454 notes/);
});

test('broad searches are listed newest-first and say so', async ({ page }) => {
  await page.goto('/?seed=3000');
  await expect(page.locator('.foot span')).toHaveText(/^3,004 notes/, { timeout: 60_000 });
  await search(page).fill('pr');
  await expect(page.locator('.result-meta')).toContainText('newest first');
  await search(page).fill('pr #guide');
  await expect(page.locator('.result-meta')).not.toContainText('newest first');
});

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 780 } });
  test('list and note take turns', async ({ page }) => {
    await boot(page);
    await expect(page.locator('.sidebar')).toBeHidden();
    await page.getByRole('button', { name: '← Notes' }).click();
    await expect(page.locator('.sidebar')).toBeVisible();
    await expect(page.locator('.editor')).toBeHidden();
    await items(page).getByText('Linking notes', { exact: true }).click();
    await expect(title(page)).toHaveValue('Linking notes');
    await expect(page.locator('.sidebar')).toBeHidden();
  });
});
