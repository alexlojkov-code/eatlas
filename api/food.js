/* /api/food?code=4600000000000 — продукт по штрихкоду из открытой базы Open Food Facts (ODbL).
   Сервер нужен, чтобы: не открывать сторонний домен в CSP, представиться базе по её правилам (User-Agent),
   привести состав к полям дневника и ограничить частоту запросов. Данные пользователя в базу не уходят — только цифры кода. */
import { route, send, problem, ipKey, takeDaily } from './_lib/server.js';

const OFF_URL = process.env.OFF_URL || 'https://world.openfoodfacts.org'; // OFF_URL — только для локальных тестов
const LIMIT_IP = Number(process.env.FOOD_DAILY_LIMIT_IP || 300);
const FIELDS = 'code,product_name,product_name_ru,product_name_uz,product_name_en,generic_name,brands,quantity,product_quantity,product_quantity_unit,serving_quantity,serving_quantity_unit,nutriments,nutrition_data_per';

/* Контрольная цифра EAN-8 / UPC-A / EAN-13 / GTIN-14 */
export function validCode(code) {
  if (!/^\d{8}$|^\d{12,14}$/.test(code)) return false;
  const d = code.split('').map(Number), check = d.pop();
  const sum = d.reverse().reduce((a, x, i) => a + x * (i % 2 ? 1 : 3), 0);
  return (10 - (sum % 10)) % 10 === check;
}

const num = v => { const n = typeof v === 'string' ? Number(v.replace(',', '.')) : Number(v); return Number.isFinite(n) && n >= 0 ? n : null; };
const round = (v, p = 1) => Math.round(v * 10 ** p) / 10 ** p;
const clean = s => String(s || '').replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim();

/* Состав на 100 г (мл) в полях дневника. null — если у продукта нет пищевой ценности */
export function per100From(n) {
  if (!n || typeof n !== 'object') return null;
  const g = k => num(n[k + '_100g']);
  let kcal = g('energy-kcal');
  if (kcal == null && g('energy-kj') != null) kcal = g('energy-kj') / 4.184;
  if (kcal == null && g('energy') != null) kcal = g('energy') / 4.184; // «energy» в базе — в кДж
  const protein = g('proteins'), fat = g('fat'), carbs = g('carbohydrates');
  if (kcal == null && protein == null && fat == null && carbs == null) return null;
  if (kcal == null) kcal = (protein || 0) * 4 + (carbs || 0) * 4 + (fat || 0) * 9;
  let sodium = g('sodium');
  if (sodium == null && g('salt') != null) sodium = g('salt') / 2.5;
  const chol = g('cholesterol');
  const out = {
    kcal: round(kcal, 0), protein_g: round(protein || 0), fat_g: round(fat || 0), carbs_g: round(carbs || 0),
    fiber_g: round(g('fiber') || 0), sugar_g: round(g('sugars') || 0), sat_fat_g: round(g('saturated-fat') || 0),
    sodium_mg: round((sodium || 0) * 1000, 0), cholesterol_mg: round((chol || 0) * 1000, 0),
  };
  // явный мусор в базе (ошибки ввода) — не показываем
  if (out.kcal > 950 || out.protein_g + out.fat_g + out.carbs_g > 105) return null;
  return out;
}

export function productFrom(p, code) {
  const per100 = per100From(p.nutriments);
  const unit = String(p.serving_quantity_unit || p.product_quantity_unit || '').toLowerCase();
  const liquid = unit === 'ml' || unit === 'cl' || unit === 'l' || /\b\d+([.,]\d+)?\s*(ml|мл|l|л|cl)\b/i.test(String(p.quantity || ''));
  const serving = num(p.serving_quantity), pack = num(p.product_quantity);
  const names = { ru: clean(p.product_name_ru), uz: clean(p.product_name_uz), en: clean(p.product_name_en), any: clean(p.product_name || p.generic_name) };
  const brand = clean(String(p.brands || '').split(',')[0]);
  return {
    code,
    names: Object.fromEntries(Object.entries(names).filter(([, v]) => v).map(([k, v]) => [k, v.slice(0, 80)])),
    brand: brand.slice(0, 40),
    quantity: clean(p.quantity).slice(0, 30),
    serving: serving && serving > 0 && serving <= 2000 ? round(serving, 0) : null,
    pack: pack && pack > 0 && pack <= 5000 ? round(pack, 0) : null,
    liquid,
    per100,
  };
}

export default route(['GET'], async (req, res) => {
  const code = String(req.query?.code || '').replace(/\D/g, '');
  if (!validCode(code)) return problem(res, 400, 'BAD_CODE', 'Not a valid EAN/UPC barcode');
  if ((await takeDaily(ipKey(req, 'food-ip'), LIMIT_IP)) === false) return problem(res, 429, 'TOO_MANY', 'Too many requests, try again later');

  // UPC-A (12 цифр) в базе часто лежит как EAN-13 с ведущим нулём, и наоборот
  const variants = [code, code.length === 12 ? '0' + code : code.length === 13 && code[0] === '0' ? code.slice(1) : null].filter(Boolean);
  let j = null;
  for (const c of variants) {
    let r;
    try {
      r = await fetch(`${OFF_URL}/api/v2/product/${c}.json?fields=${FIELDS}`, {
        headers: { 'User-Agent': 'Eatlas/1.0 (+https://eatlas-app.vercel.app)', Accept: 'application/json' },
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      return problem(res, 502, 'UPSTREAM', 'Food database is unavailable');
    }
    if (r.status === 404) continue;
    if (r.status === 429) return problem(res, 503, 'UPSTREAM_BUSY', 'Food database is busy');
    if (!r.ok) return problem(res, 502, 'UPSTREAM', 'Food database is unavailable');
    const body = await r.json().catch(() => null);
    if (body && body.status !== 0 && body.product) { j = body; break; }
  }
  if (!j) return problem(res, 404, 'NOT_FOUND', 'Product not found');
  const product = productFrom(j.product, code);
  if (!product.per100) return send(res, 200, Object.assign(product, { incomplete: true }));
  send(res, 200, product);
});
