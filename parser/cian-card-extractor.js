'use strict';

function collectVisibleCianCards() {
  const cards = [...document.querySelectorAll('[data-name="CardComponent"]')];
  const stats = {
    cardNodes: cards.length,
    flatLinks: document.querySelectorAll('a[href*="/sale/flat/"]').length,
    skippedNoLink: 0,
    skippedShare: 0,
    skippedNoPrice: 0,
    extracted: 0,
  };
  const result = [];
  for (const card of cards) {
    const text = card.innerText || '';
    const anchor = card.querySelector('a[href*="/sale/flat/"]');
    if (!anchor) {
      stats.skippedNoLink += 1;
      continue;
    }
    const url = String(anchor.href || '').split('?')[0];
    const idMatch = url.match(/\/sale\/flat\/(\d{6,})\//);
    if (!idMatch) {
      stats.skippedNoLink += 1;
      continue;
    }

    const titleEl = card.querySelector('[data-mark="OfferTitle"], [data-mark="OfferSubtitle"], h3');
    const title = (titleEl && titleEl.innerText || text.split('\n')[0] || 'Объект ЦИАН').trim();
    if (/(?:^|[\s,;:])(?:доля|доли|долю|долей)\s+(?:в\s+)?(?:квартире|комнате|праве)|\d+\s*\/\s*\d+\s*дол(?:я|и|ю|ей)|долев\w*\s+собственност|часть\s+(?:квартир|комнат)/i.test(`${title} ${text}`)) {
      stats.skippedShare += 1;
      continue;
    }
    const priceText = (card.querySelector('[data-mark="MainPrice"]') && card.querySelector('[data-mark="MainPrice"]').innerText) ||
      (text.match(/([\d\s\u00a0]{6,})\s*(?:₽|руб(?:\.|лей)?)/i) || [])[1] || '';
    const price = Number(String(priceText).replace(/\D/g, '')) || 0;
    const areaMatch = (title + ' ' + text).match(/(\d+(?:[,.]\d+)?)\s*(?:м²|м2|кв\.?\s*м)/i);
    const area = areaMatch ? Number(areaMatch[1].replace(',', '.')) : 0;
    if (!price || !area) {
      stats.skippedNoPrice += 1;
      continue;
    }

    const floorMatch = (title + ' ' + text).match(/(\d+)\s*\/\s*(\d+)\s*(?:этаж|эт)/i);
    const geo = (card.querySelector('[data-name="SpecialGeo"]') && card.querySelector('[data-name="SpecialGeo"]').innerText) || '';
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
      id: idMatch[1],
      title,
      url,
      propertyType: serviceApartment ? 'apart_hotel' : apartment ? 'apart_office' : 'flat',
      marketType: /первичная продажа|новострой|дду|застройщик|сдача корпуса/i.test(text) ? 'newbuild' : 'secondary',
      rooms,
      area,
      floor: floorMatch ? Number(floorMatch[1]) : null,
      floorsTotal: floorMatch ? Number(floorMatch[2]) : null,
      price,
      pricePerSqm: Math.round(price / area),
      metro: metroMatch ? metroMatch[1].trim() : '',
      metroTime: metroMatch ? Number(metroMatch[2]) : null,
      address,
      repairState,
      description: text.slice(0, 900),
      activeListing: true,
    });
    stats.extracted += 1;
  }
  return { title: document.title, url: location.href, cards: result, stats };
}

module.exports = { collectVisibleCianCards };
