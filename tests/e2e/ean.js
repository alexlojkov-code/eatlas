/* Рисует штрихкод EAN-13 на canvas — для проверки распознавателя без камеры */
const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const G = L.map(c => c.split('').map(b => (b === '0' ? '1' : '0')).reverse().join(''));
const R = L.map(c => c.split('').map(b => (b === '0' ? '1' : '0')).join(''));
const PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];

export function ean13Bits(code) {
  const d = code.split('').map(Number), par = PARITY[d[0]];
  let bits = '101';
  for (let i = 1; i <= 6; i++) bits += (par[i - 1] === 'L' ? L : G)[d[i]];
  bits += '01010';
  for (let i = 7; i <= 12; i++) bits += R[d[i]];
  return bits + '101';
}

/* Холст размером с кадр камеры (1280×720), штрихкод по центру; videoWidth/Height — как у <video> */
export function ean13Canvas(code, { w = 1280, h = 720, module = 6 } = {}) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#f3efe6'; ctx.fillRect(0, 0, w, h);
  const bits = ean13Bits(code), bw = bits.length * module, x0 = Math.round((w - bw) / 2), bh = Math.round(h * 0.3), y0 = Math.round((h - bh) / 2);
  ctx.fillStyle = '#fff'; ctx.fillRect(x0 - module * 12, y0 - 20, bw + module * 24, bh + 40);
  ctx.fillStyle = '#111';
  [...bits].forEach((b, i) => { if (b === '1') ctx.fillRect(x0 + i * module, y0, module, bh); });
  Object.defineProperty(c, 'videoWidth', { value: w });
  Object.defineProperty(c, 'videoHeight', { value: h });
  Object.defineProperty(c, 'readyState', { value: 4 });
  return c;
}
