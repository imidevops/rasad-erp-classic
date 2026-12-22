// Code 128 (set B) barcode as SVG, for shelf / item labels.
'use strict';
const C128 = ('212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 ' +
  '123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 ' +
  '111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 ' +
  '231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 111422 121124 121421 ' +
  '141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 ' +
  '124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 114131 ' +
  '311141 411131 211412 211214 211232 2331112').split(' ');

function code128(text) {
  const codes = [104]; // start code B
  for (const ch of String(text)) {
    const c = ch.charCodeAt(0) - 32;
    if (c < 0 || c > 94) throw new Error('Barcode supports plain ASCII only');
    codes.push(c);
  }
  codes.push(codes.reduce((s, c, i) => s + c * (i || 1), 0) % 103, 106);
  return codes.map(c => C128[c]).join(''); // module widths: bar, space, bar, ...
}

function code128svg(text, height = 40) {
  let x = 10, bars = '';
  [...code128(text)].forEach((d, i) => {
    if (i % 2 === 0) bars += `<rect x="${x}" y="0" width="${d}" height="${height}"/>`;
    x += +d;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${x + 10} ${height}" preserveAspectRatio="none" class="bc">${bars}</svg>`;
}

if (typeof module !== 'undefined') module.exports = { C128, code128, code128svg };
