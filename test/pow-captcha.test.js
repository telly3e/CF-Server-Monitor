import test from 'node:test';
import assert from 'node:assert/strict';
import { solveChallenge } from 'altcha-lib/v1';
import {
  createPowChallenge,
  normalizeCaptchaProvider,
  normalizePowDifficulty,
  resetPowReplayCacheForTest,
  verifyPowToken
} from '../src/utils/powCaptcha.js';

async function solveWithAltcha(challenge) {
  const { promise } = solveChallenge(
    challenge.challenge,
    challenge.salt,
    challenge.algorithm,
    challenge.maxnumber
  );
  const solution = await promise;
  assert.ok(solution && typeof solution.number === 'number');
  const payload = {
    algorithm: challenge.algorithm,
    challenge: challenge.challenge,
    number: solution.number,
    salt: challenge.salt,
    signature: challenge.signature,
    took: solution.took
  };
  return `pow.${Buffer.from(JSON.stringify(payload), 'utf8').toString('base64')}`;
}

test('normalizers default safely', () => {
  assert.equal(normalizeCaptchaProvider('pow'), 'pow');
  assert.equal(normalizeCaptchaProvider('POW'), 'pow');
  assert.equal(normalizeCaptchaProvider('turnstile'), 'turnstile');
  assert.equal(normalizeCaptchaProvider('invalid'), 'turnstile');

  assert.equal(normalizePowDifficulty('low'), 'low');
  assert.equal(normalizePowDifficulty('high'), 'high');
  assert.equal(normalizePowDifficulty('other'), 'medium');
});

test('ALTCHA PoW challenge verifies valid solution and blocks replay', async () => {
  resetPowReplayCacheForTest();
  const env = { API_SECRET: 'test-secret-123' };
  const sys = { jwt_secret: 'jwt-secret-abc', pow_difficulty: 'low' };

  const challenge = await createPowChallenge(env, sys);
  assert.equal(challenge.difficulty, 'low');
  assert.equal(challenge.maxnumber, 25_000);
  assert.equal(challenge.algorithm, 'SHA-256');

  const token = await solveWithAltcha(challenge);
  assert.equal(await verifyPowToken(token, env, sys), true);

  // Replay of same challenge must fail
  assert.equal(await verifyPowToken(token, env, sys), false);
});

test('ALTCHA PoW rejects tampered signature or wrong number', async () => {
  resetPowReplayCacheForTest();
  const env = { API_SECRET: 'test-secret-123' };
  const sys = { jwt_secret: 'jwt-secret-abc', pow_difficulty: 'low' };

  const challenge = await createPowChallenge(env, sys);
  const validToken = await solveWithAltcha(challenge);
  const decoded = JSON.parse(Buffer.from(validToken.slice(4), 'base64').toString('utf8'));

  const badSigToken = `pow.${Buffer.from(JSON.stringify({ ...decoded, signature: '0'.repeat(64) }), 'utf8').toString('base64')}`;
  assert.equal(await verifyPowToken(badSigToken, env, sys), false);

  const badNumToken = `pow.${Buffer.from(JSON.stringify({ ...decoded, number: decoded.number + 1 }), 'utf8').toString('base64')}`;
  assert.equal(await verifyPowToken(badNumToken, env, sys), false);
});
