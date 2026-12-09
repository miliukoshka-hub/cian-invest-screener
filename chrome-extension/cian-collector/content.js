'use strict';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function collectVisibleCianCards() {
  const cards = [...document.querySelectorAll('[data-name="CardComponent"]')];
  const result = [];
  for (const card of cards) {
    const text = card.innerText || '';
    const anchor = card.querySelector('a[href*="/sale/flat/"]');
    if (!anchor) continue;
    const url = String(anchor.href || '').split('?')[0];
    const idMatch = url.match(/\/sale\/flat\/(\d{6,})\//);
    if (!idMatch) continue;

    const titleEl = card.querySelector('[data-mark="OfferTitle"], [data-mark="OfferSubtitle"], h3');
    const title = (titleEl?.innerText || text.split('\n')[0] || 'Объект ЦИАН').trim();
    if (/(?:^|[\s,;:])(?:доля|доли|долю|долей)\s+(?:в\s+)?(?:квартире|комнате|праве)|\d+\s*\/\s*\d+\s*дол(?:я|и|ю|ей)|долев\w*\s+собственност|часть\s+(?:квартир|комнат)/i.test(`${title} ${text}`)) continue;
    const priceText = card.querySelector('[data-mark="MainPrice"]')?.innerText ||
      (text.match(/([\d\s\u00a0]{6,})\s*(?:₽|руб(?:\.|лей)?)/i) || [])[1] || '';
    const price = Number(String(priceText).replace(/\D/g, '')) || 0;
    const areaMatch = (title + ' ' + text).match(/(\d+(?:[,.]\d+)?)\s*(?:м²|m2|кв\.?\s*м)/i);
    const area = areaMatch ? Number(areaMatch[1].replace(',', '.')) : 0;
    if (!price || !area) continue;

    const floorMatch = (title + ' ' + text).match(/(\d+)\s*\/\s*(\d+)\s*(?:этаж|эт)/i);
    const geo = card.querySelector('[data-name="SpecialGeo"]')?.innerText || '';
    const metroMatch = geo.match(/([^\n,•]+)[,\s]+(\d{1,2})\s*мин/i) || text.match(/([А-ЯЁ][А-Яа-яЁё\s-]{2,35})\s*(\d{1,2})\s*мин(?:ут[аы])?\s*(?:пешком)?/i);
    const address = [...card.querySelectorAll('[data-name="GeoLabel"]')].map((el) => el.innerText.trim()).filter(Boolean).join(', ');
    const lower = text.toLowerCase();
    const roomsMatch = (title + ' ' + text).match(/(студи\w*|\d+\s*[-–]?\s*(?:комнатн\w*|к\.?))/i);
    const rooms = roomsMatch ? (/студи/i.test(roomsMatch[1]) ? 'Студия' : roomsMatch[1]) : '';
    const apartment = /апартамент|апарт-отел|мфк/.test(lower);
    const serviceApartment = /апарт-отел|апарт отел|сервисн\w* апартамент/.test(lower);
    const repairState = /без отделк|без ремонта|под ремонт|чернов/.test(lower) ? 'no_repair' :
      /white\s*box|предчист/.test(lower) ? 'whitebox' :
      /евроремонт|дизайнерск|свежий ремонт/.test(lower) ? 'good' : 'standard';

    result.push({
      id: idMatch[1], title, url,
      propertyType: serviceApartment ? 'apart_hotel' : apartment ? 'apart_office' : 'flat',
      marketType: /первичная продажа|новострой|дду|застройщик|сдача корпуса/i.test(text) ? 'newbuild' : 'secondary',
      rooms, area,
      floor: floorMatch ? Number(floorMatch[1]) : null,
      floorsTotal: floorMatch ? Number(floorMatch[2]) : null,
      price,
      pricePerSqm: Math.round(price / area),
      metro: metroMatch ? metroMatch[1].trim() : '',
      metroTime: metroMatch ? Number(metroMatch[2]) : null,
      address, repairState,
      description: text.slice(0, 900),
      activeListing: true,
    });
  }
  return { title: document.title, url: location.href, cards: result };
}

let autoCollectStarted = false;

async function runAutoCollect() {
  if (autoCollectStarted) return;
  if (!/^https:\/\/(www\.)?cian\.ru\//i.test(location.href)) return;
  autoCollectStarted = true;

  let intentPayload;
  try {
    const response = await fetch('http://localhost:3456/api/collect-intent', { method: 'GET' });
    intentPayload = await response.json();
  } catch (_) {
    return;
  }

  if (!intentPayload?.ok || !intentPayload.active || !intentPayload.intent) return;
  const intent = intentPayload.intent;

  const pageKey = (() => {
    try {
      const u = new URL(location.href);
      u.searchParams.delete('p');
      u.searchParams.delete('page');
      return u.toString();
    } catch (_) {
      return location.href;
    }
  })();

  if (intent.pageKey && intent.pageKey !== pageKey) {
    try {
      const target = new URL(intent.pageKey);
      const current = new URL(pageKey);
      if (target.origin !== current.origin || target.pathname !== current.pathname) return;
      const pairs = [...target.searchParams.entries()].filter(([k]) => k !== 'p' && k !== 'page');
      const sameSearch = pairs.every(([k, v]) => current.searchParams.get(k) === v);
      if (!sameSearch) return;
    } catch (_) {
      return;
    }
  }

  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    const refreshed = await fetch('http://localhost:3456/api/collect-intent').then((r) => r.json()).catch(() => null);
    if (!refreshed?.active) return;

    const snapshot = collectVisibleCianCards();
    if (snapshot.cards.length > 0) {
      try {
        const importResponse = await fetch('http://localhost:3456/api/browser-import', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sourceUrl: snapshot.url,
            items: snapshot.cards,
            filters: intent.filters || {},
            investorSettings: intent.investorSettings || {},
            autoCollect: true,
          }),
        });
        const data = await importResponse.json();
        if (!importResponse.ok || !data.ok) throw new Error(data.error || 'Импорт не выполнен');
        await fetch('http://localhost:3456/api/collect-intent/complete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            scannedCount: data.meta?.scannedCount || snapshot.cards.length,
            totalCount: data.items?.length || 0,
            sourceUrl: snapshot.url,
          }),
        });
      } catch (error) {
        await fetch('http://localhost:3456/api/collect-intent/complete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ error: error.message || 'Сбор не выполнен' }),
        });
      }
      return;
    }
    await sleep(2000);
  }

  await fetch('http://localhost:3456/api/collect-intent/complete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ error: 'На странице не появились карточки. Проверьте выдачу и расширение.' }),
  });
}

runAutoCollect();