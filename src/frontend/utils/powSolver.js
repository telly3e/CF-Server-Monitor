import { solveChallenge, solveChallengeWorkers } from 'altcha-lib/v1'
import { http, DEFAULT_REQUEST_TIMEOUT_MS } from './http'

export async function fetchPowChallenge(apiIndex = 0) {
  const result = await http.getByIndex('/api/captcha/challenge', apiIndex, {
    includeAuth: false,
    includeTurnstile: false,
    includeTurnstileVerified: false,
    autoRedirect: false,
    timeoutMs: DEFAULT_REQUEST_TIMEOUT_MS
  })
  if (result.error || !result.data || !result.data.challenge) {
    throw new Error(result.error || 'Failed to fetch PoW challenge')
  }
  return result.data
}

function createAltchaWorker() {
  return new Worker(new URL('altcha-lib/v1/worker', import.meta.url), { type: 'module' })
}

export async function solvePowChallenge(challengeData, { onProgress, signal } = {}) {
  const { algorithm = 'SHA-256', challenge, maxnumber = 100000, salt, signature } = challengeData
  let progress = 8
  onProgress?.(progress)

  // Smooth visual progress ticker while multi-core Web Workers race to solve in ~150-350ms
  const timer = setInterval(() => {
    if (progress < 92) {
      progress = Math.min(92, progress + Math.max(4, Math.round((92 - progress) * 0.25)))
      onProgress?.(progress)
    }
  }, 45)

  try {
    if (signal?.aborted) {
      throw new Error('aborted')
    }

    let solution = null
    const canUseWorkers = typeof Worker !== 'undefined'

    if (canUseWorkers) {
      const concurrency = Math.min(Math.max(2, navigator?.hardwareConcurrency || 4), 8)
      try {
        solution = await solveChallengeWorkers(
          createAltchaWorker,
          concurrency,
          challenge,
          salt,
          algorithm,
          maxnumber
        )
      } catch (workerErr) {
        console.warn('ALTCHA Web Worker fallback:', workerErr)
      }
    }

    if (!solution) {
      const handle = solveChallenge(challenge, salt, algorithm, maxnumber)
      if (signal) {
        signal.addEventListener('abort', () => handle.controller.abort(), { once: true })
      }
      solution = await handle.promise
    }

    if (signal?.aborted) {
      throw new Error('aborted')
    }

    if (!solution || typeof solution.number !== 'number') {
      throw new Error('Unable to solve PoW challenge')
    }

    onProgress?.(100)

    const payload = {
      algorithm,
      challenge,
      number: solution.number,
      salt,
      signature,
      took: solution.took
    }

    return `pow.${btoa(JSON.stringify(payload))}`
  } finally {
    clearInterval(timer)
  }
}
