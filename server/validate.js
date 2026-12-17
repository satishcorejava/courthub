export class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const bad = msg => new HttpError(400, msg, 'VALIDATION');
export const notFound = (what = 'Resource') => new HttpError(404, `${what} not found`, 'NOT_FOUND');

export function str(v, name, { max = 120, optional = false } = {}) {
  if (v === undefined || v === null) v = '';
  if (typeof v !== 'string') throw bad(`${name} must be text`);
  v = v.trim();
  if (!v) {
    if (optional) return '';
    throw bad(`${name} is required`);
  }
  if (v.length > max) throw bad(`${name} is too long (max ${max} characters)`);
  return v;
}

export function int(v, name, { min = 0, max = 1e9 } = {}) {
  if (!Number.isInteger(v) || v < min || v > max) throw bad(`${name} must be a whole number between ${min} and ${max}`);
  return v;
}

export function bool(v, name) {
  if (typeof v !== 'boolean') throw bad(`${name} must be true or false`);
  return v;
}

export function oneOf(v, name, list) {
  if (!list.includes(v)) throw bad(`${name} must be one of: ${list.join(', ')}`);
  return v;
}

export function email(v) {
  v = str(v, 'Email', { max: 160 }).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) throw bad('Email is not valid');
  return v;
}

export function password(v) {
  if (typeof v !== 'string' || v.length < 8 || v.length > 200) throw bad('Password must be at least 8 characters');
  return v;
}

export function currency(v) {
  v = str(v, 'Currency', { max: 3 }).toUpperCase();
  try {
    new Intl.NumberFormat('en', { style: 'currency', currency: v });
  } catch {
    throw bad('Currency must be an ISO code such as INR, USD or EUR');
  }
  if (!/^[A-Z]{3}$/.test(v)) throw bad('Currency must be an ISO code such as INR, USD or EUR');
  return v;
}

/** Only apply a validator when the field is present (PATCH semantics). */
export const opt = (v, fn) => (v === undefined ? undefined : fn(v));
