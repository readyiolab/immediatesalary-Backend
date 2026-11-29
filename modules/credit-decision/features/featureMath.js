/**
 * Shared numeric helpers for feature extractors (zero-division, CV, slope, skew, entropy).
 */

function num(v, fallback = null) {
  if (v == null || v === '') return fallback;
  if (typeof v === 'boolean') return v ? 1 : 0;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function flag01(condition) {
  return condition ? 1 : 0;
}

function safeDiv(a, b, fallback = 0) {
  const na = Number(a);
  const nb = Number(b);
  if (!Number.isFinite(na) || !Number.isFinite(nb) || nb === 0) return fallback;
  return na / nb;
}

function mean(arr) {
  const vals = (arr || []).map(Number).filter((n) => Number.isFinite(n));
  if (!vals.length) return null;
  return vals.reduce((s, v) => s + v, 0) / vals.length;
}

function std(arr) {
  const vals = (arr || []).map(Number).filter((n) => Number.isFinite(n));
  if (vals.length < 2) return null;
  const m = mean(vals);
  const variance = vals.reduce((s, v) => s + (v - m) ** 2, 0) / vals.length;
  return Math.sqrt(variance);
}

/** CV = std/mean; only when mean > 0; cap at 999 */
function coeffVar(arr) {
  const m = mean(arr);
  if (m == null || m <= 0) return 0;
  const s = std(arr);
  if (s == null) return 0;
  return Math.min(999, s / m);
}

/** Least-squares slope (polyfit degree 1) */
function linearSlope(values) {
  const ys = (values || []).map(Number).filter((n) => Number.isFinite(n));
  const n = ys.length;
  if (n < 2) return 0;
  let sumX = 0;
  let sumY = 0;
  let sumXY = 0;
  let sumXX = 0;
  for (let i = 0; i < n; i += 1) {
    sumX += i;
    sumY += ys[i];
    sumXY += i * ys[i];
    sumXX += i * i;
  }
  const denom = n * sumXX - sumX * sumX;
  if (denom === 0) return 0;
  return (n * sumXY - sumX * sumY) / denom;
}

/** Population skewness */
function skewness(arr) {
  const vals = (arr || []).map(Number).filter((n) => Number.isFinite(n));
  const n = vals.length;
  if (n < 3) return 0;
  const m = mean(vals);
  const s = std(vals);
  if (!s) return 0;
  const third = vals.reduce((acc, v) => acc + ((v - m) / s) ** 3, 0) / n;
  return third;
}

/** Shannon entropy over 10 equal-width bins of amounts */
function shannonEntropy(amounts, bins = 10) {
  const vals = (amounts || []).map(Number).filter((n) => Number.isFinite(n));
  if (vals.length < 2) return 0;
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  if (min === max) return 0;
  const width = (max - min) / bins;
  const counts = new Array(bins).fill(0);
  for (const v of vals) {
    let idx = Math.floor((v - min) / width);
    if (idx >= bins) idx = bins - 1;
    if (idx < 0) idx = 0;
    counts[idx] += 1;
  }
  const total = vals.length;
  let entropy = 0;
  for (const c of counts) {
    if (c === 0) continue;
    const p = c / total;
    entropy -= p * Math.log(p);
  }
  return entropy;
}

function daysBetween(a, b) {
  const da = a ? new Date(a) : null;
  const db = b ? new Date(b) : null;
  if (!da || !db || Number.isNaN(da.getTime()) || Number.isNaN(db.getTime())) return null;
  return Math.floor((db.getTime() - da.getTime()) / (24 * 60 * 60 * 1000));
}

function parseMaybe(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function ynFlag(v) {
  if (v === true || v === 1 || v === '1' || String(v).toUpperCase() === 'Y') return 1;
  if (v === false || v === 0 || v === '0' || String(v).toUpperCase() === 'N') return 0;
  return null;
}

function setMapped(features, availability, name, value, source = 'mapped') {
  if (value === undefined || value === null || (typeof value === 'number' && !Number.isFinite(value))) {
    availability[name] = 'unavailable';
    features[name] = null;
    return;
  }
  features[name] = value;
  availability[name] = source;
}

module.exports = {
  num,
  flag01,
  safeDiv,
  mean,
  std,
  coeffVar,
  linearSlope,
  skewness,
  shannonEntropy,
  daysBetween,
  parseMaybe,
  ynFlag,
  setMapped,
};
