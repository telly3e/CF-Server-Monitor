<template>
  <button
    type="button"
    class="cap-widget"
    :class="[`is-${state}`]"
    :disabled="state === 'solving'"
    :aria-busy="state === 'solving'"
    @click="handleClick"
  >
    <span class="cap-indicator" aria-hidden="true">
      <span v-if="state === 'idle'" class="cap-checkbox"></span>

      <svg v-else-if="state === 'solving'" class="cap-ring" viewBox="0 0 28 28">
        <circle class="cap-ring-track" cx="14" cy="14" r="11" />
        <circle
          class="cap-ring-fill"
          cx="14"
          cy="14"
          r="11"
          :stroke-dasharray="CIRCUMFERENCE"
          :stroke-dashoffset="dashOffset"
        />
      </svg>

      <span v-else-if="state === 'verified'" class="cap-check ui-pop">
        <Check :size="15" :stroke-width="2.6" />
      </span>

      <span v-else class="cap-error-icon">
        <AlertCircle :size="16" />
      </span>
    </span>

    <span class="cap-label-wrap">
      <span class="cap-label">{{ statusLabel }}</span>
      <span v-if="state === 'solving'" class="cap-progress-text">{{ progress }}%</span>
    </span>

    <span class="cap-brand" aria-hidden="true">
      <ShieldCheck :size="15" />
      <span>ALTCHA</span>
    </span>
  </button>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { AlertCircle, Check, ShieldCheck } from '@lucide/vue'
import { fetchPowChallenge, solvePowChallenge } from '../utils/powSolver'

const CIRCUMFERENCE = 2 * Math.PI * 11

const props = defineProps({
  apiIndex: { type: Number, default: 0 },
  autoStart: { type: Boolean, default: false },
  labels: {
    type: Object,
    default: () => ({})
  }
})

const emit = defineEmits(['verified', 'error', 'reset'])

const state = ref('idle') // 'idle' | 'solving' | 'verified' | 'error'
const progress = ref(0)
let abortController = null

const dashOffset = computed(() => {
  const clamped = Math.max(0, Math.min(100, progress.value))
  return CIRCUMFERENCE * (1 - clamped / 100)
})

const statusLabel = computed(() => {
  if (state.value === 'solving') {
    return props.labels.verifying || 'Verifying...'
  }
  if (state.value === 'verified') {
    return props.labels.verified || 'Verified'
  }
  if (state.value === 'error') {
    return props.labels.failed || 'Verification failed, click to retry'
  }
  return props.labels.idle || "I'm a human"
})

const abortCurrent = () => {
  if (abortController) {
    abortController.abort()
    abortController = null
  }
}

const solve = async () => {
  if (state.value === 'solving') return
  abortCurrent()
  abortController = new AbortController()
  state.value = 'solving'
  progress.value = 4

  try {
    const challenge = await fetchPowChallenge(props.apiIndex)
    const token = await solvePowChallenge(challenge, {
      signal: abortController.signal,
      onProgress: (pct) => {
        progress.value = pct
      }
    })
    state.value = 'verified'
    progress.value = 100
    emit('verified', token)
  } catch (err) {
    if (err?.message === 'aborted') return
    console.error('PoW captcha error:', err)
    state.value = 'error'
    progress.value = 0
    emit('error', err)
  } finally {
    abortController = null
  }
}

const reset = () => {
  abortCurrent()
  state.value = 'idle'
  progress.value = 0
  emit('reset')
}

const handleClick = () => {
  if (state.value === 'idle' || state.value === 'error') {
    solve()
  }
}

onMounted(() => {
  if (props.autoStart) {
    solve()
  }
})

onBeforeUnmount(() => {
  abortCurrent()
})

defineExpose({ solve, reset })
</script>

<style scoped>
.cap-widget {
  width: 100%;
  height: 58px;
  padding: 0 14px;
  display: flex;
  align-items: center;
  gap: 12px;
  background: var(--input-bg, #09090b);
  border: 1px solid var(--border-color, rgba(255, 255, 255, 0.14));
  border-radius: 10px;
  color: var(--text-primary, #ededed);
  font-family: var(--admin-font-sans, inherit);
  font-size: 13px;
  font-weight: 500;
  text-align: left;
  cursor: pointer;
  transition: border-color 0.18s ease, background-color 0.18s ease, box-shadow 0.18s ease, transform 0.12s ease;
}

.cap-widget:hover:not(:disabled):not(.is-verified) {
  border-color: var(--border-active, rgba(255, 255, 255, 0.28));
  background: var(--bg-hover, #141416);
}

.cap-widget:active:not(:disabled):not(.is-verified) {
  transform: scale(0.99);
}

.cap-widget.is-solving {
  cursor: wait;
  border-color: var(--border-active, rgba(255, 255, 255, 0.24));
}

.cap-widget.is-verified {
  cursor: default;
  border-color: rgba(16, 185, 129, 0.42);
  background: rgba(16, 185, 129, 0.06);
}

.cap-widget.is-error {
  border-color: rgba(239, 68, 68, 0.42);
  background: rgba(239, 68, 68, 0.06);
}

.cap-indicator {
  width: 26px;
  height: 26px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.cap-checkbox {
  width: 20px;
  height: 20px;
  border-radius: 6px;
  border: 1.5px solid var(--border-active, rgba(255, 255, 255, 0.28));
  background: var(--bg-card, transparent);
  transition: border-color 0.15s ease, background-color 0.15s ease;
}

.cap-widget:hover .cap-checkbox {
  border-color: var(--text-primary, #ededed);
}

.cap-ring {
  width: 24px;
  height: 24px;
  transform: rotate(-90deg);
}

.cap-ring-track {
  fill: none;
  stroke: var(--border-color, rgba(255, 255, 255, 0.14));
  stroke-width: 2.6;
}

.cap-ring-fill {
  fill: none;
  stroke: var(--text-primary, #ededed);
  stroke-width: 2.6;
  stroke-linecap: round;
  transition: stroke-dashoffset 0.12s linear;
}

.cap-check {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: var(--accent-green, #10b981);
  color: #ffffff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.cap-error-icon {
  color: var(--accent-red, #ef4444);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.cap-label-wrap {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.cap-label {
  color: var(--text-primary, #ededed);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cap-progress-text {
  font-family: var(--admin-font-mono, monospace);
  font-size: 11px;
  color: var(--text-muted, #71717a);
  font-variant-numeric: tabular-nums;
}

.cap-brand {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding-left: 10px;
  border-left: 1px solid var(--border-color, rgba(255, 255, 255, 0.1));
  color: var(--text-muted, #71717a);
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.01em;
  flex-shrink: 0;
}
</style>
