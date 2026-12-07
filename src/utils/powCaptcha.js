/**
 * ALTCHA Proof-of-Work (PoW) Captcha powered by official `altcha-lib`
 * Stateless HMAC-signed verification, zero external network calls, native Cloudflare Workers support.
 */
import { createChallenge, verifySolution } from 'altcha-lib/v1';

export const CAPTCHA_PROVIDERS = ['turnstile', 'pow'];
export const DEFAULT_CAPTCHA_PROVIDER = 'turnstile';

export const POW_DIFFICULTY_LEVELS = {
  low: { maxNumber: 25_000 },
  medium: { maxNumber: 60_000 },
  high: { maxNumber: 150_000 }
};
export const DEFAULT_POW_DIFFICULTY = 'medium';

const POW_CHALLENGE_TTL_MS = 5 * 60 * 1000;
const POW_TOKEN_PREFIX = 'pow.';
const MAX_REPLAY_CACHE_SIZE = 2000;

// In-memory replay guard per Worker isolate
const usedChallenges = new Map();

export function normalizeCaptchaProvider(value) {
  const normalized = String(value || '').trim().toLowerCase();
  return CAPTCHA_PROVIDERS.includes(normalized) ? normalized : DEFAULT_CAPTCHA_PROVIDER;
}

export function normalizePowDifficulty(value) {
  const normalized = String(value || '').trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(POW_DIFFICULTY_LEVELS, normalized)
    ? normalized
    : DEFAULT_POW_DIFFICULTY;
}

function getHmacKey(env, sys) {
  const baseSecret =
    (sys && sys.jwt_secret) ||
    (env && (env.API_SECRET || env.TURNSTILE_SECRET_KEY)) ||
    'default_altcha_pow_secret_key';
  return `${baseSecret}_altcha_v1`;
}

function pruneReplayCache(now) {
  if (usedChallenges.size === 0) return;
  for (const [key, exp] of usedChallenges.entries()) {
    if (exp <= now) {
      usedChallenges.delete(key);
    }
  }
  while (usedChallenges.size > MAX_REPLAY_CACHE_SIZE) {
    const oldestKey = usedChallenges.keys().next().value;
    usedChallenges.delete(oldestKey);
  }
}

export async function createPowChallenge(env, sys) {
  const levelKey = normalizePowDifficulty(sys?.pow_difficulty);
  const { maxNumber } = POW_DIFFICULTY_LEVELS[levelKey];
  const expires = new Date(Date.now() + POW_CHALLENGE_TTL_MS);

  const challenge = await createChallenge({
    algorithm: 'SHA-256',
    hmacKey: getHmacKey(env, sys),
    maxNumber,
    expires
  });

  return {
    ...challenge,
    difficulty: levelKey
  };
}

export async function verifyPowToken(token, env, sys) {
  if (typeof token !== 'string' || !token.startsWith(POW_TOKEN_PREFIX)) {
    return false;
  }

  const rawPayload = token.slice(POW_TOKEN_PREFIX.length);
  if (!rawPayload) return false;

  let parsed = null;
  try {
    parsed = JSON.parse(atob(rawPayload));
  } catch {
    return false;
  }

  if (!parsed || typeof parsed.challenge !== 'string' || !parsed.challenge) {
    return false;
  }

  const now = Date.now();
  pruneReplayCache(now);
  if (usedChallenges.has(parsed.challenge)) {
    return false;
  }

  const ok = await verifySolution(rawPayload, getHmacKey(env, sys), true);
  if (!ok) {
    return false;
  }

  usedChallenges.set(parsed.challenge, now + POW_CHALLENGE_TTL_MS);
  return true;
}

export function resetPowReplayCacheForTest() {
  usedChallenges.clear();
}
