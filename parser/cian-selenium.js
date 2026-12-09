'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { Builder } = require('selenium-webdriver');
const chrome = require('selenium-webdriver/chrome');
const { binaryPaths } = require('selenium-webdriver/common/seleniumManager');
const { collectVisibleCianCards } = require('./cian-card-extractor.js');

const PROFILE_DIR = process.env.CIAN_SELENIUM_PROFILE || path.join(
  process.env.LOCALAPPDATA || 'C:\\Users\\Admin\\AppData\\Local',
  'cian-invest-screener',
  'chrome-profile'
);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function looksLikeChallenge(text) {
  return /подтвердите, что вы не робот|я не робот|проверка безопасности|showcaptcha/i.test(String(text || ''));
}

function pageSnippet(text) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, 180);
}

function explainEmptyPage(visible = {}, stats = {}) {
  const title = pageSnippet(visible.title) || 'без заголовка';
  const url = String(stats.url || visible.url || '').trim();
  const text = `${visible.title || ''}\n${visible.text || ''}\n${Array.isArray(visible.frames) ? visible.frames.join('\n') : ''}`;
  const cardNodes = Number(stats.cardNodes) || 0;
  const flatLinks = Number(stats.flatLinks) || 0;
  const skippedShare = Number(stats.skippedShare) || 0;
  const skippedNoPrice = Number(stats.skippedNoPrice) || 0;
  const skippedNoLink = Number(stats.skippedNoLink) || 0;
  const where = url ? ` Адрес: ${url}.` : '';

  if (looksLikeChallenge(text) || /captcha|showcaptcha|smartcaptcha/i.test(url)) {
    return {
      code: 'captcha',
      statusLabel: 'Проверка ЦИАН',
      reason: `ЦИАН открыл проверку «вы не робот», поэтому карточки выдачи не прочитаны. Заголовок страницы: «${title}».${where}`,
    };
  }
  if (/доступ ограничен|подозрительн\w* активност|слишком много запрос|вы заблокирован/i.test(text)) {
    return {
      code: 'blocked',
      statusLabel: 'ЦИАН ограничил доступ',
      reason: `ЦИАН ограничил доступ к выдаче, список объявлений не показан. Фрагмент страницы: «${pageSnippet(visible.text) || title}».${where}`,
    };
  }
  if (/ERR_TIMED_OUT|превышено время ожидания/i.test(`${text}\n${url}`)) {
    return {
      code: 'timed_out',
      statusLabel: 'ЦИАН не ответил',
      reason: `Chrome не дождался ответа от www.cian.ru: превышено время ожидания, код ERR_TIMED_OUT.${where}`,
    };
  }
  if (/chrome-error|ERR_|не удается получить доступ|невозможно получить доступ|this site can.?t be reached|dns_probe/i.test(`${text}\n${url}`)) {
    return {
      code: 'page_unreachable',
      statusLabel: 'Страница не открылась',
      reason: `Страница ЦИАН не открылась.${where} Текст окна: «${pageSnippet(visible.text) || title}».`,
    };
  }
  if (/ничего не найдено|не нашли объявлен|нет объявлен|объявлений не найдено|попробуйте изменить параметры|по вашему запросу ничего/i.test(text)) {
    return {
      code: 'empty_search',
      statusLabel: 'Выдача пустая',
      reason: `ЦИАН открыл поиск, но по текущим фильтрам объявлений нет. Заголовок: «${title}».${where}`,
    };
  }
  if (cardNodes > 0 && skippedShare >= cardNodes) {
    return {
      code: 'shares_only',
      statusLabel: 'Только доли',
      reason: `На странице ${cardNodes} карточек, и все они про доли. Доли в подбор не входят.${where}`,
    };
  }
  if (cardNodes > 0 && skippedNoPrice > 0 && skippedNoPrice + skippedShare + skippedNoLink >= cardNodes) {
    return {
      code: 'cards_without_price',
      statusLabel: 'Карточки без цены',
      reason: `На странице ${cardNodes} карточек, но цена или площадь не прочитаны ни у одной (без цены или площади: ${skippedNoPrice}, без ссылки на квартиру: ${skippedNoLink}, доли: ${skippedShare}).${where}`,
    };
  }
  if (cardNodes > 0) {
    return {
      code: 'cards_rejected',
      statusLabel: 'Карточки не разобраны',
      reason: `На странице ${cardNodes} блоков объявлений и ${flatLinks} ссылок на квартиры. В таблицу не взята ни одна: без ссылки ${skippedNoLink}, доли ${skippedShare}, без цены или площади ${skippedNoPrice}.${where}`,
    };
  }
  if (flatLinks > 0) {
    return {
      code: 'markup_changed',
      statusLabel: 'Разметка не прочитана',
      reason: `На странице есть ${flatLinks} ссылок на квартиры, но блоки объявлений не найдены. Карточки на экране есть, сбор их не разобрал. Заголовок: «${title}».${where}`,
    };
  }
  if (pageSnippet(visible.text).length < 40) {
    return {
      code: 'blank_page',
      statusLabel: 'Страница пустая',
      reason: `Окно Chrome открылось, но текста выдачи нет (состояние страницы: ${visible.ready || 'неизвестно'}). Заголовок: «${title}».${where}`,
    };
  }
  return {
    code: 'no_cards',
    statusLabel: 'Карточки не получены',
    reason: `Страница открылась, заголовок «${title}», блоков объявлений: ${cardNodes}, ссылок на квартиры: ${flatLinks}. Фрагмент страницы: «${pageSnippet(visible.text)}».${where}`,
  };
}

async function readVisiblePage(driver) {
  return driver.executeScript(() => {
    const frames = [...document.querySelectorAll('iframe')].slice(0, 8).map((frame) => `${frame.title || ''} ${frame.src || frame.id || ''}`);
    return {
      href: location.href || '',
      title: document.title || '',
      text: (document.body && document.body.innerText || '').slice(0, 2500),
      ready: document.readyState,
      frames,
    };
  });
}

function pageHasContent(visible) {
  const title = String(visible && visible.title || '').trim();
  const text = String(visible && visible.text || '').replace(/\s+/g, ' ').trim();
  const frames = Array.isArray(visible && visible.frames) ? visible.frames.join(' ') : '';
  return title.length > 0 || text.length >= 40 || /captcha|smartcaptcha|showcaptcha|робот/i.test(frames);
}

function listingPageUrl(targetUrl, page) {
  const url = new URL(targetUrl);
  url.searchParams.delete('page');
  if (page <= 1) url.searchParams.delete('p');
  else url.searchParams.set('p', String(page));
  return url.toString();
}

function readCianPageCount() {
  let max = 1;
  document.querySelectorAll('a[href*="p="]').forEach((el) => {
    const match = String(el.href || '').match(/[?&]p=(\d+)/);
    if (match) max = Math.max(max, Number(match[1]));
  });
  document.querySelectorAll('[data-name="Pagination"] a, [data-name="Pagination"] button, [data-mark="Pagination"] a, [data-mark="Pagination"] button').forEach((el) => {
    const label = String(el.innerText || '').trim();
    if (/^\d+$/.test(label)) max = Math.max(max, Number(label));
  });
  return max;
}

async function readCardsFromOpenPage(driver) {
  let snapshot = { cards: [] };
  let visible = { title: '', text: '', ready: 'loading', frames: [] };
  let loadedPasses = 0;
  let blankPasses = 0;
  const started = Date.now();
  while (!(snapshot && snapshot.cards && snapshot.cards.length) && Date.now() - started < 40000) {
    await sleep(1000);
    await driver.executeScript('window.scrollBy(0, Math.max(700, window.innerHeight * 0.8));').catch(() => {});
    snapshot = await driver.executeScript(collectVisibleCianCards);
    visible = await readVisiblePage(driver);
    if (snapshot && snapshot.cards && snapshot.cards.length) break;
    const visibleText = `${visible.href || ''}\n${visible.title}\n${visible.text}\n${(visible.frames || []).join('\n')}`;
    if (/ERR_TIMED_OUT|не удается получить доступ к сайту|chrome-error:/i.test(visibleText)) break;
    if (looksLikeChallenge(visibleText)) {
      loadedPasses += 1;
      if (loadedPasses >= 8) break;
      continue;
    }
    if (!pageHasContent(visible)) {
      blankPasses += 1;
      if (blankPasses >= 18) break;
      continue;
    }
    if (visible.ready === 'complete') {
      loadedPasses += 1;
      if (loadedPasses >= 8) break;
    }
  }

  for (let i = 0; i < 4; i += 1) {
    await driver.executeScript('window.scrollTo(0, document.body.scrollHeight * arguments[0]);', (i + 1) / 4);
    await sleep(400);
  }
  await driver.executeScript('window.scrollTo(0, 0);');
  await sleep(300);

  snapshot = await driver.executeScript(collectVisibleCianCards);
  visible = await readVisiblePage(driver);
  const pageCount = await driver.executeScript(readCianPageCount);
  const cards = Array.isArray(snapshot && snapshot.cards) ? snapshot.cards : [];
  const stats = snapshot && snapshot.stats ? snapshot.stats : {
    cardNodes: 0,
    flatLinks: 0,
    skippedNoLink: 0,
    skippedShare: 0,
    skippedNoPrice: 0,
    extracted: cards.length,
  };
  return {
    cards,
    visible,
    stats,
    pageCount: Number(pageCount) || 1,
    html: cards.length ? '' : await driver.getPageSource(),
  };
}

function isGoogleChrome(file) {
  const value = String(file || '').toLowerCase();
  return value.includes('google\\chrome\\application\\chrome.exe') && !value.includes('edge') && !value.includes('yandex');
}

function resolveChromeBinary() {
  const localAppData = process.env.LOCALAPPDATA || '';
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    path.join(localAppData, 'Google\\Chrome\\Application\\chrome.exe'),
  ];
  return candidates.find((file) => file && isGoogleChrome(file) && fs.existsSync(file)) || null;
}

function enabledVpnNames() {
  let listing = '';
  try {
    listing = execFileSync('tasklist', ['/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true });
  } catch (_) {
    return [];
  }
  const known = [
    ['Paper VPN', /paper vpn\.exe/i],
    ['xray', /xray\.exe/i],
    ['Windscribe', /windscribe\.exe/i],
    ['Happ', /happ\.exe/i],
    ['sing-box', /sing-box\.exe/i],
    ['Outline', /outline\.exe/i],
  ];
  return known.filter(([, pattern]) => pattern.test(listing)).map(([label]) => label);
}

function readWindowsProxy() {
  try {
    const buf = execFileSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings', '/v', 'ProxyServer'], { windowsHide: true });
    let out = buf.toString('utf8');
    if (!out.includes('ProxyServer')) out = buf.toString('utf16le');
    const match = out.match(/ProxyServer\s+REG_SZ\s+(\S+)/);
    return match ? match[1].trim() : '';
  } catch (_) {
    return '';
  }
}

function parseLocalProxy(value) {
  const raw = String(value || '').trim();
  const socks = raw.match(/socks=([^;\s]+)/i);
  const hostport = (socks ? socks[1] : raw).replace(/^socks5?:\/\//i, '');
  const match = hostport.match(/^(127\.0\.0\.1|localhost):(\d+)$/i);
  if (!match) return null;
  return {
    host: match[1],
    port: Number(match[2]),
    scheme: socks || /^socks/i.test(raw) ? 'socks5' : 'http',
  };
}

function portIsOpen(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port: Number(port), timeout: 400 });
    const finish = (value) => {
      socket.destroy();
      resolve(value);
    };
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

async function releaseStaleProfileLocks() {
  const portFile = path.join(PROFILE_DIR, 'DevToolsActivePort');
  if (fs.existsSync(portFile)) {
    const port = Number(String(fs.readFileSync(portFile, 'utf8')).split(/\r?\n/)[0]);
    if (port && await portIsOpen(port)) {
      const err = new Error('Уже открыт Chrome сбора. Закройте это окно и повторите.');
      err.code = 'SELENIUM_BUSY';
      throw err;
    }
  }
  for (const name of ['DevToolsActivePort', 'SingletonLock', 'SingletonCookie', 'SingletonSocket', 'lockfile']) {
    fs.rmSync(path.join(PROFILE_DIR, name), { force: true });
  }
}

function humanizeChromeError(err) {
  const message = String(err && err.message || err || '');
  if (err && err.code === 'SELENIUM_BUSY') return err;
  if (/ECONNREFUSED/.test(message)) {
    const wrapped = new Error('Chrome сбора закрылся, пока страница ещё читалась. Запустите сбор ещё раз.');
    wrapped.code = 'CHROME_DISCONNECTED';
    return wrapped;
  }
  if (/Chrome instance exited|session not created/i.test(message)) {
    const wrapped = new Error('Chrome сбора не запустился: предыдущее окно не отпустило профиль. Запустите сбор ещё раз.');
    wrapped.code = 'CHROME_EXITED';
    return wrapped;
  }
  return err;
}

function resolveChromeDriver(chromeBinary) {
  const { driverPath } = binaryPaths([
    '--browser', 'chrome',
    '--browser-path', chromeBinary,
    '--avoid-browser-download',
    '--skip-browser-in-path',
    '--language-binding', 'javascript',
    '--output', 'json',
  ]);
  if (!driverPath || !fs.existsSync(driverPath)) {
    throw new Error('Не удалось подготовить драйвер для Google Chrome.');
  }
  return driverPath;
}

async function collectCianListings(targetUrl, options = {}) {
  let lastError;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      return await collectWithChrome(targetUrl, options);
    } catch (err) {
      lastError = err;
      const message = String(err && err.message || '');
      const retryable = err.code !== 'SELENIUM_BUSY' && /ECONNREFUSED|Chrome instance exited|session not created/i.test(message);
      if (attempt === 2 || !retryable) break;
      await sleep(800);
    }
  }
  throw humanizeChromeError(lastError);
}

async function collectWithChrome(targetUrl, options = {}) {
  const parsedTarget = new URL(String(targetUrl || ''));
  const localAllowed = process.env.CIAN_SELENIUM_ALLOW_LOCAL === '1' && /^(127\.0\.0\.1|localhost)$/i.test(parsedTarget.hostname);
  if (!localAllowed && !/^https:\/\/(www\.)?cian\.ru\//i.test(parsedTarget.href)) {
    throw new Error('Ссылка должна вести на cian.ru.');
  }

  const chromeBinary = resolveChromeBinary();
  if (!chromeBinary) {
    throw new Error('Не найден Google Chrome. Сбор открывает только Chrome.');
  }

  fs.mkdirSync(PROFILE_DIR, { recursive: true });
  await releaseStaleProfileLocks();
  const localProxy = parseLocalProxy(readWindowsProxy());
  const vpnNames = enabledVpnNames();
  let proxyNote = '';
  if (!vpnNames.length && localProxy && !(await portIsOpen(localProxy.port))) {
    proxyNote = `В Windows указан локальный прокси ${localProxy.scheme}://${localProxy.host}:${localProxy.port}, но эта программа сейчас не запущена. Без неё www.cian.ru не отвечает.`;
  }

  const chromeOptions = new chrome.Options();
  chromeOptions.setChromeBinaryPath(chromeBinary);
  chromeOptions.setPageLoadStrategy('eager');
  chromeOptions.excludeSwitches('enable-automation');
  chromeOptions.addArguments(
    '--lang=ru-RU',
    '--window-size=1440,1000',
    '--disable-blink-features=AutomationControlled',
    '--disable-dev-shm-usage',
    '--no-first-run',
    '--no-default-browser-check',
    `--user-data-dir=${PROFILE_DIR}`
  );
  if (localProxy && !proxyNote) {
    chromeOptions.addArguments(`--proxy-server=${localProxy.scheme}://${localProxy.host}:${localProxy.port}`);
  }

  const service = new chrome.ServiceBuilder(resolveChromeDriver(chromeBinary));
  const driver = await new Builder()
    .disableEnvironmentOverrides()
    .forBrowser('chrome')
    .setChromeOptions(chromeOptions)
    .setChromeService(service)
    .build();
  const started = Date.now();
  try {
    await driver.sendDevToolsCommand('Page.addScriptToEvaluateOnNewDocument', {
      source: 'Object.defineProperty(navigator, "webdriver", { get: () => undefined });',
    }).catch(() => {});
    await driver.manage().setTimeouts({ implicit: 0, pageLoad: 120000 });

    const firstUrl = listingPageUrl(targetUrl, 1);
    await driver.get(firstUrl);

    const merged = new Map();
    const knownIds = new Set([...(options.knownIds || [])].map((id) => String(id)));
    const dailyNewSlots = Math.max(0, Number.isFinite(Number(options.dailyNewSlots)) ? Number(options.dailyNewSlots) : 20);
    let freshCount = 0;
    let html = '';
    let visible = { title: '', text: '', ready: 'loading' };
    let stats = { cardNodes: 0, flatLinks: 0, skippedNoLink: 0, skippedShare: 0, skippedNoPrice: 0, extracted: 0 };
    let pagesRead = 0;
    const maxPages = Math.min(100, Math.max(1, Number(options.maxPages) || 100));

    for (let page = 1; page <= maxPages; page += 1) {
      if (page > 1) await driver.get(listingPageUrl(targetUrl, page));
      const current = await readCardsFromOpenPage(driver);
      visible = current.visible;
      stats = current.stats || stats;
      if (!html) html = current.html;
      const before = merged.size;
      current.cards.forEach((card) => {
        if (!card || !card.id) return;
        const id = String(card.id);
        if (merged.has(id)) return;
        if (!knownIds.has(id)) {
          if (freshCount >= dailyNewSlots) return;
          freshCount += 1;
        }
        merged.set(id, card);
      });
      pagesRead = page;
      if (merged.size === before) break;
    }

    const pageUrl = visible.href || await driver.getCurrentUrl();
    const cards = [...merged.values()];
    const explained = cards.length ? null : explainEmptyPage(visible, { ...stats, url: pageUrl || targetUrl });
    if (explained && vpnNames.length) {
      explained.code = 'vpn_enabled';
      explained.statusLabel = 'Включён VPN';
      explained.reason = `Включён VPN (${vpnNames.join(', ')}). Из-за него страница ЦИАН пустая. Выключите VPN и повторите сбор.`;
    } else if (explained && proxyNote) {
      explained.reason = `${explained.reason} ${proxyNote}`;
    }

    return {
      url: listingPageUrl(pageUrl || targetUrl, 1),
      html,
      cards,
      pages: pagesRead,
      captcha: Boolean(explained && explained.code === 'captcha'),
      emptyReason: explained ? explained.code : '',
      reason: explained ? explained.reason : '',
      statusLabel: explained ? explained.statusLabel : '',
      diagnostics: {
        pageTitle: pageSnippet(visible.title),
        pageUrl: pageUrl || targetUrl,
        cardNodes: Number(stats.cardNodes) || 0,
        flatLinks: Number(stats.flatLinks) || 0,
        skippedNoLink: Number(stats.skippedNoLink) || 0,
        skippedShare: Number(stats.skippedShare) || 0,
        skippedNoPrice: Number(stats.skippedNoPrice) || 0,
      },
      transport: 'selenium',
      browser: 'chrome',
      elapsedMs: Date.now() - started,
    };
  } finally {
    await driver.quit().catch(() => {});
  }
}

module.exports = {
  collectCianListings,
  collectVisibleCianCards,
  explainEmptyPage,
  PROFILE_DIR,
  resolveChromeBinary,
};
