'use strict';
// Parse, validate and format an international phone number using only offline data.
// It never contacts anything. Everything it reports says what it is based on.
const { BY_ISO, BY_CC, SPECIAL_CC, RULES, carrierHint, nanpArea } = require('./number-intelligence-data');

const ERR = (code, message) => ({ ok: false, error: { code, message } });
const group = (d) => {
  const n = d.length;
  const sizes = n <= 4 ? [n] : n === 5 ? [2, 3] : n === 6 ? [3, 3] : n === 7 ? [3, 4] : n === 8 ? [4, 4] : n === 9 ? [3, 3, 3] : n === 10 ? [3, 3, 4] : n === 11 ? [3, 4, 4] : [4, 4, n - 8];
  const out = []; let i = 0;
  for (const s of sizes) { out.push(d.slice(i, i + s)); i += s; }
  return out.join(' ');
};

function findCallingCode(digits) {
  for (const len of [1, 2, 3]) { const cc = digits.slice(0, len); if (BY_CC.has(cc) || SPECIAL_CC[cc]) return cc; }
  return null;
}

function pickCountry(cc, nsn, hint) {
  const isos = BY_CC.get(cc) || [];
  if (isos.length <= 1) return { iso: isos[0] || null, shared: false, region: null };
  if (cc === '1') {
    const a = nanpArea(nsn.slice(0, 3));
    if (a) return { iso: a.iso, shared: true, region: a.region, basis: 'NANP area code assignment' };
    return { iso: hint && isos.includes(hint) ? hint : null, shared: true, region: null, unresolved: true };
  }
  if (cc === '7') return { iso: /^[67]/.test(nsn) ? 'KZ' : 'RU', shared: true, region: null, basis: 'leading digits of the national number (6 and 7 are Kazakhstan)' };
  if (cc === '44') {
    if (/^(1481|7781|7839|7911)/.test(nsn)) return { iso: 'GG', shared: true, region: null, basis: 'area code' };
    if (/^(1534|7509|7797|7937)/.test(nsn)) return { iso: 'JE', shared: true, region: null, basis: 'area code' };
    if (/^(1624|7524|7624|7924)/.test(nsn)) return { iso: 'IM', shared: true, region: null, basis: 'area code' };
    return { iso: 'GB', shared: true, region: null, basis: 'default for +44' };
  }
  return { iso: isos[0], shared: true, region: null };
}

function classify(iso, nsn) {
  const rule = RULES[iso];
  if (!rule) return { type: 'unknown', basis: 'Orkardch has no numbering rules recorded for this country, so the line type cannot be determined offline.' };
  if (rule.tollfree && rule.tollfree.test(nsn)) return { type: 'toll_free', basis: 'matches the national toll-free range' };
  if (rule.premium && rule.premium.test(nsn)) return { type: 'premium_rate', basis: 'matches the national premium-rate range' };
  if (rule.voip && rule.voip.test(nsn)) return { type: 'voip', basis: 'matches a national range allocated to internet telephony' };
  if (rule.mobile && rule.mobile.test(nsn)) return { type: 'mobile', basis: 'matches the national mobile numbering range' };
  if (rule.fixed && rule.fixed.test(nsn)) return { type: 'fixed_line', basis: 'matches the national fixed-line numbering range' };
  if (rule.mixed) return { type: 'fixed_or_mobile', basis: 'this country shares one numbering range between fixed and mobile lines' };
  return { type: 'unknown', basis: 'does not match a range recorded for this country' };
}

const PORTABILITY = {
  true: 'Number portability exists in this country: a number can move to another carrier and keep its digits. Any carrier implied by the prefix is the ORIGINAL allocation and may be out of date. Only a live carrier lookup can show the current carrier.',
  false: 'Portability is not available here according to the data Orkardch holds.',
  undefined: 'Orkardch does not hold portability information for this country. Treat any carrier implied by the prefix as the original allocation, which may no longer be current.',
};

function formatNational(iso, nsn) {
  const rule = RULES[iso] || {};
  if (rule.shape) return `(${nsn.slice(0, 3)}) ${nsn.slice(3, 6)}-${nsn.slice(6)}`;
  return `${rule.trunk && rule.trunk !== '' ? rule.trunk : ''}${group(nsn)}`.trim();
}

/**
 * parseNumber('+49 30 901820')  or  parseNumber('0171 2345678', { defaultRegion: 'DE' })
 * Returns { ok, ... } with everything labelled by basis, or { ok:false, error }.
 */
function parseNumber(input, { defaultRegion } = {}) {
  let raw = String(input == null ? '' : input).trim();
  if (!raw) return ERR('EMPTY', 'Enter a phone number.');
  let extension = null;
  const ext = /(?:\s*(?:ext\.?|extension|x|#)\s*)(\d{1,6})\s*$/i.exec(raw);
  if (ext) { extension = ext[1]; raw = raw.slice(0, ext.index).trim(); }
  if (/[A-Za-z]/.test(raw)) return ERR('LETTERS', 'Phone numbers with letters (vanity numbers) cannot be resolved. Enter the digits.');
  if (/[^\d\s()+.\-\/]/.test(raw)) return ERR('BAD_CHARACTER', 'Only digits, spaces and + ( ) - . / are allowed in a phone number.');
  if ((raw.match(/\+/g) || []).length > 1 || (raw.includes('+') && !raw.startsWith('+'))) return ERR('BAD_PLUS', 'A + is only allowed once, at the very start.');
  let digits = raw.replace(/\D/g, '');
  if (!digits) return ERR('EMPTY', 'Enter a phone number.');
  const notes = [];
  const region = defaultRegion ? String(defaultRegion).toUpperCase() : null;
  const regionInfo = region ? BY_ISO.get(region) : null;
  if (region && !regionInfo) return ERR('BAD_REGION', `Unknown country code "${defaultRegion}".`);

  let cc; let nsn;
  let international = raw.startsWith('+');
  if (!international && /^00/.test(digits) && !(regionInfo && regionInfo.cc === '1')) { international = true; digits = digits.slice(2); notes.push('The leading 00 was read as the international dialling prefix.'); }
  else if (!international && regionInfo && regionInfo.cc === '1' && /^011/.test(digits)) { international = true; digits = digits.slice(3); notes.push('The leading 011 was read as the international dialling prefix.'); }
  if (international) {
    cc = findCallingCode(digits);
    if (!cc) return ERR('UNKNOWN_CC', 'The country calling code at the start of this number is not assigned.');
    nsn = digits.slice(cc.length);
  } else {
    if (!regionInfo) return ERR('NO_COUNTRY', 'This number has no country code. Start it with + and the country code, or choose a country.');
    cc = regionInfo.cc;
    const rule = RULES[region] || {};
    const [min, max] = rule.len || [4, 14];
    const trunk = rule.trunk === undefined ? '0' : rule.trunk;
    const hasTrunk = Boolean(trunk) && digits.startsWith(trunk);
    const intlCand = digits.startsWith(cc) ? digits.slice(cc.length) : null;
    if (!hasTrunk && intlCand && intlCand.length >= min && intlCand.length <= max) {
      nsn = intlCand;
      notes.push(`The number begins with ${cc} (the calling code of ${regionInfo.name}) and has no trunk prefix, so it was read as international: +${cc}${nsn}. If you meant a national number, type its leading ${trunk || 'digits'}.`);
    } else {
      nsn = hasTrunk ? digits.slice(trunk.length) : digits;
      if (hasTrunk) notes.push(`The national trunk prefix "${trunk}" was removed.`);
    }
  }
  if (SPECIAL_CC[cc] && !BY_CC.has(cc)) return { ok: true, e164: `+${cc}${nsn}`, countryCode: cc, nsn, special: SPECIAL_CC[cc], valid: null, validity: { basis: 'This is a non-geographic or shared service code, not a country.' }, lineType: 'unknown', variants: { e164: `+${cc}${nsn}`, intlCompact: `+${cc}${nsn}`, digits: { intl: `${cc}${nsn}`, national: nsn, nsn } }, notes, extension, countryName: SPECIAL_CC[cc], regionIso: null, shared: false };
  if (nsn.length < 4) return ERR('TOO_SHORT', 'This number is too short to be a complete phone number.');
  if (cc.length + nsn.length > 15) return ERR('TOO_LONG', 'Phone numbers have at most 15 digits including the country code (ITU-T E.164). This one is longer.');

  const pick = pickCountry(cc, nsn, region);
  const iso = pick.iso;
  const country = iso ? BY_ISO.get(iso) : null;
  const ruleIso = iso || (cc === '1' ? 'US' : null);
  const rule = ruleIso ? RULES[ruleIso] : null;
  let valid = null; let validity;
  if (rule) {
    const [min, max] = rule.len;
    const label = country ? country.name : 'North American';
    const lenOk = nsn.length >= min && nsn.length <= max;
    const shapeOk = rule.shape ? rule.shape.test(nsn) : true;
    const cl = classify(ruleIso, nsn);
    valid = lenOk && shapeOk && (cl.type !== 'unknown' || !(rule.mobile || rule.fixed));
    validity = { basis: valid ? 'The length and leading digits fit the national numbering plan recorded in Orkardch (an approximation of the public plan).' : !lenOk ? `A ${label} number has ${min === max ? min : `${min} to ${max}`} digits after the country code; this one has ${nsn.length}.` : 'The leading digits do not fit any range in the national numbering plan recorded in Orkardch.' };
    if (valid && pick.unresolved) validity.basis += ' The area code is not in Orkardch\'s table.';
  } else {
    valid = nsn.length >= 4 && nsn.length <= 14 ? null : false;
    validity = { basis: 'Orkardch has no detailed numbering rules for this country. Only the length is plausible; the number may or may not exist.' };
  }
  const line = ruleIso ? classify(ruleIso, nsn) : { type: 'unknown', basis: 'country not determined' };
  const ch = iso ? carrierHint(iso, nsn) : null;
  const e164 = `+${cc}${nsn}`;
  const intlCompact = e164;
  const trunkOut = rule ? (rule.trunk === undefined ? '0' : rule.trunk) : '0';
  const nationalFmt = ruleIso ? formatNational(ruleIso, nsn) : null;
  const intlFmt = rule && rule.shape ? `+${cc} ${nsn.slice(0, 3)}-${nsn.slice(3, 6)}-${nsn.slice(6)}` : `+${cc} ${group(nsn)}`;
  const variants = {
    e164, intlCompact, intlSpaced: intlFmt, national: nationalFmt, nationalCompact: ruleIso ? `${trunkOut}${nsn}` : null,
    nanp: rule && rule.shape ? [`${nsn.slice(0, 3)}-${nsn.slice(3, 6)}-${nsn.slice(6)}`, `${nsn.slice(0, 3)}.${nsn.slice(3, 6)}.${nsn.slice(6)}`, `1-${nsn.slice(0, 3)}-${nsn.slice(3, 6)}-${nsn.slice(6)}`] : [],
    digits: { intl: `${cc}${nsn}`, national: `${trunkOut}${nsn}`, nsn },
  };
  return {
    ok: true, input: String(input).trim(), e164, countryCode: cc, nsn, extension, notes,
    regionIso: iso, countryName: country ? country.name : (cc === '1' ? 'North American Numbering Plan (US, Canada, Caribbean; country not resolved)' : null), sharedCallingCode: pick.shared,
    sharedCodeCountries: BY_CC.get(cc) || [],
    international: intlFmt, national: nationalFmt, valid, validity,
    lineType: line.type, lineBasis: line.basis,
    areaRegion: pick.region ? { name: pick.region, basis: `${pick.basis || 'area code table'}: the region the code was originally assigned to. It is NOT where the number is used today.` } : null,
    carrierHint: ch ? { name: ch, basis: 'original mobile prefix allocation (offline data)', note: PORTABILITY[String(rule && rule.mnp)] } : null,
    portability: { status: rule && rule.mnp !== undefined ? (rule.mnp ? 'available' : 'not available') : 'unknown', note: PORTABILITY[String(rule && rule.mnp)] },
    variants,
  };
}

/** The strings worth searching for, best first (deduplicated). */
function searchVariants(p) {
  const v = p.variants;
  return [...new Set([v.e164, v.intlSpaced, v.national, v.nationalCompact, ...(v.nanp || [])].filter(Boolean))];
}

module.exports = { parseNumber, searchVariants, group };
